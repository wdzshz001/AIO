import { net } from 'electron';

/** 媒体代理地址：渲染进程不直接连 CDN，统一由主进程带 UA/Referer 取流 */
export function mediaProxyUrl(target: string, referer?: string, userAgent?: string, cookies?: string): string {
  const p = new URLSearchParams({ u: target });
  if (referer) p.set('r', referer);
  if (userAgent) p.set('ua', userAgent);
  if (cookies) p.set('ck', cookies);
  return `aggmedia://stream/?${p.toString()}`;
}

/** 把 m3u8 里的相对地址全部改写成代理地址 */
export function rewritePlaylist(
  text: string,
  base: string,
  referer: string,
  userAgent?: string,
  cookies?: string,
): string {
  return text
    .split(/\r?\n/)
    .map((line) => {
      const t = line.trim();
      if (!t) return line;
      if (t.startsWith('#')) {
        return line.replace(
          /URI="([^"]+)"/g,
          (_m, uri: string) =>
            `URI="${mediaProxyUrl(new URL(uri, base).toString(), referer, userAgent, cookies)}"`,
        );
      }
      return mediaProxyUrl(new URL(t, base).toString(), referer, userAgent, cookies);
    })
    .join('\n');
}

/**
 * `aggmedia://stream/?u=...` 的协议处理器。
 * 必须用 net.fetch（Chromium 网络栈，会走系统代理）；Node 的 fetch 不走系统代理，
 * 在有代理的环境里直连 CDN 会超时，表现为播放器一直 0:00。
 */
export async function handleAggmediaRequest(request: Request, defaultUA: string): Promise<Response> {
  const url = new URL(request.url);
  const target = url.searchParams.get('u');
  if (!target) return new Response('missing u', { status: 400 });

  const referer = url.searchParams.get('r') || '';
  const ua = url.searchParams.get('ua') || defaultUA;
  const cookies = url.searchParams.get('ck') || '';
  const headers: Record<string, string> = {
    'user-agent': ua,
    accept: '*/*',
    'accept-language': 'zh-CN,zh;q=0.9',
  };
  if (referer) headers.referer = referer;
  if (cookies) headers.cookie = cookies;
  const range = request.headers.get('range');
  if (range) headers.range = range;

  let upstream: Response;
  try {
    upstream = await net.fetch(target, { headers, redirect: 'follow' });
  } catch (e) {
    return new Response('upstream error: ' + (e as Error).message, { status: 502 });
  }

  const ctype = upstream.headers.get('content-type') || '';
  const isPlaylist = /mpegurl/i.test(ctype) || /\.m3u8(\?|$)/i.test(target);

  if (isPlaylist) {
    const text = await upstream.text();
    return new Response(rewritePlaylist(text, target, referer, ua, cookies), {
      status: upstream.status,
      headers: {
        'content-type': 'application/vnd.apple.mpegurl',
        'access-control-allow-origin': '*',
        'cache-control': 'no-store',
      },
    });
  }

  // mp4 这类由 <video> 直接加载的文件必须原样返回上游 Response：
  // 重新包装成 new Response(stream) 会让 Chromium 媒体加载器报 MEDIA_ERR_SRC_NOT_SUPPORTED。
  const isDirectVideo =
    /^video\/(mp4|x-m4v|webm|quicktime)/i.test(ctype) ||
    /\.(mp4|m4v|webm|mov)(\?|$)/i.test(target);
  if (isDirectVideo) return upstream;

  const body = upstream.body;
  const out = new Headers({
    'content-type': ctype || 'application/octet-stream',
    'access-control-allow-origin': '*',
    'accept-ranges': 'bytes',
  });
  const contentLength = upstream.headers.get('content-length');
  if (contentLength) out.set('content-length', contentLength);
  const contentRange = upstream.headers.get('content-range');
  if (contentRange) out.set('content-range', contentRange);
  // 图片/HLS 分片是重复访问最多的资源，交给 Chromium HTTP 缓存
  if (/^image\//i.test(ctype)) {
    out.set('cache-control', 'public, max-age=604800, immutable');
  } else if (/\.(ts|m4s)(\?|$)/i.test(target) || /video\/(mp2t|iso\.segment)/i.test(ctype)) {
    out.set('cache-control', 'public, max-age=86400');
  }

  // 分片（.ts / .m4s 等）由 hls.js 用 fetch 读取，需要补 CORS；仍然流式透传
  return new Response(body, { status: upstream.status, headers: out });
}
