# AI 交接卡：聚合阅读当前状态（0.5.24）

> 最后更新：2026-12-18 16:30 GMT+8。给下一个 AI 对话直接读取，目标是把分析时间压到最低。
>
> `HANDOVER.md` 是历史长文，开头部分信息已过期（例如"仓库尚未 git init"、0.5.21 包名）。
> **当前状态以本文件为准**；需要历史细节再查 `HANDOVER.md`、`.workbuddy/memory/2026-12-17.md`。

---

## 0. 先看这里：用户偏好与硬边界

- 用户已授权：技术问题可以**自行验证、自行启用最佳方案**，不要一步步核对；完成后**校验发版 git**，再简要说明改了什么。
- 但用户说"**不用修改** / **只分析**"时，严格只读，不改文件、不发版。
- 用户说"**只改 UI 层**"时，不要下沉改 adapters/正文提取链路。
- **69书吧搜索明确不要改**（上一轮已确认）。
- 小说缓存优化已做过一轮：**只覆盖正文/章节缓存和 UI 层预取，不做视频预取，不额外下载小说**。
- STV 的 `<i t>` 中文提取链路从 0.5.18 起**一行未动**，不要重做验证机制。
- 发版必须同步：根 `package.json`、`apps/desktop/package.json`、`apps/android/app/build.gradle`、
  `README.md`、`HANDOVER.md`、`docs/BUILD.md`、`.workbuddy/memory/<date>.md`，然后 commit + push。
- `.workbuddy/` 是项目数据，**不要删除**。

### 文档与工程约定（单一真源）

- **文档分工**：本文件是唯一「当前状态」来源；`HANDOVER.md` 已停止更新（历史归档）；`README.md` 只做使用说明与导航。
- **版本**：根 `package.json` 的 `version` 是唯一真源。`npm run version:check` 校验 14 个锚点；
  升版用 `npm run version:set 0.5.25`（`versionCode` 自动 +1，可显式指定），不要再逐文件手改。
- **Node**：`.nvmrc` = `22.23.4`；`engines` = `>=22.18.0 <23`。下限不是 Electron 的 22.12，
  而是测试脚本直接跑 `.ts` 依赖 22.18 起默认开启的原生类型剥离。
- **本地门禁**：`npm run check && npm test`（9 项：core / settings / subscription / bridge /
  ctx / text / cache / logger / version），秒级完成，不需要等 CI；CI 在 GitHub Actions 云端异步执行，
  push 即返回。CI 用 `node-version-file: .nvmrc`，与本地同一 Node 版本。
  **任何测试都不允许静默跳过**：夹具缺失直接失败，不再有 `exit 0` 的假通过。
- **回归测试**：`scripts/test-*.mjs` 全部用 mock / 夹具，不联网、不启动 Electron；
  订阅夹具 `scripts/fixtures/subscription.json` 随仓库提交（21 源），本地与 CI 跑同一份数据，
  不再依赖被 `.gitignore` 忽略的 `_ref/`。改清洗正则、缓存 key 版本、编排缓存上限、
  http→https 升级规则时对应测试会失败；补断言后建议做一次变异验证
  （临时改一处实现确认测试变红，再还原）。
- **体验修复清单**：`docs/UX-FIXLIST.md` 是三项体验修复的任务单 + 实施记录（含验收清单与范围边界）。
  已完成：错误页重试改调 `refreshChapter`、Escape 只在 App 全局处理（输入框早退判断上移）、
  搜索卡片源数角标与「停止搜索」、STV 重试/冷却状态经 `__aggLog` → `logger.ts` 订阅透到阅读器。
  注意 STV 状态映射是纯函数 `stvStatusHint`（在 `logger.ts`，由 `scripts/test-logger.mjs` 覆盖），
  改动时不要碰适配器的重试/超时/冷却参数。
- **双端桥**：`packages/core/src/types.ts` 的 `HostBridge` 是能力契约；
  `scripts/test-bridge.mjs` 静态校验 preload / android-bridge / NativeAgg / ipcMain 四处一致，
  新增能力若只改一端会测试失败，需同步 `KNOWN_DIFFERENCES`。

---

## 1. 版本与 Git 状态

| 项 | 当前值 |
|---|---|
| 根版本 | `0.5.24`（`package.json`） |
| Desktop 版本 | `0.5.24`（`apps/desktop/package.json`） |
| Android | `versionCode 78` / `versionName 0.5.24`（`apps/android/app/build.gradle`） |
| Git 分支 | `main`，与 `origin/main` 同步 |
| 最新提交 | `60f0a53 fix(sites): STV VIP章code12中文提示与冷却，触发自动换源，升级0.5.24` |
| 近期提交 | `30ef1d7` key 复用；`feb314a` dns1 预热；`b375c22` 预取超时递进；`b15506e` 链条收敛 + 69目录 |
| 工作区未跟踪 | `.workbuddy/memory/2026-12-11.md`、`2026-12-12.md`、`2026-12-13.md`、`tools/stv-proxy/` |
| 实验工具 | `tools/stv-proxy/server.mjs`、`verify.mjs`（真实 Chrome + CDP 代理试验，**未进入生产构建**） |

交付物（见 `docs/BUILD.md`）：

- Windows：`release/聚合阅读-0.5.24-portable.exe`
- Android：`release/agg-reader-0.5.24-android.apk`

---

## 2. 项目结构速查

```text
packages/core/     平台无关内核（Site/SiteCtx/types、DOM、匹配、集号）
packages/adapters/ 站点适配器；STV 在 src/sites/sangtacviet.ts
packages/ui/       React UI；阅读器在 src/pages/Reader.tsx；缓存 src/contentCache.ts
apps/desktop/      Electron 壳 + agg:// 协议 + 主进程网络/媒体代理
apps/android/      原生 WebView 壳：MainActivity / NativeAgg / MediaProxy
scripts/           build / dev / smoke / test-* / probe / build-android
docs/BUILD.md      双端构建手册（推荐直接照抄）
```

关键接口：

- `packages/core/src/types.ts:300` — `Site.chapter(..., opts?: { light?: boolean; lightTimeoutMs?: number })`
- `packages/ui/src/pages/Reader.tsx:68` — `inFlightChapters`，同一章并发复用 Promise
- `packages/ui/src/pages/Reader.tsx:74` — `PREFETCH_TIMEOUTS = [12_000, 20_000, 30_000]`
- `packages/ui/src/contentCache.ts:6` — TTL 12h；`:8` — `MAX_ENTRIES = 400`；`:57` — key `v5|siteId|url`
- `packages/adapters/src/sites/sangtacviet.ts` — STV 全链路（见下一节行号）

---

## 3. SangTacViet（STV）当前实现：最重要

### 3.1 目标与不可变前提

- 目标：从 STV 安卓/官方 App 通道读取**原始中文**，来源是 `readchapter` 返回 `data` 里的 `<i t="...">` 的 `t` 属性。
- 站点按 `x-requested-with` 区分官方 App 与 Web 通道：国内直连时 Web 通道被拦，App 通道可用。
- 所以全链路统一走 `appGet` / `ctx.request` + `STV_APP_HEADERS`：
  `x-requested-with: com.sangtacviet.mobilereader`、`x-stv-transport: app`，并带 WebView UA 和基础 Cookie。
- 安卓 WebView 会强制改写页面内 fetch 的头，所以**不能用页面内 fetch 冒充 App**，必须走 OkHttp/`ctx.request`。

### 3.2 读取链路

1. `GET /io/grantcontext/context`（按 `域|host|bookId` 复用 key）
2. 本地 eval 混淆脚本取 `window.app.reader.chapterkey`
3. `GET /index.php?sajax=readchapter&...&key=`
4. 从 `data` 提取 `<i t>` 中文，`extractChinese()` 生成正文

读章事务用 `serializeRead()` 串行化：并发 grant 会覆盖服务端全局 `readcontextid`，导致 `code:10002`。

### 3.3 0.5.18–0.5.24 已固化结论（别重复踩）

| 版本 | 结论 / 改动 | 关键位置 |
|---|---|---|
| 0.5.18 | `.pro/.com/.xyz` 证书链缺 `Sectigo Public Server Authentication Root R46`；新增 `res/raw/sectigo_r46.pem` + `network_security_config.xml`，只追加该锚，**不是 trustAll** | Android `res/xml` |
| 0.5.19 | 站点混淆脚本把 `chapterkey` 改成 `__defineGetter__` getter，读取时检查 `document.hidden`；eval 期间临时伪装前台后恢复 | `evalChapterKey()` / `pageScript()` |
| 0.5.20 | `.pro/.com/.xyz` 同 IP 出口；网络错误整组跳过。页面通道超时提升为会话级熔断；预取改轻量单域名通道 | `fetchRead()` / `fetchReadViaPage()` |
| 0.5.21 | 慢网 grant 可达 18s，硬编码 12s 必然失败；预取超时改 12/20/30s 递进；按域名失败冷却（同出口 20s、dns1 code7 15s、证书 30s、页面通道 60s） | `Reader.tsx:74`、`sangtacviet.ts` 冷却表 |
| 0.5.22 | dns1 走 Cloudflare，code7 是**会话/key 校验失败**，不是证书；切 dns1 前先用 `appGet` 取章节页预热 Cookie；页面通道改按域名独立冷却 | `sangtacviet.ts` dns1 预热 |
| 0.5.23 | grant key 实际按「书 + 会话」派生，不按章；新增 `readKeyCache`，key = `域|host|bookId`，TTL 60s；命中跳过 grant 直接 read。会话类错误清缓存重试；连续 2 次失效熔断复用 5 分钟 | `sangtacviet.ts:750`、`:768`、`:811`、`:878` |
| 0.5.24 | `code:12/13` 中文提示（含"登录/订阅"以命中 Reader `paidOrApp` 自动换源）；非 0 码先抛可读错误，不再误报"没有提取到中文正文"；VIP 章冷却 10 分钟 | `sangtacviet.ts:533`、`:564`、`:960` |

### 3.4 VIP / 登录章的准确表述

- 目录里这类章标记为 `vip`；站点 `handlingReadException` 对 `code:12` 的处理是弹登录框。
- **浏览器直接进能看**，是因为浏览器里已有 STV 登录 Cookie；匿名 App 通道没有该登录态。
- 官网注册入口只有用户名 + 两次密码（`Đăng ký`），当前没看到邮箱/手机号/支付/VND/套餐字段；所以"注册账号"与"付费会员"要分开说，以登录后页面实际提示为准。
- 当前 0.5.24 **没有 STV 登录态接入**。要读这类章，需要新增登录 UI 或 Cookie 导入；否则只能自动换源。
- 不要把 `code:12/13` 再说成"没有正文"或"证书问题"。

---

## 4. 缓存与预取现状

- `contentCache.ts`：内存 + IndexedDB，TTL 12h，最多 400 条；小说正文/漫画章节共用，**不是 STV 专用**。
- `Reader.tsx`：
  - `inFlightChapters` 复用在途 Promise；
  - 首屏预取命中后续预取；切章不清内容，避免白屏；
  - `tryPrefetchOnce(..., lightTimeoutMs)`，后台 4s / 12s 退避分别用 20s / 30s 超时；
  - 前台默认完整链，不受 `light` 影响。
- STV key 复用是**请求编排层**优化：缓存 grant 产物而不是缓存正文，跳过昂贵 grant（~300KB / 慢网 18s），后续 read 约 60KB / 1–2s。
- 明确没做：视频预取、批量离线下载、VIP 章登录态缓存。

---

## 5. 已验证过的事实（不要重新"研究"）

1. `code:7/5/10002/4002/12/13` 是业务码；TLS 失败会在握手阶段抛证书异常，不会返回业务 JSON。
2. grant 响应长度随 `readcontextid` 变化不是风控变体；同一 rcid 复用同一脚本。
3. 解 key 脚本只读 `window.app` / `window.Capacitor`，不读 `document.cookie` / `location` / Android 桥。
4. 浏览器能读 VIP 章是登录 Cookie 的作用；匿名 App 通道无登录态时换域名/通道都无效。
5. 69书吧搜索入口不改，上一轮已明确；目录分页已兼容旧 XOR+rotate 与新 LCG `seed/mul/inc/sub`。
6. 预取只针对小说章节正文；用户担心过流量，当前方案没有视频/图片批量预取。

---

## 6. 已知限制 / 开放问题

- STV 冷启动首章、大跳章、断网/风控/清缓存后，仍不能保证绝对秒开；只能提高概率。
- STV VIP/登录章当前只能换源，不能在聚合浏览器内登录读取。
- Android CookieManager 仍是全局，不是桌面端的按站分区隔离。
- 安卓是 debug 签名（`apps/android/debug.keystore`），可覆盖安装，不适合正式分发。
- Bangumi 接口与 HLS 播放未在真机完整验证（模拟器网络超时）。
- MYCOMIC 本机 Cloudflare 403，应用内只能提示"验证 / 重试"。
- `tools/stv-proxy/` 是未提交的实验代理，不在构建链路里；不要误认为已上线。

---

## 7. 常用命令（直接复制）

```bash
cd "C:/za/聚合浏览器"

npm run check
npm test
npm run build
npm run dist:win

# Android（本机工具链）
export JAVA_HOME="C:/za/android-tools/jdk-21.0.13.1+2"
export ANDROID_HOME="C:/za/android-tools/android-sdk"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/build-tools/35.0.0:C:/za/android-tools/gradle-8.10.2/bin:$PATH"
node scripts/build-android.mjs
gradle.bat -p apps/android :app:assembleDebug --no-daemon --console=plain
```

环境坑：本机若有 `ELECTRON_RUN_AS_NODE=1`，启动 Electron/EXE 前必须清掉；`.cmd` 必须 CRLF + 纯 ASCII；不要用 PowerShell 5.1 的 `Get-Content/Set-Content` 改 UTF-8 源码。

---

## 8. 下一次接手时的决策树

1. **用户说"分析/不用改"** → 只读代码和日志，输出结论，不写文件。
2. **STV 某章读不出** → 先看日志分类：
   - `code:12/13` → VIP/登录章，换源或做登录态接入，不要再调域名/证书；
   - `code:7/5/10002` → 会话/key 失效，清 key 缓存走 fresh grant，检查 dns1 预热；
   - `keyLen:0` / `AGGERR|key 0` → 检查 `document.hidden` 伪装是否生效；
   - `CertPathValidatorException` → R46 信任锚；
   - 网络超时 → 同出口域名整组冷却，别逐域白等。
3. **下一章慢** → 先查 `readKeyCache` 是否命中、`inFlightChapters` 是否复用、预取是否落在 12/20/30s 递进上；不要动正文提取。
4. **要发版** → 按第 0 节同步全部版本号，`npm run check && npm test`，commit + push，确认 `main...origin/main` 无差异，再向用户说明改动点。
5. **要改 69书吧搜索** → 先确认用户已解除"不改"约束；否则拒绝修改。
