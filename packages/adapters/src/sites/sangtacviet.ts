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
// 站点会拒绝 App 默认的 Chrome/131 UA，使用当前浏览器版本才能直接读 API
const STV_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';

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

function errorText(json: StvReadResponse): string {
  return clean(json.err || '') || '接口暂时不可用';
}

async function fetchRead(
  ctx: SiteCtx,
  url: string,
  body = '',
): Promise<StvReadResponse> {  const parts = bookParts(url);
  if (!parts || !parts.chapterId) throw new Error('SangTacViet：无法识别章节地址');
  const api =
    `${BASE}/index.php?bookid=${encodeURIComponent(parts.bookId)}` +
    `&h=${encodeURIComponent(parts.host)}&c=${encodeURIComponent(parts.chapterId)}` +
    '&ngmar=readc&sajax=readchapter&sty=1&exts=';
  const res = await ctx.request(api, {
    method: 'POST',
    headers: {
      referer: url,
      'user-agent': STV_UA,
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

/**
 * Android WebView/OkHttp 的请求指纹会被站点返回 4003/7。
 * 在章节页自己的 WebView 上下文里 fetch 同一个 readchapter，只取 JSON 文本，
 * 不读取、不解析章节 DOM，也不需要人工验证。
 */
async function fetchReadViaPage(ctx: SiteCtx, url: string): Promise<StvReadResponse> {
  const parts = bookParts(url);
  if (!parts || !parts.chapterId) throw new Error('SangTacViet：无法识别章节地址');
  const api =
    `${BASE}/index.php?bookid=${encodeURIComponent(parts.bookId)}` +
    `&h=${encodeURIComponent(parts.host)}&c=${encodeURIComponent(parts.chapterId)}` +
    '&ngmar=readc&sajax=readchapter&sty=1&exts=';
  const script = `(async()=>{try{
    const r=await fetch(${JSON.stringify(api)},{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:'',credentials:'include'});
    const t=await r.text();
    document.documentElement.setAttribute('data-stv', btoa(unescape(encodeURIComponent(t))));
  }catch(e){document.documentElement.setAttribute('data-stv','ERR'+btoa(unescape(encodeURIComponent(String(e)))));}})()`;
  const html = await ctx.html(url, {
    render: true,
    script,
    waitFor: 'html[data-stv]',
    timeoutMs: 20_000,
  });
  const m = /data-stv="([A-Za-z0-9+/=]+)"/.exec(html);
  if (!m) throw new Error('SangTacViet：页面内请求没有返回数据');
  let raw = '';
  try {
    const bin = atob(m[1]);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    raw = new TextDecoder().decode(bytes).replace(/^ERR/, '');
  } catch {
    throw new Error('SangTacViet：页面内返回数据解码失败');
  }
  if (!raw.trim().startsWith('{')) {
    throw new Error(`SangTacViet：页面内请求失败（${raw.slice(0, 80)}）`);
  }
  try {
    return JSON.parse(raw) as StvReadResponse;
  } catch {
    throw new Error('SangTacViet：页面内返回格式异常');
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
    // 唯一请求：readchapter 的 data 已包含 <i t="原始中文">，不需要验证步骤，
    // 也不需要解析章节页 DOM。
    let json: StvReadResponse;
    try {
      json = await fetchRead(ctx, url);
      audit('read response', { code: json.code, err: json.err });
    } catch (e) {
      json = { code: 'request-failed', err: e instanceof Error ? e.message : String(e) };
      audit('read request failed', { err: json.err });
    }
    if (String(json.code) !== '0') {
      // Android 侧 OkHttp 指纹被拦截时，改用章节页 WebView 上下文 fetch 同一接口
      json = await fetchReadViaPage(ctx, url);
      audit('read via page', { code: json.code, err: json.err });
    }
    if (String(json.code) !== '0') {
      throw new Error(`SangTacViet：${errorText(json)}`);
    }
    const paragraphs = extractChinese(json.data || '');
    audit('chapter parsed', { paragraphs: paragraphs.length });
    if (!paragraphs.length) {
      throw new Error('SangTacViet：接口返回里没有提取到中文正文');
    }
    return {
      title: clean(json.chaptername || '正文'),
      paragraphs,
    };
  },
};

export default site;
