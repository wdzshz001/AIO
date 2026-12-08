import { attr, clean, first, qs, qsa, text, toParagraphs } from '@agg/core';
import { cleanNovelParagraphs } from '../textClean.ts';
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

﻿  async search(ctx, keyword) {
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

﻿  async chapters(ctx, bookUrl, onProgress) {
    const id = bookId(bookUrl);
    if (!id) throw new Error('Cannot parse book id');

    const out: Chapter[] = [];
    const seen = new Set<string>();

    // Chapter links are not hrefs; a page script decodes them from data-*.
    // The script's XOR key and bit-rotation are randomized per page, so both
    // are extracted from that page instead of being hard-coded.
    const decodeChapters = (doc: Document): string[] => {
      const script = [...doc.querySelectorAll('script')]
        .map((s) => s.textContent ?? '')
        .find((s) => s.includes('getAttribute') && s.includes(".join('')"));
      if (!script) return [];
      const m =
        /getElementById\("([^"]+)"\)[\s\S]*?getAttribute\("([^"]+)"\)\|\|''\)\+\[([\s\S]*?)\]\.join\(''\)/.exec(
          script,
        );
      if (!m) return [];
      const el = doc.getElementById(m[1]);
      if (!el) return [];
      const data = el.getAttribute(m[2]) ?? '';
      const parts = [...m[3].matchAll(/"([^"]*)"/g)].map((x) => x[1]);
      if (!data) return [];

      const keyM =
        /var _\w+=\[((?:\(\d+[\^+\-*]\d+\))(?:,\((?:\d+[\^+\-*]\d+)\))*)\]/.exec(
          script,
        );
      const rotM = /\(\((\w+)>>>(\d+)\)\|\(\1<<(\d+)\)\)&255/.exec(script);
      if (!keyM || !rotM) return [];

      const key: number[] = [];
      for (const e of keyM[1].matchAll(/\((\d+)([\^+\-*])(\d+)\)/g)) {
        const a = Number(e[1]);
        const b = Number(e[3]);
        key.push(e[2] === '^' ? a ^ b : e[2] === '+' ? a + b : e[2] === '-' ? a - b : a * b);
      }
      const rotate = Number(rotM[2]);
      if (!key.length || !rotate) return [];

      try {
        const raw = atob((data + parts.join('')).split('').reverse().join(''));
        const bytes: number[] = [];
        for (let i = 0; i < raw.length; i++) {
          let c = raw.charCodeAt(i);
          c = ((c >>> rotate) | (c << (8 - rotate))) & 0xff;
          bytes.push(c ^ key[i % key.length]);
        }
        const decoded = new TextDecoder().decode(Uint8Array.from(bytes));
        const dl = decoded.split('\n');
        if (dl[0] !== '1') return [];
        const prefix = dl[1] ?? '';
        const suffix = dl[2] ?? '';
        const nums = (dl[3] ?? '').split(',');
        const urls: string[] = [];
        let n = 0;
        for (let i = 0; i < nums.length; i++) {
          const delta = parseInt(nums[i], 36);
          if (!Number.isFinite(delta)) continue;
          n = i === 0 ? delta : n + delta;
          urls.push(`${prefix}${n}${suffix}`);
        }
        return urls;
      } catch {
        return [];
      }
    };

    for (let page = 1; page <= 100; page++) {
      const listUrl =
        page === 1 ? `${BASE}/indexlist/${id}/` : `${BASE}/indexlist/${id}/${page}/`;
      let doc: Document;
      try {
        // Prefer OkHttp: raw HTML still has data-* (the page script removes it after render).
        ctx.clearCache?.();
        doc = await ctx.doc(listUrl);
        if (!decodeChapters(doc).length) {
          // Android may get a Cloudflare page. Prime cookies in the hidden WebView,
          // then clear cache and fetch raw HTML again through OkHttp.
          audit('chapters prime render', { page });
          await ctx.doc(listUrl, {
            render: true,
            waitFor: '.ch-item',
            timeoutMs: 30_000,
          });
          ctx.clearCache?.();
          doc = await ctx.doc(listUrl);
        }
      } catch (e) {
        audit('chapters failed', {
          page,
          error: e instanceof Error ? e.message : String(e),
        });
        break;
      }
      const urls = decodeChapters(doc);
      const titles = qsa(doc, '.ch-item').map((el) => clean(text(el)));
      audit('chapters page', {
        page,
        htmlLen: doc.documentElement?.outerHTML.length ?? 0,
        urls: urls.length,
        titles: titles.length,
        first: urls.slice(0, 2),
      });

      let source: { url: string; title: string }[] = urls.map((url, i) => ({
        url,
        title: titles[i] || '',
      }));
      // 页面脚本结构变化/静态 HTML 被服务端裁剪时，回退到真实点击采集。
      if (!source.length) {
        try {
          const links = await ctx.harvest(listUrl, '.ch-item');
          audit('chapters harvest fallback', { page, links: links.length });
          source = links
            .filter((l) => /\/read\//.test(l.url))
            .map((l) => ({ url: l.url, title: clean(l.text) }));
        } catch (e) {
          audit('chapters harvest failed', {
            page,
            error: e instanceof Error ? e.message : String(e),
          });
        }
      }

      const fresh: Chapter[] = [];
      for (const item of source) {
        const url = ctx.abs(item.url);
        if (!url || seen.has(url)) continue;
        seen.add(url);
        fresh.push({
          title: item.title || `Chapter ${out.length + fresh.length + 1}`,
          url,
        });
      }
      if (!fresh.length) break;
      out.push(...fresh);
      onProgress?.(out.slice());
      if (urls.length && urls.length < 90) break;
      if (!urls.length && source.length < 90) break;
    }

    if (!out.length) throw new Error('Empty chapter list');
    audit('chapters done', { count: out.length });
    return out;
  },

  async chapter(ctx, url) {
    // 该站正文在静态 HTML 里是被剥离的，必须真实渲染才能拿到
    const parse = (d: Document) => ({
      title: text(qs(d, '#nr_title')) || text(qs(d, 'h1')),
      paragraphs: cleanNovelParagraphs(
        toParagraphs(first(d, ['#nr1', '#nr_body', '.nr_nr', '#content'])),
      ),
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
