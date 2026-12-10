import { clean, parseHtml, qs, qsa, text, toParagraphs } from '@agg/core';
import type {
  BookDetail,
  BookRef,
  BookSection,
  Chapter,
  ChapterContent,
  Site,
  SiteCtx,
} from '@agg/core';
import { cleanNovelParagraphs } from '../textClean.ts';
import { proxyImage } from '../image.ts';

/**
 * SangTacViet（中文提取）
 *
 * 站点本身是越南语自动翻译站，但 readchapter 接口返回的正文 HTML 里，
 * 每个 <i t="原始中文" v="越南语候选">越南语</i> 都保留了原始中文。
 * 因此不需要任何翻译：直接调用接口，取 <i> 的 t 属性即可。
 *
 * 接口请求需要过一次 Google 人机验证；验证 Cookie 会保留在站点会话里。
 */

const BASE = 'https://sangtacviet.pro';

function audit(message: string, data?: unknown): void {
  (globalThis as { __aggLog?: (tag: string, message: string, data?: unknown) => void }).__aggLog?.(
    'sangtacviet',
    message,
    data,
  );
}

interface StvBookInfo {
  id?: string;
  host?: string;
  name?: string;
  namevi?: string;
  thumb?: string;
  author?: string;
}

interface StvReadResponse {
  code?: string | number;
  data?: string;
  bookname?: string;
  chaptername?: string;
  err?: string;
}

function bookParts(url: string): { host: string; bookId: string; chapterId?: string } | null {
  const m = /\/truyen\/([^/]+)\/1\/(\d+)(?:\/(\d+))?/.exec(url);
  if (!m) return null;
  return { host: m[1], bookId: m[2], chapterId: m[3] };
}

function coverOf(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  return proxyImage(raw, BASE + '/');
}

function parseBookInfo(html: string): StvBookInfo | null {
  const m = /var\s+bookinfo\s*=\s*(\{[\s\S]*?\});/.exec(html);
  if (!m) return null;
  try {
    return JSON.parse(m[1]) as StvBookInfo;
  } catch {
    return null;
  }
}

function bookRefOf(a: HTMLAnchorElement): BookRef | null {
  const href = a.getAttribute('href');
  if (!href || !/^\/truyen\/[^/]+\/1\/\d+\/?$/.test(href)) return null;
  const title = clean(text(a.querySelector('.searchbooktitle')) || text(a.querySelector('b')));
  if (!title) return null;
  return {
    url: new URL(href, BASE).toString(),
    title,
    cover: coverOf(qs<HTMLImageElement>(a, 'img')?.getAttribute('src') ?? undefined),
  };
}

function parseBookCards(doc: Document): BookRef[] {
  const out: BookRef[] = [];
  const seen = new Set<string>();
  const selectors = ['a.booksearch', 'a.cap[href^="/truyen/"]'];
  for (const sel of selectors) {
    for (const a of qsa<HTMLAnchorElement>(doc, sel)) {
      const ref = bookRefOf(a);
      if (!ref || seen.has(ref.url)) continue;
      seen.add(ref.url);
      out.push(ref);
    }
    if (out.length) break;
  }
  return out;
}

async function loadChapterList(ctx: SiteCtx, url: string): Promise<Chapter[]> {
  const parts = bookParts(url);
  if (!parts) return [];
  const api =
    `${BASE}/index.php?ngmar=chapterlist&h=${encodeURIComponent(parts.host)}` +
    `&bookid=${encodeURIComponent(parts.bookId)}&sajax=getchapterlist&force=true`;
  const res = await ctx.request(api, {
    headers: {
      referer: url,
      'x-requested-with': 'XMLHttpRequest',
    },
  });
  let json: { code?: unknown; data?: string };
  try {
    json = JSON.parse(res.body) as { code?: unknown; data?: string };
  } catch {
    return [];
  }
  if (!json.data) return [];
  const out: Chapter[] = [];
  const seen = new Set<string>();
  for (const block of json.data.split('-//-')) {
    const fields = block.split('-/-');
    if (fields.length < 3) continue;
    const chapterId = fields[1].trim();
    if (!/^\d+$/.test(chapterId)) continue;
    const chapterUrl = `${BASE}/truyen/${parts.host}/1/${parts.bookId}/${chapterId}/`;
    if (seen.has(chapterUrl)) continue;
    seen.add(chapterUrl);
    const title = clean(fields.slice(2).join('-/-')) || `第${out.length + 1}章`;
    out.push({ title, url: chapterUrl });
  }
  return out;
}

/** 把 token 化的中文重新接起来：去掉汉字/中文标点之间的空格 */
function joinChineseTokens(raw: string): string {
  return raw
    .replace(/\s+/g, ' ')
    .replace(/(?<=[\u3400-\u9fff])\s+(?=[\u3400-\u9fff])/g, '')
    .replace(/(?<=[\u3400-\u9fff])\s+(?=[，。！？；：、“”‘’（）《》【】…—·])/g, '')
    .replace(/(?<=[，。！？；：、“”‘’（）《》【】…—·])\s+(?=[\u3400-\u9fff])/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

/** 从 readchapter 的 HTML 里取原始中文 */
function extractChinese(html: string): string[] {
  const doc = parseHtml(html);
  // <i t="观" v="..." p="...">Quan</i> → 观
  for (const el of qsa(doc, 'i[t]')) {
    const t = el.getAttribute('t');
    if (t) el.replaceWith(doc.createTextNode(t));
  }
  const paragraphs = toParagraphs(doc.body)
    .map((p) => joinChineseTokens(clean(p)))
    .filter((p) => p && !/^@\s*Bạn đang đọc/i.test(p))
    .filter((p) => !/^@\s*Bạn đang đọc bản lưu/i.test(p));
  return cleanNovelParagraphs(paragraphs);
}

function needsVerification(code: string | number | undefined, err?: string): boolean {
  const text = String(code) + ' ' + (err ?? '');
  return ['21', '7'].includes(String(code)) || /400[25]/.test(text);
}

function errorText(json: StvReadResponse): string {
  return clean(json.err || '') || '接口暂时不可用';
}

async function fetchRead(
  ctx: SiteCtx,
  url: string,
  body = 'rescan=true&k=',
): Promise<StvReadResponse> {
  const parts = bookParts(url);
  if (!parts || !parts.chapterId) throw new Error('SangTacViet：无法识别章节地址');
  const api =
    `${BASE}/index.php?bookid=${encodeURIComponent(parts.bookId)}` +
    `&h=${encodeURIComponent(parts.host)}&c=${encodeURIComponent(parts.chapterId)}` +
    '&ngmar=readc&sajax=readchapter&sty=1&exts=';
  const res = await ctx.request(api, {
    method: 'POST',
    headers: {
      referer: url,
      origin: BASE,
      accept: 'application/json, text/plain, */*',
      'x-requested-with': 'XMLHttpRequest',
      'content-type': 'application/x-www-form-urlencoded',
    },
    body,
  });
  try {
    return JSON.parse(res.body) as StvReadResponse;
  } catch {
    throw new Error('SangTacViet：章节接口返回格式异常');
  }
}

const site: Site = {
  id: 'sangtacviet',
  name: 'SangTacViet（中文）',
  icon: 'S',
  color: '#2f6f5e',
  baseUrl: BASE,
  kind: 'novel',
  referer: BASE + '/',

  async home(ctx) {
    const doc = await ctx.doc(BASE + '/');
    const books = parseBookCards(doc);
    return books.length ? [{ title: '推荐', books: books.slice(0, 40) }] : [];
  },

  async search(ctx, keyword) {
    const queries = [
      `findinname=${encodeURIComponent(keyword)}`,
      `find=${encodeURIComponent(keyword)}`,
    ];
    const out: BookRef[] = [];
    const seen = new Set<string>();
    for (const q of queries) {
      try {
        const html = await ctx.html(`${BASE}/io/searchtp/searchBooks?${q}`);
        const doc = parseHtml(html);
        for (const ref of parseBookCards(doc)) {
          if (seen.has(ref.url)) continue;
          seen.add(ref.url);
          out.push(ref);
        }
      } catch {
        /* 尝试下一个查询方式 */
      }
      if (out.length) break;
    }
    return out.slice(0, 40);
  },

  async detail(ctx, url) {
    const html = await ctx.html(url);
    const info = parseBookInfo(html) ?? {};
    const title = clean(info.name || info.namevi || '') || clean(text(qs(parseHtml(html), 'h1')));
    if (!title) throw new Error('SangTacViet：没有解析到书名');
    const chapters = await loadChapterList(ctx, url).catch(() => []);
    const doc = parseHtml(html);
    const intro =
      clean(
        qs<HTMLMetaElement>(doc, 'meta[name="description"]')?.getAttribute('content') ?? '',
      ) || undefined;
    const detail: BookDetail = {
      url,
      title,
      author: clean(info.author || '') || undefined,
      cover: coverOf(info.thumb),
      intro,
      chapters,
    };
    return detail;
  },

  async chapters(ctx, bookUrl) {
    return loadChapterList(ctx, bookUrl);
  },

  async chapter(ctx, url): Promise<ChapterContent> {
    let json = await fetchRead(ctx, url);
    audit('read response', { code: json.code, err: json.err });
    if (needsVerification(json.code, json.err)) {
      const ok = await ctx.verify(url).catch(() => false);
      audit('verify result', { ok });
      if (!ok) {
        throw new Error(
          'SangTacViet：需要在验证窗口点击加载并完成 Google 验证，窗口自动关闭后重试',
        );
      }
      json = await fetchRead(ctx, url);
      audit('read after verify', { code: json.code, err: json.err });
      // 有些源对 rescan 请求返回 4005，换空 body 再试一次
      if (String(json.code) !== '0') {
        const retry = await fetchRead(ctx, url, '').catch(() => null);
        if (retry) {
          json = retry;
          audit('read after empty-body retry', { code: json.code, err: json.err });
        }
      }
      // code 7 是站点 cookieenabled 检查，验证后最多再等两秒重试
      for (let i = 0; i < 2 && String(json.code) === '7'; i++) {
        await new Promise((resolve) => setTimeout(resolve, 1200));
        json = await fetchRead(ctx, url);
        audit('read after cookie retry', { try: i + 1, code: json.code, err: json.err });
      }
    }
    if (String(json.code) !== '0') {
      throw new Error(`SangTacViet：${errorText(json)}`);
    }
    const paragraphs = extractChinese(json.data || '');
    audit('chapter parsed', { paragraphs: paragraphs.length });
    if (!paragraphs.length) {
      throw new Error('SangTacViet：没有提取到中文正文');
    }
    return {
      title: clean(json.chaptername || '正文'),
      paragraphs,
    };
  },
};

export default site;
