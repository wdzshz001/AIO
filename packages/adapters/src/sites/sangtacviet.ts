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
 * 站点是越南语自动翻译站，但 readchapter 返回的正文 HTML 里，
 * 每个 <i t="原始中文" v="越南语候选">越南语</i> 都保留了原始中文。
 * 因此不需要任何翻译：直接调用接口，取 <i> 的 t 属性即可。
 *
 * 走官方 App 的 v8 协议（不触发 Web 端的人机验证）：
 *   1. GET /io/grantcontext/context?hostid=&bookid= → 混淆 JS + Set-Cookie: readcontextid
 *   2. 本地执行该脚本，解出 window.app.reader.chapterkey
 *   3. GET /index.php?sajax=readchapter&h=&bookid=&c=&key= → JSON data（含 <i t>）
 * 请求必须带 x-requested-with: com.sangtacviet.mobilereader；Android WebView 会把该头
 * 强制改成应用包名，所以必须用 ctx.request（OkHttp）而非页面内 fetch。
 * readcontextid 由平台 CookieJar 自动保存并回带，无需手动传 Cookie。
 *
 * 出口分流（2026-12-11 真机实测）：站点按 x-requested-with 区分官方 App 通道与 Web 通道。
 * 国内移动网络下 Web 通道（ctx.html → fetchHtml 桌面 UA、无 App 头）被地域分流，表现为
 * 「换源搜不到书」；App 通道放行，表现为「代理换源建立会话后，关代理仍能读原始中文」。
 * 故首页/搜索/详情/目录/正文全部统一走 appGet（ctx.request + App 头），不再用 ctx.html。
 *
 * 中文原名（2026-12-11 实测）：getchapterlist 的 JSON 除 data（越南语机翻名）外还有
 * oridata（原始中文名），两者都是「卷-/-章节ID-/-名称-//-...」且按章节 ID 一一对应；
 * readchapter 只返回 chaptername（越南语机翻名），没有中文字段。因此目录与阅读器标题
 * 统一用 oridata，按章节 ID 替换；正文提取（<i t>）与 grant→key→read 事务完全不变。
 */

const BASE = 'https://sangtacviet.pro';
/** 官方 v8 书源的多域名轮换；某域名被风控时换下一个出口 */
const DOMAINS = [
  'sangtacviet.pro',
  'sangtacviet.com',
  'sangtacviet.xyz',
  'dns1.stv-appdomain-00000001.org',
];
/**
 * 真机日志实测：.pro/.com/.xyz 同时解析到 103.82.20.93，属同一网络出口。
 * 网络层失败（连接超时/断流）时三者必然一起失败，逐个重试只是把 15s 超时重复三次；
 * 此时应整组跳过，直接切到 dns1 这个不同出口。
 */
const SAME_EXIT_DOMAIN = new Set(['sangtacviet.pro', 'sangtacviet.com', 'sangtacviet.xyz']);
const isNetworkError = (msg: string): boolean =>
  /failed to connect|timeout|timed out|unexpected end of stream|connection reset|ECONN|ENETUNREACH/i.test(
    msg,
  );
/** 站点 code:7 要求客户端证明可写 cookie；官方 v8 书源全程带这组基础 Cookie */
const BASE_CK = 'lang=zh; transmode=name; foreignlang=vi; cookieenabled=true';
const APP_PACKAGE = 'com.sangtacviet.mobilereader';
// v8 协议对 UA 不敏感，保留一个正常的移动 Chrome UA 即可
const STV_UA =
  'Mozilla/5.0 (Linux; Android 13; 23013RK75C Build/TKQ1.220905.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/158.0.8127.92 Mobile Safari/537.36';

const STV_APP_HEADERS: Record<string, string> = {
  'x-requested-with': APP_PACKAGE,
  // 官方 v8 书源 APPHD() 的 App 传输标识
  'x-stv-transport': 'app',
  'user-agent': STV_UA,
  accept: '*/*',
  'accept-language': 'zh-CN,zh;q=0.9,vi;q=0.8,en;q=0.7',
};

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

/**
 * 站点按 x-requested-with 区分「官方 App 通道」与「Web 通道」：
 * 带 com.sangtacviet.mobilereader → App 通道（国内移动网络实测可直连，读正文无需代理）；
 * 不带 / XMLHttpRequest → Web 通道（国内出口被地域分流，换源搜索/目录拿不到数据）。
 * ctx.html / fetchHtml 用桌面 Chrome UA 且没有 App 头，正是「国内直连换源搜不到书」的原因；
 * 因此书源全链路统一走 ctx.request + STV_APP_HEADERS，与 readchapter 保持同一客户端身份。
 */
async function appGet(ctx: SiteCtx, url: string, referer?: string): Promise<string> {
  await ensureBaseCookies(new URL(url).host);
  const res = await ctx.request(url, {
    method: 'GET',
    headers: { ...STV_APP_HEADERS, ...(referer ? { referer } : {}) },
    timeoutMs: 30_000,
  });
  audit('app get', { url: url.slice(0, 140), status: res.status, len: res.body.length });
  if (res.status !== 200) throw new Error(`SangTacViet：HTTP ${res.status}`);
  return res.body.replace(/^\uFEFF/, '');
}

interface StvSearchItem {
  host?: string;
  id?: string | number;
  name?: string;
  tname?: string;
  thumb?: string;
}

/** App 通道下搜索接口返回 {"code":100,"list":[{"host","id","name",...}]}，含中文原名 */
function parseBookJson(raw: string): BookRef[] {
  const start = raw.indexOf('{');
  let json: { code?: unknown; list?: StvSearchItem[] };
  try {
    json = JSON.parse(start >= 0 ? raw.slice(start) : raw) as typeof json;
  } catch {
    return [];
  }
  const list = Array.isArray(json.list) ? json.list : [];
  const out: BookRef[] = [];
  for (const it of list) {
    const host = String(it.host || '');
    const id = String(it.id || '');
    if (!/^[a-z0-9]+$/i.test(host) || !/^\d+$/.test(id)) continue;
    const title = clean(it.name || it.tname || '');
    if (!title) continue;
    out.push({
      url: `${BASE}/truyen/${host}/1/${id}/`,
      title,
      cover: coverOf(it.thumb),
    });
  }
  return out;
}

/**
 * 目录接口的中文原名缓存：书（host/bookId） → 章节ID → 中文名。
 * 只用于目录列表与阅读器标题，和正文提取链路完全隔离。
 */
const chineseNames = new Map<string, Map<string, string>>();

function tocKey(parts: { host: string; bookId: string }): string {
  return `${parts.host}/${parts.bookId}`;
}

/** oridata 与 data 同构，按「章节ID」取中文原名（不按下标，避免顺序错位） */
function parseOrigNames(raw: string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  if (!raw) return out;
  for (const block of raw.split('-//-')) {
    const fields = block.split('-/-');
    if (fields.length < 3) continue;
    const id = String(fields[1]).replace(/[^0-9]/g, '');
    const name = clean(fields.slice(2).join('-/-'));
    if (id && name && !out.has(id)) out.set(id, name);
  }
  return out;
}

/** 查缓存里的中文章节名；没有则返回空串，由调用方回退到 chaptername */
function cachedChapterName(url: string): string {
  const parts = bookParts(url);
  if (!parts?.chapterId) return '';
  return chineseNames.get(tocKey(parts))?.get(parts.chapterId) || '';
}

/**
 * 冷启动（JS 上下文重建、缓存为空）时补拉一次目录以填充中文名。
 * 只在正文已成功返回之后调用，带短超时且永不抛错，失败静默回退到越南语 chaptername。
 * 该请求不经过 grantcontext，不会刷新 readcontextid。
 */
async function chineseChapterName(ctx: SiteCtx, url: string): Promise<string> {
  const cached = cachedChapterName(url);
  if (cached) return cached;
  const parts = bookParts(url);
  if (!parts) return '';
  // 正文刚在备用域成功时，目录也走同一域名，避免 .pro 冷却期白等 8s 或标题退回越南语
  const domain = lastGoodDomain || new URL(BASE).host;
  const bookUrl = `https://${domain}/truyen/${parts.host}/1/${parts.bookId}/`;
  try {
    await withTimeout(loadChapterList(ctx, bookUrl, domain), 8_000, '目录中文名');
  } catch {
    return '';
  }
  return cachedChapterName(url);
}

async function loadChapterList(
  ctx: SiteCtx,
  url: string,
  domain: string = new URL(BASE).host,
): Promise<Chapter[]> {
  const parts = bookParts(url);
  if (!parts) return [];
  const api =
    `https://${domain}/index.php?ngmar=chapterlist&h=${encodeURIComponent(parts.host)}` +
    `&bookid=${encodeURIComponent(parts.bookId)}&sajax=getchapterlist&force=true`;
  await ensureBaseCookies(new URL(api).host);
  const res = await ctx.request(api, {
    method: 'GET',
    headers: { ...STV_APP_HEADERS, referer: url },
    timeoutMs: 30_000,
  });
  let json: { code?: unknown; data?: string; oridata?: string };
  try {
    json = JSON.parse(res.body) as { code?: unknown; data?: string; oridata?: string };
  } catch {
    return [];
  }
  if (!json.data) return [];
  // oridata 是同一批章节的原始中文名；缓存起来供阅读器标题使用
  const orig = parseOrigNames(json.oridata);
  if (orig.size) {
    chineseNames.set(tocKey(parts), orig);
    audit('toc orig names', { key: tocKey(parts), count: orig.size });
  }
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
    // 优先中文原名，回退越南语机翻名，最后才是序号占位
    const title = orig.get(chapterId) || clean(fields.slice(2).join('-/-')) || `第${out.length + 1}章`;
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

function errorText(json: StvReadResponse | null): string {
  const code = String(json?.code ?? '');
  const err = clean(json?.err || '');
  const suffix = err ? `（${err}）` : '';
  if (code === '12' || code === '13') {
    // 站点对起点 VIP 章要求登录 STV 账号，匿名 App 通道拿不到。
    // 文案里带「登录/订阅」让 Reader 的 paidOrApp 判定命中并触发自动换源。
    return '该章节为起点 VIP，需登录 STV 账号订阅后阅读' + suffix;
  }
  if (code === '10002') return '章节密钥已失效，请重新打开本章' + suffix;
  if (code === '7') return '站点要求重新建立会话' + suffix;
  if (code === '5') return '站点会话校验失败，请重试' + suffix;
  if (code === '1') return '站点拒绝了当前客户端标识' + suffix;
  return err || `接口暂时不可用（code ${code || '?'}）`;
}

/**
 * grantcontext 的响应会 Set-Cookie: readcontextid，key 与该 cookie 短时绑定。
 * 阅读器读完一章 800ms 后会预取下一章（约需 10s），期间用户再翻章必然形成并发：
 * 后一个 grant 覆盖全局 readcontextid，前一个 readchapter 就会拿到 code:10002。
 * 因此把整个 grant→key→read 作为一个不可交错的事务串行执行。
 */
let readQueue: Promise<unknown> = Promise.resolve();
function serializeRead<T>(task: () => Promise<T>): Promise<T> {
  const run = readQueue.then(task, task);
  readQueue = run.catch(() => undefined);
  return run;
}

/** 疑似会话/风控状态的状态码，值得换域名 fresh grant 重试 */
const RETRY_CODES = new Set(['10002', '7', '5', '4002', '4005', '4008', '21', '2']);

/** 直连被出口 IP 风控时，页面会话通道更可信；成功后本会话锁定，跳过必失败的直连 */
let preferPageChannel = false;
/** 上次读章成功的域名；下次开头优先复用，避免从已失效的出口重新试起 */
let lastGoodDomain = '';
/**
 * 域名级失败冷却。日志里同一出口的 grant 在几分钟内被反复重试（每次 300KB+），
 * 既拖慢翻章又持续给已过载的链路加压。确认故障后短暂跳过该域名/整组同出口域名。
 * 注意：只由「完整读取」的失败触发；预取的 12s 超时是本地预算，不代表域名真的挂了。
 */
const domainDownUntil = new Map<string, number>();
const isDomainCooling = (domain: string): boolean =>
  (domainDownUntil.get(domain) ?? 0) > Date.now();
function markDomainDown(domain: string, ms: number): void {
  domainDownUntil.set(domain, Date.now() + ms);
}
function clearDomainDown(domain: string): void {
  domainDownUntil.delete(domain);
}
function markSameExitDown(ms: number): void {
  for (const d of SAME_EXIT_DOMAIN) markDomainDown(d, ms);
}
/**
 * 页面通道熔断改为带冷却：pageEval 超时/Invalid URL 说明隐藏 WebView 上下文暂时起不来。
 * 旧实现整会话永久禁用，出口恢复后也再也不会尝试这条唯一备用通道。
 */
let pageChannelDownUntil = 0;
/** 备用域的页面通道单独计时：.pro 的 WebView 失败不代表 dns1 也起不来 */
const domainPageDownUntil = new Map<string, number>();

function pageBridge():
  | ((pageUrl: string, script: string, timeoutMs?: number) => Promise<{ status: number; html: string }>)
  | null {
  const agg = (
    globalThis as {
      agg?: {
        pageEval?: (
          siteId: string,
          pageUrl: string,
          script: string,
          timeoutMs?: number,
        ) => Promise<{ status: number; html: string }>;
      };
    }
  ).agg;
  const fn = agg?.pageEval;
  return typeof fn === 'function'
    ? (pageUrl, script, timeoutMs) => fn('sangtacviet', pageUrl, script, timeoutMs)
    : null;
}

/** 把基础 Cookie 写进平台 CookieManager（Android 桥接，桌面端为空操作） */
async function ensureBaseCookies(domain: string): Promise<void> {
  const agg = (
    globalThis as {
      agg?: { setSiteCookie?: (siteId: string, url: string, cookie: string) => Promise<unknown> };
    }
  ).agg;
  try {
    await agg?.setSiteCookie?.('sangtacviet', `https://${domain}/`, BASE_CK);
  } catch {
    /* 桌面端没有该桥接：session.fetch 自行管理分区 Cookie */
  }
}

/**
 * 备用域 dns1 由 Cloudflare 前置，readchapter 的会话校验需要站点页面下发的
 * PHPSESSID / _ac 等 Cookie；只靠 App 基础 Cookie + grant 的 readcontextid 时
 * 恒返回 code:7（{\"code\":7,\"time\":1000}）。直接读之前先取一次真实章节页，
 * 让 CookieManager 带上完整浏览器会话。失败也不影响后续尝试。
 */
async function warmupBackupDomain(ctx: SiteCtx, url: string, domain: string): Promise<void> {
  const parts = bookParts(url);
  if (!parts?.chapterId) return;
  const pageUrl = `https://${domain}/truyen/${parts.host}/1/${parts.bookId}/${parts.chapterId}/`;
  try {
    await withTimeout(appGet(ctx, pageUrl, pageUrl), 8_000, '备用域会话预热');
    audit('backup domain warmed', { domain });
  } catch (e) {
    audit('backup domain warmup failed', {
      domain,
      error: e instanceof Error ? e.message.slice(0, 120) : String(e),
    });
  }
}

/**
 * 官方 v8 书源的「页面内同步 XHR」通道：在隐藏 WebView 的真实章节页里发请求。
 * 页面由站点自己的脚本初始化会话（cookieenabled / PHPSESSID / token），
 * 请求带同源 Referer/Origin 与浏览器 TLS 指纹，可绕开对 OkHttp 直连出口的风控。
 * 只调 grantcontext 与 readchapter，返回原始 JSON，仍由 extractChinese 提取中文。
 */
function pageScript(spec: { host: string; bookId: string; chapterId: string }, origin: string): string {
  const h = JSON.stringify(spec.host);
  const b = JSON.stringify(spec.bookId);
  const c = JSON.stringify(spec.chapterId);
  const o = JSON.stringify(origin);
  return `(function(){
try{
  var H=${h},B=${b},C=${c},O=${o};
  try{document.cookie='cookieenabled=true; path=/';}catch(e0){}
  function G(u){
    var x=new XMLHttpRequest();x.open('GET',u,false);
    x.setRequestHeader('x-stv-transport','app');
    x.setRequestHeader('x-requested-with','com.sangtacviet.mobilereader');
    x.send();return x.responseText||'';
  }
  var ctx=G(O+'/io/grantcontext/context?hostid='+H+'&bookid='+B);
  if(ctx.length<1000)return 'AGGERR|grant '+ctx.length;
  var k='',pa=window.app,pc=window.Capacitor;
  var dH=Object.getOwnPropertyDescriptor(document,'hidden');
  var dV=Object.getOwnPropertyDescriptor(document,'visibilityState');
  try{
    // 隐藏 WebView 恒 hidden=true，新脚本会据此拒绝产出 chapterkey
    Object.defineProperty(document,'hidden',{configurable:true,get:function(){return false}});
    Object.defineProperty(document,'visibilityState',{configurable:true,get:function(){return 'visible'}});
    window.Capacitor={Plugins:{Http:{get:function(){return Promise.resolve({})}}},Platform:'android',isNativePlatform:function(){return true}};
    window.app={reader:{},net:{evalCookie:function(){}}};
    var ev=eval(ctx);
    k=(ev&&typeof ev==='string'&&ev.length>10)?ev:String(window.app.reader.chapterkey||'');
  }catch(e){return 'AGGERR|eval '+e}
  finally{
    window.app=pa;window.Capacitor=pc;
    try{
      if(dH)Object.defineProperty(document,'hidden',dH);else Reflect.deleteProperty(document,'hidden');
      if(dV)Object.defineProperty(document,'visibilityState',dV);else Reflect.deleteProperty(document,'visibilityState');
    }catch(e2){}
  }
  if(k.length<10)return 'AGGERR|key '+k.length;
  return G(O+'/index.php?sajax=readchapter&h='+H+'&bookid='+B+'&c='+C+'&key='+encodeURIComponent(k));
}catch(e){return 'AGGERR|'+e}
})()`;
}

async function fetchReadViaPage(url: string, domain: string): Promise<StvReadResponse> {
  const bridge = pageBridge();
  if (!bridge) throw new Error('SangTacViet：页面通道不可用');
  const parts = bookParts(url);
  if (!parts || !parts.chapterId) throw new Error('SangTacViet：无法识别章节地址');
  const spec = { host: parts.host, bookId: parts.bookId, chapterId: parts.chapterId };
  const origin = `https://${domain}`;
  const page = `${origin}/truyen/${spec.host}/1/${spec.bookId}/${spec.chapterId}/`;
  const tag = `${domain}|page|${spec.host}/${spec.bookId}/${spec.chapterId}`;
  audit('page channel start', { tag });
  const res = await withTimeout(bridge(page, pageScript(spec, origin), 30_000), 35_000, '页面通道');
  const raw = (res.html || '').replace(/^\uFEFF/, '').trim();
  audit('page channel raw', { tag, status: res.status, len: raw.length });
  if (raw.startsWith('AGGERR|') || raw.length < 200) {
    throw new Error(`SangTacViet：页面通道无有效返回（${raw.slice(0, 80)}）`);
  }
  const start = raw.indexOf('{');
  try {
    return JSON.parse(start >= 0 ? raw.slice(start) : raw) as StvReadResponse;
  } catch {
    throw new Error('SangTacViet：页面通道返回格式异常');
  }
}

/**
 * 串行执行读章事务。每个域名先走 OkHttp 直连；非 0（尤其 code:7「要求
 * cookieenabled/reload」、code:5/4003）时改走页面会话通道，再不行才换镜像域名。
 * 页面通道成功后本会话锁定，后续章节直接进入该通道，省掉必失败的直连。
 *
 * light=true 是预取专用：只在上次可用域名（或首选域名）上做一次短超时直连，
 * 不走页面通道、不轮换域名，失败快速返回。这样预取不会长期占用串行队列，
 * 也不会用几分钟的兜底链拖慢前台翻章；失败交由 Reader 的退避重试处理。
 */
async function fetchReadSerialized(
  ctx: SiteCtx,
  url: string,
  light = false,
  lightTimeoutMs?: number,
): Promise<StvReadResponse> {
  return serializeRead(async () => {
    // VIP 章短期冷却：命中直接抛可读文案，不再白发 grant（换源由 Reader 处理）
    const vp = bookParts(url);
    const vipKey = `${vp?.host ?? ''}|${vp?.chapterId ?? ''}`;
    const vipUntil = vipChapterUntil.get(vipKey) ?? 0;
    if (Date.now() < vipUntil) {
      audit('vip chapter cached skip', { key: vipKey });
      throw new Error('SangTacViet：该章节为起点 VIP，需登录 STV 账号订阅后阅读');
    }

    let last: StvReadResponse | null = null;
    let lastError = '';
    const canPage = pageBridge() !== null;

    // 上次成功的域名排到最前，省掉从已失效出口重试的时间
    const order = lastGoodDomain
      ? [lastGoodDomain, ...DOMAINS.filter((d) => d !== lastGoodDomain)]
      : DOMAINS.slice();

    const attempt = async (domain: string, viaPage: boolean): Promise<StvReadResponse | null> => {
      try {
        const json = viaPage
          ? await fetchReadViaPage(url, domain)
          : await fetchRead(ctx, url, domain, light, lightTimeoutMs);
        audit('read response', {
          code: json.code,
          err: json.err,
          domain,
          via: viaPage ? 'page' : 'direct',
          light,
        });
        // VIP 章（需登录）：记入短期冷却，避免后续退避/翻章反复白发 grant
        if (String(json.code) === '12' || String(json.code) === '13') {
          const cp = bookParts(url);
          const ck = `${cp?.host ?? ''}|${cp?.chapterId ?? ''}`;
          vipChapterUntil.set(ck, Date.now() + VIP_CHAPTER_COOLDOWN);
          audit('vip chapter marked', { key: ck, code: json.code, cooldownMs: VIP_CHAPTER_COOLDOWN });
        }
        return json;
      } catch (e) {
        lastError = e instanceof Error ? e.message : String(e);
        audit('domain read error', { domain, via: viaPage ? 'page' : 'direct', error: lastError });
        return null;
      }
    };

    if (light) {
      const domain = lastGoodDomain || DOMAINS[0];
      // 出口刚被完整读取判定故障时不要撞墙：快速失败，交给后台退避重试
      if (isDomainCooling(domain)) {
        audit('prefetch skipped in cooldown', { domain });
        throw new Error('SangTacViet：出口暂时不可用，稍后重试');
      }
      await ensureBaseCookies(domain);
      const json = await attempt(domain, false);
      if (json && String(json.code) === '0') {
        lastGoodDomain = domain;
        clearDomainDown(domain);
        return json;
      }
      if (json) last = json;
      throw new Error(
        last ? `SangTacViet：${errorText(last)}` : lastError || 'SangTacViet：预取暂不可用',
      );
    }

    for (let i = 0; i < order.length; i++) {
      const domain = order[i];
      await ensureBaseCookies(domain);
      lastError = '';

      // 冷却期内直接跳过：整组同出口故障 / dns1 的 code:7 都不值得反复重试
      if (isDomainCooling(domain)) {
        audit('skip domain in cooldown', { domain });
        continue;
      }

      // dns1 的 readchapter 需要页面会话 Cookie；预热一次再走 App 直连
      if (!SAME_EXIT_DOMAIN.has(domain) && !preferPageChannel) {
        await warmupBackupDomain(ctx, url, domain);
      }

      let json: StvReadResponse | null = null;
      if (!preferPageChannel) json = await attempt(domain, false);
      if (json && String(json.code) === '0') {
        lastGoodDomain = domain;
        clearDomainDown(domain);
        pageChannelDownUntil = 0;
        domainPageDownUntil.delete(domain);
        return json;
      }
      if (json) last = json;
      if (json && !RETRY_CODES.has(String(json.code))) break;

      // 直连网络层失败：把同出口域名整组冷却，避免 15s 连接超时重复三次
      if (isNetworkError(lastError) && SAME_EXIT_DOMAIN.has(domain)) {
        markSameExitDown(20_000);
        audit('same exit marked down', { domain, error: lastError.slice(0, 120), cooldownMs: 20_000 });
      }
      // dns1 的 grant 正常但 readchapter 恒 code:7：会话绑定问题，短时内不要每章都重试
      if (json && String(json.code) === '7' && !SAME_EXIT_DOMAIN.has(domain)) {
        markDomainDown(domain, 15_000);
        audit('domain code7 cooldown', { domain, cooldownMs: 15_000 });
      }
      // 证书链失败短期内不会自愈，同域名页面通道也不可信
      const certFailed = /CertPathValidatorException|Trust anchor|SSLHandshakeException|certificate/i.test(lastError);
      if (certFailed) markDomainDown(domain, 30_000);
      const pageCooling = SAME_EXIT_DOMAIN.has(domain)
        ? Date.now() < pageChannelDownUntil
        : Date.now() < (domainPageDownUntil.get(domain) ?? 0);
      if (canPage && !pageCooling && !certFailed) {
        audit('switch to page channel', { domain, code: json?.code });
        const paged = await attempt(domain, true);
        if (paged && String(paged.code) === '0') {
          preferPageChannel = true;
          lastGoodDomain = domain;
          clearDomainDown(domain);
          pageChannelDownUntil = 0;
          domainPageDownUntil.delete(domain);
          return paged;
        }
        if (paged) last = paged;
        if (paged && !RETRY_CODES.has(String(paged.code))) break;
        // 页面上下文没建立起来（about:blank / 返回 HTML / 超时）时暂停通道；
        // 60s 后允许再试，避免出口恢复后整会话都失去这条备用通道。
        if (/Invalid URL|Unexpected token '<'|pageEval timeout|AGGERR/i.test(lastError)) {
          if (SAME_EXIT_DOMAIN.has(domain)) pageChannelDownUntil = Date.now() + 60_000;
          else domainPageDownUntil.set(domain, Date.now() + 30_000);
          preferPageChannel = false;
          audit('page channel paused', {
            domain,
            error: lastError.slice(0, 120),
            cooldownMs: SAME_EXIT_DOMAIN.has(domain) ? 60_000 : 30_000,
          });
        }
      }
      audit('retry on next domain', { code: json?.code ?? last?.code, domain });
    }
    throw new Error(
      last ? `SangTacViet：${errorText(last)}` : lastError || 'SangTacViet：接口暂时不可用',
    );
  });
}

interface StvAppStub {
  reader: { chapterkey?: unknown };
  net: { evalCookie(): void };
}

/** 恢复 eval 期间临时改写的 document 可见性属性，不影响阅读器页面 */
function restoreDocProp(doc: Document, name: string, own?: PropertyDescriptor): void {
  try {
    if (own) Object.defineProperty(doc, name, own);
    else Reflect.deleteProperty(doc, name);
  } catch {
    /* 极少数 WebView 不允许删除：保留覆盖值，不影响后续章节 */
  }
}

/**
 * grantcontext 返回的是服务端下发的混淆 JS，密钥不在明文里（由编码表动态解出），
 * 必须执行脚本：它通过 __defineGetter__ 把 key 写成 window.app.reader.chapterkey 的 getter，
 * 读取 getter 时才计算，而计算过程会检查 document.hidden —— 页面不可见（后台、锁屏、
 * 隐藏 WebView）时拒绝产出 key，表现为 grant 200 但 keyLen=0。
 * 阅读器主 WebView 在部分 Android 生命周期下 hidden 恒为 true，页面通道的隐藏 WebView
 * 更是必然 true。故执行期间把 hidden / visibilityState 临时覆盖为前台，取完 key 再按原
 * descriptor 恢复。脚本同步执行、不发网络请求、不用定时器，覆盖窗口仅几十毫秒。
 * 用间接 eval 在全局作用域执行，并保存/恢复 window.app / window.Capacitor，避免污染主页面。
 */
function evalChapterKey(js: string): string {
  const w = window as Window & {
    app?: StvAppStub;
    Capacitor?: Record<string, unknown>;
  };
  const prevApp = w.app;
  const prevCapacitor = w.Capacitor;
  const doc = w.document;
  const ownHidden = Object.getOwnPropertyDescriptor(doc, 'hidden');
  const ownVisibility = Object.getOwnPropertyDescriptor(doc, 'visibilityState');
  w.Capacitor = {
    Plugins: { Http: { get: () => Promise.resolve({}) } },
    Platform: 'android',
    isNativePlatform: () => true,
  };
  w.app = { reader: {}, net: { evalCookie() {} } };
  try {
    Object.defineProperty(doc, 'hidden', { configurable: true, get: () => false });
    Object.defineProperty(doc, 'visibilityState', { configurable: true, get: () => 'visible' });
    (new Function('return eval(arguments[0])')).call(window, js);
    return String(w.app.reader.chapterkey ?? '');
  } finally {
    restoreDocProp(doc, 'hidden', ownHidden);
    restoreDocProp(doc, 'visibilityState', ownVisibility);
    w.app = prevApp;
    w.Capacitor = prevCapacitor;
  }
}

/** bridge 异常时 Promise 可能永不 settle，加 JS 侧超时兜底，避免阅读器无限加载 */
function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`SangTacViet：${label}超时`)), ms);
    p.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

/**
 * key 复用缓存。代码层已确认 grant 的 key 按「书 + 会话」派生，而非按章：
 *  - grant URL 只有 hostid/bookid，没有 chapterId；
 *  - 解 key 的混淆脚本执行时不读 location / document.cookie，明文里也没有章节号；
 *  - 并发 grant 覆盖全局 readcontextid 会让前一章拿 code:10002 —— 说明它绑定会话而非章节。
 * 因此同一会话内同一本书的后续章节可以复用同一个 key，省掉每章 ~300KB 的 grant
 * 和十几秒的抖动。失效自愈：复用 read 返回会话类错误时清缓存、重新 grant 一次再读。
 */
interface CachedReadKey {
  key: string;
  at: number;
}
const readKeyCache = new Map<string, CachedReadKey>();
/** 保守 TTL：覆盖正常连续翻章节奏；过期或会话失效都会自动重新 grant */
const READ_KEY_TTL = 60_000;
/**
 * 复用失败熔断：若某本书连续 N 次复用都被判会话失效，说明 key 实际按章绑定
 * （或该书环境不允许复用）。此时暂时禁用复用，回退到原来的每章 grant，
 * 保证最坏情况也不比旧版更慢、更费流量。
 */
const reuseFailCount = new Map<string, number>();
const reuseDisabledUntil = new Map<string, number>();
const REUSE_FAIL_LIMIT = 2;
const REUSE_DISABLE_MS = 5 * 60_000;

/**
 * VIP 章（code:12/13，需登录 STV 账号）无法用匿名通道解锁。确认后短时记住，
 * 避免后台退避重试与前台翻章反复发 300KB grant、白等几十秒仍读不出来。
 * 换源/登录后可换章，冷却只针对同一章，且到期后会重新尝试。
 */
const vipChapterUntil = new Map<string, number>();
const VIP_CHAPTER_COOLDOWN = 10 * 60_000;

function parseReadJson(body: string): StvReadResponse {
  const raw = body.replace(/^\uFEFF/, '').trim();
  const start = raw.indexOf('{');
  try {
    return JSON.parse(start >= 0 ? raw.slice(start) : raw) as StvReadResponse;
  } catch {
    throw new Error('SangTacViet：章节接口返回格式异常');
  }
}

/**
 * v8 App 协议读取一章。优先复用本书会话内已授权的 key（只需一次 read），
 * 缓存未命中或失效时才走 grant → key → read。失败直接抛出可读错误，
 * 不回退到旧的 Web POST 协议（会触发 reCAPTCHA）。
 */
async function fetchRead(
  ctx: SiteCtx,
  url: string,
  domain: string = DOMAINS[0],
  light = false,
  lightTimeoutMs?: number,
): Promise<StvReadResponse> {
  const parts = bookParts(url);
  if (!parts || !parts.chapterId) throw new Error('SangTacViet：无法识别章节地址');
  // 提前捕获，避免闭包内失去类型收窄
  const { host, bookId, chapterId } = parts;
  const origin = `https://${domain}`;
  const referer = `${origin}/truyen/${host}/1/${bookId}/${chapterId}/`;
  const headers: Record<string, string> = { ...STV_APP_HEADERS, origin, referer };
  const tag = `${domain}|${host}/${bookId}/${chapterId}`;
  // 预取首次 12s 快速试水，后台退避重试放宽到 20s / 30s
  const timeoutMs = light ? (lightTimeoutMs ?? 12_000) : 40_000;
  const cacheKey = `${domain}|${host}|${bookId}`;
  const apiOf = (key: string): string =>
    `${origin}/index.php?sajax=readchapter&h=${encodeURIComponent(host)}` +
    `&bookid=${encodeURIComponent(bookId)}&c=${encodeURIComponent(chapterId)}` +
    `&key=${encodeURIComponent(key)}`;

  // 复用路径：跳过 grant 直接 read，省掉每章 ~300KB 下载与 grant 抖动。
  const reuseCooling = Date.now() < (reuseDisabledUntil.get(cacheKey) ?? 0);
  const cached = readKeyCache.get(cacheKey);
  if (cached && !reuseCooling && Date.now() - cached.at < READ_KEY_TTL) {
    audit('key reuse try', { tag, ageMs: Date.now() - cached.at });
    try {
      const res = await withTimeout(
        ctx.request(apiOf(cached.key), { method: 'GET', headers, timeoutMs }),
        timeoutMs + 3_000,
        '章节请求(复用key)',
      );
      audit('read raw', { tag, status: res.status, len: res.body.length, reused: true });
      const json = parseReadJson(res.body);
      if (String(json.code) === '0') {
        // 成功即续期并清零失败计数：连续翻章期间一直复用，摊薄一次 grant 成本
        cached.at = Date.now();
        reuseFailCount.delete(cacheKey);
        audit('key reuse hit', { tag });
        return json;
      }
      audit('key reuse stale', { tag, code: json.code });
      // 业务错误（章节锁定等）不代表 key 失效，交回上层，别白发一次 grant
      if (!RETRY_CODES.has(String(json.code))) return json;
      // 会话类失效：清缓存，回退到一次 fresh grant。连续失败则熔断复用。
      readKeyCache.delete(cacheKey);
      const fails = (reuseFailCount.get(cacheKey) ?? 0) + 1;
      reuseFailCount.set(cacheKey, fails);
      if (fails >= REUSE_FAIL_LIMIT) {
        reuseDisabledUntil.set(cacheKey, Date.now() + REUSE_DISABLE_MS);
        audit('key reuse disabled', { tag, fails, cooldownMs: REUSE_DISABLE_MS });
      }
    } catch (e) {
      // 网络层失败不代表 key 失效：保留缓存，把原始错误透传给外层多路径兜底。
      // 必须保留错误文案（failed to connect/timeout/end of stream），
      // 外层 isNetworkError 依赖它来判定并冷却同一出口。
      throw e instanceof Error ? e : new Error(String(e));
    }
  }

  // 常规路径：grant → key → read
  const grantUrl =
    `${origin}/io/grantcontext/context?hostid=${encodeURIComponent(parts.host)}` +
    `&bookid=${encodeURIComponent(parts.bookId)}`;
  audit('grant start', { tag });
  const grant = await withTimeout(
    ctx.request(grantUrl, { method: 'GET', headers, timeoutMs }),
    timeoutMs + 3_000,
    '密钥请求',
  );
  audit('grant response', { tag, status: grant.status, len: grant.body.length });
  if (grant.status !== 200 || grant.body.length < 1000) {
    throw new Error(`SangTacViet：密钥接口无有效返回（HTTP ${grant.status}, ${grant.body.length} B）`);
  }

  const key = evalChapterKey(grant.body);
  audit('grant key', { tag, keyLen: key.length });
  if (key.length < 10) {
    throw new Error('SangTacViet：未能从密钥脚本解出 chapterkey');
  }

  const res = await withTimeout(
    ctx.request(apiOf(key), { method: 'GET', headers, timeoutMs }),
    timeoutMs + 3_000,
    '章节请求',
  );
  audit('read raw', { tag, status: res.status, len: res.body.length });
  const json = parseReadJson(res.body);
  // 只有成功才缓存 key：失败时会话可能已轮换，缓存旧 key 反而拖慢下一章
  if (String(json.code) === '0') {
    readKeyCache.set(cacheKey, { key, at: Date.now() });
    audit('key cached', { tag, ttlMs: READ_KEY_TTL });
  }
  return json;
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
    const doc = parseHtml(await appGet(ctx, BASE + '/'));
    const books = parseBookCards(doc);
    return books.length ? [{ title: '推荐', books: books.slice(0, 40) }] : [];
  },

  async search(ctx, keyword) {
    const k = encodeURIComponent(keyword);
    // 官方 App 搜索参数；带 App 头时接口返回 JSON list（中文原名），
    // 若服务端仍按 Web 通道返回 HTML 卡片，则退回原有解析。
    const queries = [
      `method=search&findinname=${k}&find=&minc=0&step=20&p=0&sort=&tag=`,
      `method=search&find=${k}&findinname=&minc=0&step=20&p=0&sort=&tag=`,
    ];
    const out: BookRef[] = [];
    const seen = new Set<string>();
    for (const q of queries) {
      try {
        const body = await appGet(ctx, `${BASE}/io/searchtp/searchBooks?${q}`, BASE + '/');
        const refs = body.trimStart().startsWith('{')
          ? parseBookJson(body)
          : parseBookCards(parseHtml(body));
        audit('search', { q: q.split('&')[0], results: refs.length });
        for (const ref of refs) {
          if (seen.has(ref.url)) continue;
          seen.add(ref.url);
          out.push(ref);
        }
      } catch (e) {
        audit('search error', { error: e instanceof Error ? e.message : String(e) });
        /* 尝试下一个查询方式 */
      }
      if (out.length) break;
    }
    return out.slice(0, 40);
  },

  async detail(ctx, url) {
    const html = await appGet(ctx, url, BASE + '/');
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

  async chapter(ctx, url, _onPartial?, opts?): Promise<ChapterContent> {
    // v8 App 协议：grantcontext 取密钥 → readchapter GET；data 已含 <i t="原始中文">，
    // 不需要人工验证，也不需要解析章节页 DOM。
    const light = !!opts?.light;
    const json = await fetchReadSerialized(ctx, url, light, opts?.lightTimeoutMs);
    // 业务错误码（VIP / 章节锁定等）必须在这里转成可读文案抛出：
    // 否则会走到下面的「没有提取到中文正文」，丢掉 code:12 的 VIP 语义，
    // Reader 的 paidOrApp 判定匹配不到「登录」，就不会自动换源。
    if (String(json.code) !== '0') {
      throw new Error(`SangTacViet：${errorText(json)}`);
    }
    const paragraphs = extractChinese(json.data || '');
    audit('chapter parsed', { paragraphs: paragraphs.length, light });
    if (!paragraphs.length) {
      throw new Error('SangTacViet：接口返回里没有提取到中文正文');
    }
    // 只替换标题：中文原名来自目录接口 oridata，正文仍是原来的 <i t> 提取结果。
    // 目录请求不走 grantcontext、不占串行读章队列，且命中缓存后立即返回；
    // 预取也必须取中文名，否则预取写入缓存的标题是越南语，翻章秒开时会显示错。
    const origName = await chineseChapterName(ctx, url);
    if (origName) audit('chapter title from oridata', origName);
    return {
      title: origName || clean(json.chaptername || '正文'),
      paragraphs,
    };
  },
};

export default site;
