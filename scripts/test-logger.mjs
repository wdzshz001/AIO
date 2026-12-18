import assert from 'node:assert/strict';

// Node 环境没有 localStorage，给诊断日志模块打一个最小桩
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => store.get(k) ?? null,
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

const { logEvent, stvStatusHint, subscribeDiag } = await import('../packages/ui/src/logger.ts');

// STV 状态白名单：只映射用户关心的前台重试/冷却
assert.match(stvStatusHint('retry on next domain'), /换域名重试/);
assert.match(stvStatusHint('skip domain in cooldown'), /冷却/);
assert.match(stvStatusHint('same exit marked down'), /不可用/);
assert.match(stvStatusHint('domain code7 cooldown'), /冷却/);

// 后台预取与普通日志不映射到界面状态
assert.equal(stvStatusHint('prefetch skipped in cooldown'), undefined);
assert.equal(stvStatusHint('grant start'), undefined);
assert.equal(stvStatusHint('read raw'), undefined);

// 订阅能收到完整日志条目
const seen = [];
const off = subscribeDiag((e) => seen.push(e));
logEvent('sangtacviet', 'retry on next domain', { domain: 'example' });
assert.equal(seen.length, 1);
assert.equal(seen[0].tag, 'sangtacviet');
assert.equal(seen[0].message, 'retry on next domain');
assert.deepEqual(seen[0].data, { domain: 'example' });

// 取消订阅后不再收到
off();
logEvent('sangtacviet', 'skip domain in cooldown');
assert.equal(seen.length, 1);

// 单个订阅者抛错不影响其它订阅者，也不影响日志写入
const ok = [];
const offA = subscribeDiag(() => {
  throw new Error('bad listener');
});
const offB = subscribeDiag((e) => ok.push(e.message));
logEvent('sangtacviet', 'same exit marked down');
assert.deepEqual(ok, ['same exit marked down']);
offA();
offB();

// 日志仍写入 localStorage，设置页导出功能不受影响
assert.match(store.get('agg.diag.logs.v1') ?? '', /retry on next domain/);

console.log('logger tests OK');
