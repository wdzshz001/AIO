/**
 * SiteCtx 请求编排回归测试（纯 mock，不联网、不启动 Electron / WebView）。
 *
 * 覆盖 createCtx 的确定性逻辑：静态优先、拦截降级渲染、HTML 缓存与淘汰、
 * needsRender / opts.render、json 解析、verify 清缓存、absUrl。
 * 这些以前只能靠真机日志验证，改编排参数时无法快速回归。
 */
import assert from 'node:assert/strict';
import { createCtx, looksBlocked } from '../packages/core/src/ctx.ts';
import { configureRuntime, runtime } from '../packages/core/src/runtime.ts';

const LONG = '<html>' + '正文内容'.repeat(120) + '</html>';
const BLOCKED = { html: 'Just a moment...', status: 200 };
const ok = (html = LONG, status = 200) => ({ html, status });
const site = { id: 'test:site', name: '测试源', baseUrl: 'https://example.com/dir/' };
const u = 'https://example.com/dir/p1';

/** 一个只实现 createCtx 会用到的方法的 HostBridge，附带调用计数与最后一组参数 */
function harness(overrides = {}) {
  const state = { calls: { fetch: 0, render: 0, request: 0, verify: 0 }, renderOpts: null, requestOpts: null };
  const bridge = {
    async fetchHtml() {
      state.calls.fetch++;
      return overrides.fetchHtml ? overrides.fetchHtml() : ok();
    },
    async renderHtml(_siteId, _url, opts) {
      state.calls.render++;
      state.renderOpts = opts;
      return overrides.renderHtml ? overrides.renderHtml() : ok();
    },
    async request(_siteId, _url, opts) {
      state.calls.request++;
      state.requestOpts = opts;
      return overrides.request ? overrides.request() : { status: 200, body: '{}' };
    },
    async verifySite() {
      state.calls.verify++;
      return overrides.verifySite ? overrides.verifySite() : true;
    },
  };
  return { bridge, state };
}

// 1. 拦截页判定：状态码、短页、JSON 接口、特征串
assert.equal(looksBlocked(LONG, 200), false);
for (const status of [403, 429, 503]) {
  assert.equal(looksBlocked(LONG, status), true, `status ${status} 应判拦截`);
}
assert.equal(looksBlocked('{"list":[]}', 200), false, 'JSON 接口不应误判为拦截页');
assert.equal(looksBlocked('  [{"a":1}]', 200), false);
assert.equal(looksBlocked('short page', 200), true, '过短页面视为拦截');
assert.equal(looksBlocked(LONG + 'Please complete human verification', 200), true);
assert.equal(looksBlocked(LONG + '安全验证', 200), true);
assert.equal(looksBlocked('{"a":1}', 403), true, '状态码优先于 JSON 判定');

// 2. 静态请求优先 + 命中缓存不重复请求
configureRuntime({ htmlTtlMs: 5 * 60_000 });
{
  const h = harness();
  const ctx = createCtx(h.bridge, site);
  assert.equal(await ctx.html(u), LONG);
  assert.equal(await ctx.html(u), LONG);
  assert.equal(h.state.calls.fetch, 1);
  assert.equal(h.state.calls.render, 0);

  // 缓存 key 包含 url / render / scroll / waitFor / script
  await ctx.html('https://example.com/dir/p2');
  await ctx.html(u, { waitFor: '.ready' });
  await ctx.html(u, { script: 'window.__x=1' });
  assert.equal(h.state.calls.fetch, 4);
  await ctx.html(u, { render: true });
  assert.equal(h.state.calls.fetch, 4, '显式 render 不应走静态请求');
  assert.equal(h.state.calls.render, 1);
  assert.equal(h.state.renderOpts.timeoutMs, 45_000);

  ctx.clearCache();
  await ctx.html(u);
  assert.equal(h.state.calls.fetch, 5, 'clearCache 后应重新请求');
}

// 3. TTL = 0（关闭缓存）
{
  configureRuntime({ htmlTtlMs: 0 });
  const h = harness();
  const ctx = createCtx(h.bridge, site);
  await ctx.html(u);
  await ctx.html(u);
  assert.equal(h.state.calls.fetch, 2);
  configureRuntime({ htmlTtlMs: 5 * 60_000 });
}

// 4. 缓存上限 64，淘汰最旧
{
  const h = harness();
  const ctx = createCtx(h.bridge, site);
  for (let i = 0; i < 64; i++) await ctx.html(`https://example.com/p/${i}`);
  assert.equal(h.state.calls.fetch, 64);
  await ctx.html('https://example.com/p/0');
  assert.equal(h.state.calls.fetch, 64, '64 条以内应全部命中');
  await ctx.html('https://example.com/p/64'); // 第 65 条，挤掉 p/0
  assert.equal(h.state.calls.fetch, 65);
  await ctx.html('https://example.com/p/0');
  assert.equal(h.state.calls.fetch, 66, '最旧条目应被淘汰');
}

// 5. 静态被拦截 / 抛异常 → 降级到渲染；渲染仍被拦截 → 抛可读错误
{
  const h = harness({ fetchHtml: () => BLOCKED });
  assert.equal(await createCtx(h.bridge, site).html(u), LONG);
  assert.equal(h.state.calls.render, 1);
}
{
  const h = harness({ fetchHtml: () => BLOCKED, renderHtml: () => BLOCKED });
  await assert.rejects(() => createCtx(h.bridge, site).html(u), /安全校验拦截/);
}
{
  const h = harness({ fetchHtml: () => { throw new Error('ECONNRESET'); } });
  assert.equal(await createCtx(h.bridge, site).html(u), LONG);
  assert.equal(h.state.calls.render, 1);
}
{
  const h = harness();
  const ctx = createCtx(h.bridge, { ...site, needsRender: true, renderWait: '.content', timeoutMs: undefined });
  await ctx.html(u);
  assert.equal(h.state.calls.fetch, 0);
  assert.equal(h.state.calls.render, 1);
  assert.equal(h.state.renderOpts.waitFor, '.content');
}

// 6. json()：BOM / 空白、accept 头、非 2xx、非 JSON
{
  const h = harness({ request: () => ({ status: 200, body: '\uFEFF {"a":1} \n' }) });
  assert.deepEqual(await createCtx(h.bridge, site).json('https://example.com/api'), { a: 1 });
  assert.match(h.state.requestOpts.headers.accept, /application\/json/);
}
{
  const h = harness({ request: () => ({ status: 404, body: 'nope' }) });
  await assert.rejects(() => createCtx(h.bridge, site).json(u), /HTTP 404/);
}
{
  const h = harness({ request: () => ({ status: 200, body: '<html>not json</html>' }) });
  await assert.rejects(() => createCtx(h.bridge, site).json(u), /不是 JSON/);
}

// 7. verify 成功清缓存，失败不清
{
  const h = harness();
  const ctx = createCtx(h.bridge, site);
  await ctx.html(u);
  await ctx.html(u);
  assert.equal(await ctx.verify(u), true);
  await ctx.html(u);
  assert.equal(h.state.calls.fetch, 2);
}
{
  const h = harness({ verifySite: () => false });
  const ctx = createCtx(h.bridge, site);
  await ctx.html(u);
  assert.equal(await ctx.verify(u), false);
  await ctx.html(u);
  assert.equal(h.state.calls.fetch, 1);
}

// 8. abs() 相对地址与无效地址
{
  const ctx = createCtx(harness().bridge, site);
  assert.equal(ctx.abs('p/1.html'), 'https://example.com/dir/p/1.html');
  assert.equal(ctx.abs('/root.html'), 'https://example.com/root.html');
  assert.equal(ctx.abs('#top'), undefined);
  assert.equal(ctx.abs('javascript:void(0)'), undefined);
}

assert.equal(runtime.htmlTtlMs, 5 * 60_000, '测试结束后应恢复默认运行时参数');
console.log('ctx tests OK');
