/**
 * 版本号单一真源：根 package.json 的 version。
 *
 *   node scripts/version.mjs get            打印当前版本
 *   node scripts/version.mjs check          校验所有锚点一致（CI / 发版前用）
 *   node scripts/version.mjs set 0.5.25      一次性同步所有锚点，versionCode 自动 +1
 *   node scripts/version.mjs set 0.5.25 90  指定 versionCode
 *
 * 只替换「锚点」而不是全文替换版本号：文档里的历史记录（0.5.18~0.5.24 的
 * 修复结论、提交说明）属于历史，不能被升级改写。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const write = (f, text) => fs.writeFileSync(path.join(ROOT, f), text);

function rootVersion() {
  return JSON.parse(read('package.json')).version;
}

/** 每个锚点：从文件里读出一个版本号，并知道怎么把它换成新版本 */
const ANCHORS = [
  {
    label: 'apps/desktop/package.json version',
    file: 'apps/desktop/package.json',
    get: (t) => /"version":\s*"([^"]+)"/.exec(t)?.[1],
    set: (v) => (t) => t.replace(/"version":\s*"[^"]+"/, `"version": "${v}"`),
  },
  {
    label: 'package-lock.json version',
    file: 'package-lock.json',
    get: (t) => /"version":\s*"([^"]+)"/.exec(t)?.[1],
    // 只改 lock 头部（根 + workspaces）中值等于旧版本的行；
    // lock 里每个依赖都有 version 字段，全局替换会毁掉整个 lock 文件
    set: (v, cur) => (t) => {
      const esc = cur.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`"version":\\s*"${esc}"`);
      return t.split('\n').map((line, i) =>
        i < 40 && re.test(line) ? line.replace(/"version":\s*"[^"]+"/, `"version": "${v}"`) : line,
      ).join('\n');
    },
  },
  {
    label: 'Android versionName',
    file: 'apps/android/app/build.gradle',
    get: (t) => /versionName\s*'([^']+)'/.exec(t)?.[1],
    set: (v) => (t) => t.replace(/versionName\s*'[^']+'/, `versionName '${v}'`),
  },
  {
    label: 'README Windows 产物',
    file: 'README.md',
    get: (t) => /聚合阅读-([\d.]+)-portable\.exe/.exec(t)?.[1],
    set: (v) => (t) => t.replace(/聚合阅读-[\d.]+-portable\.exe/g, `聚合阅读-${v}-portable.exe`),
  },
  {
    label: 'README Android 产物',
    file: 'README.md',
    get: (t) => /agg-reader-([\d.]+)-android\.apk/.exec(t)?.[1],
    set: (v) => (t) => t.replace(/agg-reader-[\d.]+-android\.apk/g, `agg-reader-${v}-android.apk`),
  },
  {
    label: 'docs/BUILD.md Windows 产物',
    file: 'docs/BUILD.md',
    get: (t) => /聚合阅读-([\d.]+)-portable\.exe/.exec(t)?.[1],
    set: (v) => (t) => t.replace(/聚合阅读-[\d.]+-portable\.exe/g, `聚合阅读-${v}-portable.exe`),
  },
  {
    label: 'docs/BUILD.md Android 产物',
    file: 'docs/BUILD.md',
    get: (t) => /agg-reader-([\d.]+)-android\.apk/.exec(t)?.[1],
    set: (v) => (t) => t.replace(/agg-reader-[\d.]+-android\.apk/g, `agg-reader-${v}-android.apk`),
  },
  {
    label: 'HANDOVER 头部状态版本',
    file: 'HANDOVER.md',
    get: (t) => /当前状态（([\d.]+)，/.exec(t)?.[1],
    set: (v) => (t) => t.replace(/当前状态（[\d.]+，/, `当前状态（${v}，`),
  },
  {
    label: 'AI_HANDOVER 标题版本',
    file: 'AI_HANDOVER.md',
    get: (t) => /当前状态（([\d.]+)）/.exec(t)?.[1],
    set: (v) => (t) => t.replace(/当前状态（[\d.]+）/, `当前状态（${v}）`),
  },
  {
    label: 'AI_HANDOVER 根版本',
    file: 'AI_HANDOVER.md',
    get: (t) => /\| 根版本 \| `([\d.]+)`/.exec(t)?.[1],
    set: (v) => (t) => t.replace(/\| 根版本 \| `[\d.]+`/, `| 根版本 | \`${v}\``),
  },
  {
    label: 'AI_HANDOVER Desktop 版本',
    file: 'AI_HANDOVER.md',
    get: (t) => /\| Desktop 版本 \| `([\d.]+)`/.exec(t)?.[1],
    set: (v) => (t) => t.replace(/\| Desktop 版本 \| `[\d.]+`/, `| Desktop 版本 | \`${v}\``),
  },
  {
    label: 'AI_HANDOVER versionName',
    file: 'AI_HANDOVER.md',
    get: (t) => /versionName ([\d.]+)/.exec(t)?.[1],
    set: (v) => (t) => t.replace(/versionName [\d.]+/, `versionName ${v}`),
  },
  {
    label: 'AI_HANDOVER 交付物 Windows',
    file: 'AI_HANDOVER.md',
    get: (t) => /聚合阅读-([\d.]+)-portable\.exe/.exec(t)?.[1],
    set: (v) => (t) => t.replace(/聚合阅读-[\d.]+-portable\.exe/g, `聚合阅读-${v}-portable.exe`),
  },
  {
    label: 'AI_HANDOVER 交付物 Android',
    file: 'AI_HANDOVER.md',
    get: (t) => /agg-reader-([\d.]+)-android\.apk/.exec(t)?.[1],
    set: (v) => (t) => t.replace(/agg-reader-[\d.]+-android\.apk/g, `agg-reader-${v}-android.apk`),
  },
];

function versionCode() {
  return Number(/versionCode\s+(\d+)/.exec(read('apps/android/app/build.gradle'))?.[1] ?? 0);
}

function setVersionCode(code) {
  const file = 'apps/android/app/build.gradle';
  write(file, read(file).replace(/versionCode\s+\d+/, `versionCode ${code}`));
  const handover = 'AI_HANDOVER.md';
  write(handover, read(handover).replace(/`versionCode \d+`/, `\`versionCode ${code}\``));
}

const cmd = process.argv[2] ?? 'get';
const current = rootVersion();

if (cmd === 'get') {
  console.log(`${current} (versionCode ${versionCode()})`);
} else if (cmd === 'check') {
  const bad = [];
  for (const a of ANCHORS) {
    const got = a.get(read(a.file));
    if (got !== current) bad.push(`${a.label}: ${got ?? '未找到'} != ${current}`);
  }
  if (bad.length) {
    console.error(`版本锚点不一致（真源 package.json = ${current}）：\n  ${bad.join('\n  ')}`);
    process.exit(1);
  }
  console.log(`version OK: ${current} (${ANCHORS.length} 个锚点，versionCode ${versionCode()})`);
} else if (cmd === 'set') {
  const next = process.argv[3];
  if (!/^\d+\.\d+\.\d+$/.test(next ?? '')) {
    console.error('用法: node scripts/version.mjs set <x.y.z> [versionCode]');
    process.exit(1);
  }
  // 根 package.json 是真源，先改它
  write('package.json', read('package.json').replace(/"version":\s*"[^"]+"/, `"version": "${next}"`));
  // 同一文件可能有多个锚点，逐个应用（每次重新读，避免互相覆盖）
  for (const a of ANCHORS) write(a.file, a.set(next, current)(read(a.file)));
  const code = process.argv[4] ? Number(process.argv[4]) : versionCode() + 1;
  setVersionCode(code);
  console.log(`version set: ${current} -> ${next}, versionCode ${code}`);
} else {
  console.error('用法: node scripts/version.mjs get|check|set <x.y.z> [versionCode]');
  process.exit(1);
}
