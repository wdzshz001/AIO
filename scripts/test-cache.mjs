/**
 * 章节缓存回归测试（Node 环境无 indexedDB，正好验证纯内存路径与降级）。
 *
 * 覆盖：缓存 key 版本前缀、持久化准入（video/streaming 不落盘）、内存同步命中、
 * TTL 过期、视频短缓存、Android 图片代理地址跟随端口刷新、清理操作。
 * 这些逻辑以前只能靠真机翻章验证；这里用 Date.now 打桩模拟过期，不改运行时代码。
 */
import assert from 'node:assert/strict';
import {
  clearContentCache,
  contentCacheKey,
  contentCacheStats,
  getContentCache,
  putContentCache,
  putMediaCache,
  readContentCache,
  readMediaCache,
  removeContentCache,
} from '../packages/ui/src/contentCache.ts';

const content = (over = {}) => ({ title: '第1章', paragraphs: ['正文一', '正文二'], ...over });

// 1. key 版本前缀（改清洗规则时必须升版本，否则旧缓存继续命中）
assert.equal(contentCacheKey('ttks', 'https://a.com/1'), 'v5|ttks|https://a.com/1');
assert.notEqual(contentCacheKey('ttks', 'https://a.com/1'), contentCacheKey('ttks', 'https://a.com/2'));
assert.ok(contentCacheKey('ttks', 'u').startsWith('v5|'));

// 2. 无 indexedDB 时统计/清理安全降级
assert.deepEqual(await contentCacheStats(), { count: 0, bytes: 0 });
assert.equal(await getContentCache('missing'), null);

// 3. 正文落内存；视频/流式不落盘也不落内存
await putContentCache('k-text', content());
assert.deepEqual(await getContentCache('k-text'), content());
assert.equal(readContentCache('k-text').paragraphs.length, 2);
await putContentCache('k-video', content({ video: { url: 'https://cdn/x.m3u8', kind: 'hls' } }));
assert.equal(readContentCache('k-video'), null, '视频地址带时效，不应持久化');
await putContentCache('k-streaming', content({ streaming: true }));
assert.equal(readContentCache('k-streaming'), null);

// 4. TTL 过期后失效并清理（12h）
{
  const realNow = Date.now;
  Date.now = () => realNow() + 13 * 60 * 60_000;
  try {
    assert.equal(readContentCache('k-text'), null);
  } finally {
    Date.now = realNow;
  }
  assert.equal(await getContentCache('k-text'), null, '过期后无 IndexedDB 兜底应返回 null');
}

// 5. 视频页会话内短缓存（10min）
putMediaCache('m-1', content({ video: { url: 'u', kind: 'hls' } }));
assert.equal(readMediaCache('m-1').video.kind, 'hls');
putMediaCache('m-novideo', content());
assert.equal(readMediaCache('m-novideo'), null, '不含视频的内容不进视频缓存');
{
  const realNow = Date.now;
  Date.now = () => realNow() + 11 * 60_000;
  try {
    assert.equal(readMediaCache('m-1'), null);
  } finally {
    Date.now = realNow;
  }
}

// 6. Android 图片代理地址：换端口后读出时自动改写
{
  const oldProxy =
    'http://127.0.0.1:12345/media?u=' + encodeURIComponent('https://cdn.example.com/a.jpg') +
    '&r=' + encodeURIComponent('https://ref.example.com');
  const c = content({ images: [oldProxy, 'https://cdn.example.com/direct.jpg'] });
  globalThis.agg = {
    platform: 'android',
    proxyUrl: (raw, referer) =>
      'http://127.0.0.1:9999/media?u=' + encodeURIComponent(raw) + '&r=' + encodeURIComponent(referer),
  };
  try {
    await putContentCache('k-android', c);
    const hit = readContentCache('k-android');
    assert.ok(hit.images[0].startsWith('http://127.0.0.1:9999/media?'), '旧端口应被改写成当前端口');
    assert.ok(hit.images[0].includes(encodeURIComponent('https://cdn.example.com/a.jpg')));
    assert.equal(hit.images[1], 'https://cdn.example.com/direct.jpg', '非代理地址不应改写');
    // 刷新结果写回内存，重复读不再重复改写
    assert.equal(readContentCache('k-android'), hit);
  } finally {
    delete globalThis.agg;
  }
}
{
  // 桌面端（无 agg.proxyUrl）不应改写任何地址
  const src = 'http://127.0.0.1:12345/media?u=' + encodeURIComponent('https://cdn.example.com/a.jpg');
  const c = content({ images: [src] });
  await putContentCache('k-desktop', c);
  assert.equal(readContentCache('k-desktop'), c);
}

// 7. 单章移除与全清
removeContentCache('k-desktop');
assert.equal(readContentCache('k-desktop'), null);
assert.equal(await clearContentCache(), 0);
assert.equal(readContentCache('k-android'), null);
assert.equal(readMediaCache('m-1'), null);

console.log('content cache tests OK');
