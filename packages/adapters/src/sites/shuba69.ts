import { attr, clean, first, qs, qsa, text, toParagraphs } from '@agg/core';
import type {
  BookDetail,
  BookRef,
  BookSection,
  Chapter,
  ChapterContent,
  HarvestLink,
  Site,
  SiteCtx,
} from '@agg/core';

const BASE = 'https://69shuba.tw';

function audit(message: string, data?: unknown): void {
  (globalThis as { __aggLog?: (tag: string, message: string, data?: unknown) => void }).__aggLog?.(
    'shuba69',
    message,
    data,
  );
}

/** 一旦发现该站正文必须渲染才拿得到，后续章节直接走渲染，省一次无效请求 */
let chapterNeedsRender = false;

function bookId(url: string): string | null {
  const m = /\/book\/(\d+)/.exec(url);
  return m ? m[1] : null;
}

/** 站点封面是协议相对地址 */
function coverUrl(src: string | undefined): string | undefined {
  if (!src) return undefined;
  if (src.startsWith('//')) return 'https:' + src;
  return src;
}

/** 列表页不给封面，但封面地址是固定规律：/前三位id/id/ids.jpg */
function coverFromId(url: string): string | undefined {
  const id = bookId(url);
  if (!id) return undefined;
  return `https://p.69shuba.tw/${id.slice(0, 3)}/${id}/${id}s.jpg`;
}

/** 列表项文案形如「作者：《书名》」 */
function splitAuthorTitle(raw: string): { author?: string; title: string } {
  const t = clean(raw);
  const m = /^(.+?)[：:]\s*(.+)$/.exec(t);
  const strip = (s: string) => s.replace(/^《/, '').replace(/》$/, '').trim();
  if (m) return { author: m[1].trim(), title: strip(m[2]) };
  return { title: strip(t) };
}

function parseHome(doc: Document): BookSection[] {
  const sections: BookSection[] = [];

  for (const sec of qsa(doc, '.s_m')) {
    const title = text(qs(sec, '.c_big_border')) || '推荐';
    const books: BookRef[] = [];
    const seen = new Set<string>();

    // 每个板块的头条是一张带简介的大卡
    const featured = qs(sec, '.sort_top');
    const featuredLink = qs<HTMLAnchorElement>(featured ?? sec, '.s_title');
    const featuredHref = featuredLink?.getAttribute('href');
    if (featured && featuredLink && featuredHref) {
      const url = new URL(featuredHref, BASE).toString();
      seen.add(url);
      const meta = text(qs(featured, '.s_div'));
      const slash = meta.split('/');
      books.push({
        url,
        title: text(featuredLink),
        author: slash.length > 1 ? slash[slash.length - 1].trim() : undefined,
        cover: coverUrl(attr(qs(featured, 'img'), 'src')),
        intro: text(qs(featured, '.s_intro')),
      });
    }

    for (const a of qsa<HTMLAnchorElement>(sec, '.s_list a')) {
      const href = a.getAttribute('href');
      if (!href) continue;
      const url = new URL(href, BASE).toString();
      if (seen.has(url)) continue;
      seen.add(url);
      const { author, title: t } = splitAuthorTitle(a.textContent ?? '');
      if (!t) continue;
      books.push({ url, title: t, author, cover: coverFromId(url) });
    }

    if (books.length) sections.push({ title, books });
  }

  return sections;
}

const shuba69: Site = {
  id: 'shuba69',
  name: '69书吧',
  icon: '书',
  baseUrl: BASE,
  kind: 'novel',
  color: '#4f8cff',
  referer: BASE + '/',

  async home(ctx) {
    const doc = await ctx.doc(BASE + '/');
    return parseHome(doc);
  },

  async search(ctx, keyword) {
    audit(`search start "${keyword}"`);
    const parseRows = (doc: Document): BookRef[] => {
      const list: BookRef[] = [];
      for (const row of qsa(doc, 'table.list-item, .list-item')) {
        const anchors = qsa<HTMLAnchorElement>(row, '.article a[href], a[href*="/book/"]');
        const a =
          anchors.find((el) => clean(text(el))) ??
          anchors.find((el) => /span|highlight/i.test(el.innerHTML)) ??
          anchors[0];
        const href = a?.getAttribute('href');
        if (!href) continue;
        const url = ctx.abs(href);
        if (!url) continue;

        const meta = text(qs(row, '.fs12.gray'));
        const title =
          clean(text(a)) ||
          clean(text(qs(row, '.highlight'))) ||
          clean(text(qs(row, '.article h1, .article h2, .article h3, .article .title')));
        list.push({
          url,
          title,
          author: /作者[:：]\s*([^\s阅]+)/.exec(meta)?.[1],
          cover: coverUrl(attr(qs(row, 'img'), 'src')),
          extra: /字数[：:]\s*(.+)$/.exec(meta)?.[1],
        });
      }
      return list;
    };

    // 结果页支持 GET；但 Android 静态请求经常先拿到 Cloudflare 验证页，
    // 必须强制走隐藏 WebView，并等真正的 table.list-item 出现后再解析。
    try {
      const url = `${BASE}/search/?searchkey=${encodeURIComponent(keyword)}`;
      audit('GET render start');
      const doc = await ctx.doc(url, {
        render: true,
        waitFor: 'table.list-item, .msgbox',
        timeoutMs: 30_000,
      });
      const books = parseRows(doc);
      audit('GET render parsed', {
        count: books.length,
        title: doc.title,
        htmlLen: doc.documentElement?.outerHTML.length ?? 0,
        titles: books.slice(0, 3).map((b) => b.title),
      });
      const sampleRows = qsa(doc, 'table.list-item, .list-item').slice(0, 2);
      audit(
        'rows sample',
        sampleRows.map((row) => ({
          text: clean(text(row)).slice(0, 120),
          anchors: qsa<HTMLAnchorElement>(row, 'a').slice(0, 4).map((a) => ({
            href: a.getAttribute('href'),
            text: clean(text(a)).slice(0, 60),
            html: a.innerHTML.replace(/\s+/g, ' ').slice(0, 100),
          })),
        })),
      );
      return books;
    } catch (e) {
      audit('GET render failed', {
        error: e instanceof Error ? e.message : String(e),
      });
      return [];
    }
  },

  async detail(ctx, url) {
    const doc = await ctx.doc(url);
    const info = qs(doc, '.bookinfo') ?? doc.body;
    const title = text(qs(info, 'h1')) || text(qs(doc, 'h1'));
    if (!title) throw new Error('没有解析到书名，页面可能已改版或被拦截');

    let author = '';
    let status = '';
    for (const p of qsa(info, 'p')) {
      const t = text(p);
      if (/^作者/.test(t)) author = text(qs(p, 'a')) || t.replace(/^作者[：:]\s*/, '');
      if (/^状态/.test(t)) status = t.replace(/^状态[：:]\s*/, '');
    }

    const detail: BookDetail = {
      url,
      title,
      author: author || undefined,
      status: status || undefined,
      cover: coverUrl(attr(qs(info, 'table img'), 'src')),
      intro: text(qs(doc, '.intro')) || undefined,
      chapters: [],
    };
    return detail;
  },

  async chapters(ctx, bookUrl, onProgress) {
    const id = bookId(bookUrl);
    if (!id) throw new Error('无法识别书籍编号');

    const out: Chapter[] = [];
    const seen = new Set<string>();

    // 每页 100 章，链接只能靠真实点击拿到，逐页采集
    for (let page = 1; page <= 100; page++) {
      const listUrl = page === 1 ? `${BASE}/indexlist/${id}/` : `${BASE}/indexlist/${id}/${page}/`;
      let links: HarvestLink[] = [];
      try {
        links = await ctx.harvest(listUrl, '.ch-item');
      } catch {
        break;
      }
      const fresh = links.filter((l) => /\/read\//.test(l.url) && !seen.has(l.url));
      if (!fresh.length) break;
      for (const l of fresh) {
        seen.add(l.url);
        out.push({ title: clean(l.text), url: l.url });
      }
      // 采到一页先交出去，用户可以边读边等剩下几页
      onProgress?.(out.slice());
      if (links.length < 90) break;
    }

    if (!out.length) throw new Error('目录为空，可能需要先在站点内完成验证');
    return out;
  },

  async chapter(ctx, url) {
    // 该站正文在静态 HTML 里是被剥离的，必须真实渲染才能拿到
    const parse = (d: Document) => ({
      title: text(qs(d, '#nr_title')) || text(qs(d, 'h1')),
      paragraphs: toParagraphs(first(d, ['#nr1', '#nr_body', '.nr_nr', '#content'])),
    });

    let doc = await ctx.doc(url, chapterNeedsRender ? { render: true } : undefined);
    let parsed = parse(doc);

    if (!parsed.paragraphs.length && !chapterNeedsRender) {
      chapterNeedsRender = true;
      doc = await ctx.doc(url, { render: true });
      parsed = parse(doc);
    }

    if (!parsed.paragraphs.length) {
      throw new Error('本章正文解析失败，可能需要先在站点内完成验证');
    }

    const content: ChapterContent = { title: parsed.title, paragraphs: parsed.paragraphs };
    return content;
  },
};

export default shuba69;
