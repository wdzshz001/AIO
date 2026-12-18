/**
 * 双端 HostBridge 契约检查（静态，不启动 Electron / Android）。
 *
 * 背景：桌面 preload / Android android-bridge.js / core HostBridge 接口三处
 * 各自维护一份能力表，历史上出现过 pageEval、setSiteCookie、proxyUrl 这类
 * 「只有一端有、接口里没声明、靠鸭子类型调用」的隐式差异。
 *
 * 检查内容：
 *  1. 两端暴露的每个方法都在 HostBridge 接口里声明（含可选方法）
 *  2. 桌面 preload 方法 ↔ 主进程 ipcMain.handle 通道一一对应
 *  3. Android 桥 call() 的方法 ↔ NativeAgg 能分发的方法
 *  4. 两端能力差异必须登记在 KNOWN_DIFFERENCES 里；新增差异会让测试失败，
 *     强制作者显式决定「另一端要不要跟上」
 */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const block = (text, start, end) => {
  const i = text.indexOf(start);
  assert.ok(i >= 0, `找不到代码块: ${start}`);
  const j = text.indexOf(end, i);
  assert.ok(j > i, `找不到代码块结尾: ${end}`);
  return text.slice(i, j);
};
/** 只取对象顶层键：限定缩进，避免把多行函数参数（siteId: string 等）误判成方法 */
const keys = (src, indent) => [...src.matchAll(new RegExp(`^ {${indent}}(\\w+):`, 'gm'))].map((m) => m[1]);

const types = read('packages/core/src/types.ts');
const bridgeBlock = block(types, 'export interface HostBridge {', '\n}\n');
const declared = [...bridgeBlock.matchAll(/^  (\w+)\??\(/gm)].map((m) => m[1]);

const desktopSrc = read('apps/desktop/src/preload.ts');
const desktop = keys(block(desktopSrc, "contextBridge.exposeInMainWorld('agg', {", '\n});'), 2);
const mainSrc = read('apps/desktop/src/main.ts');
const channels = [...mainSrc.matchAll(/'agg:([a-z-]+)'/g)].map((m) => m[1]);

const androidSrc = read('apps/android/android-bridge.js');
const android = keys(block(androidSrc, 'window.agg = {', '\n  };'), 4);
const androidCalls = [...androidSrc.matchAll(/call\('(\w+)'/g)].map((m) => m[1]);
const nativeSrc = read('apps/android/app/src/main/java/com/agg/reader/NativeAgg.java');
const nativeMethods = [
  ...[...nativeSrc.matchAll(/case "(\w+)":/g)].map((m) => m[1]),
  ...[...nativeSrc.matchAll(/"(\w+)"\.equals\(method\)/g)].map((m) => m[1]),
];
const nativeSet = new Set(nativeMethods);

/** preload 方法 → ipcMain 通道；platform 是常量不是通道 */
const CHANNEL_OF = {
  fetchHtml: 'fetch', request: 'request', renderHtml: 'render',
  harvestLinks: 'harvest', captureMedia: 'capture', verifySite: 'verify',
  submitForm: 'submit', openWindow: 'open', openExternal: 'external',
  clearSiteData: 'clear-site', appInfo: 'app-info', openDataDir: 'open-data',
  setLoginItem: 'login-item', setTray: 'tray', proxyInfo: 'proxy',
  setNetworkConfig: 'network', hotCheck: 'hot-check', hotApply: 'hot-apply',
};

/**
 * 已登记的、有意保留的双端差异。新增差异必须在这里写明理由，
 * 否则测试失败 —— 这正是「同步双端差异」的护栏。
 */
const KNOWN_DIFFERENCES = {
  androidOnly: [
    'setSiteCookie', // 站点要求证明可写 Cookie，写全局 CookieManager
    'pageEval',      // 隐藏 WebView 内同源脚本通道（STV 页面会话）
    'appUpdateCheck', 'appUpdateInstall', // APK 更新，桌面走 Web Bundle 热更新
    'setImmersive', 'setVideoFullscreen', // 原生全屏/系统栏
    'proxyUrl',      // 同步生成本地代理地址（桌面用 aggmedia:// 协议）
  ],
  desktopOnly: [
    'hotCheck', 'hotApply', // Windows Web Bundle 热更新，Android 为 undefined
  ],
  androidNoop: [
    'openDataDir', 'setLoginItem', 'setTray', 'setNetworkConfig',
  ],
};

const desktopReal = desktop.filter((k) => k !== 'platform');
/** Android 上以 `xxx: undefined` 显式占位的能力，不算真实提供 */
const androidUnavailable = [...androidSrc.matchAll(/^\s+(\w+): undefined,/gm)].map((m) => m[1]);
const androidReal = android.filter((k) => k !== 'platform' && !androidUnavailable.includes(k));

// 1. 接口声明覆盖两端
for (const k of [...desktopReal, ...androidReal]) {
  assert.ok(declared.includes(k), `HostBridge 接口缺少声明: ${k}`);
}

// 2. 桌面 preload ↔ 主进程通道
for (const k of desktopReal) {
  assert.ok(CHANNEL_OF[k], `preload 方法未登记通道映射: ${k}`);
  assert.ok(channels.includes(CHANNEL_OF[k]), `主进程缺少 ipcMain.handle('agg:${CHANNEL_OF[k]}')`);
}
for (const c of channels) {
  assert.ok(Object.values(CHANNEL_OF).includes(c), `主进程有孤立通道 agg:${c}，preload 未暴露`);
}

// 3. Android call() ↔ NativeAgg 分发
for (const m of androidCalls) {
  assert.ok(nativeSet.has(m), `NativeAgg 不能处理方法: ${m}`);
}

// 4. 差异必须已登记
const onlyDesktop = desktopReal.filter((k) => !androidReal.includes(k));
const onlyAndroid = androidReal.filter((k) => !desktopReal.includes(k));
assert.deepEqual(onlyDesktop.sort(), [...KNOWN_DIFFERENCES.desktopOnly].sort(), '出现未登记的桌面独有方法');
assert.deepEqual(onlyAndroid.sort(), [...KNOWN_DIFFERENCES.androidOnly].sort(), '出现未登记的 Android 独有方法');
assert.deepEqual(
  androidUnavailable.sort(),
  [...KNOWN_DIFFERENCES.desktopOnly].sort(),
  'Android 上以 undefined 占位的桌面能力未登记',
);

console.log(`bridge contract OK
  HostBridge 声明 ${declared.length} 个方法
  桌面 ${desktopReal.length} 个 / 通道 ${channels.length} 个 / Android ${androidReal.length} 个
  已登记差异: 桌面独有 ${onlyDesktop.length}, Android 独有 ${onlyAndroid.length}, Android no-op ${KNOWN_DIFFERENCES.androidNoop.length}`);
