# 聚合阅读 · 体验修复清单（3 项）

> **实施状态：三项已全部落地（2026-12-18）。** `npm run check` / `npm test`（9 项）/ `npm run build` 全绿，
> esbuild WARNING = 0。变异验证 4 项（首选源优先级、STV 白名单、取消订阅、订阅者隔离）全部被测试挡住。
> 详见文末「实施记录」。以下保留原始任务描述，供对照验收。

> **交付对象**：开发（单人可执行）
> **来源**：对当前工作区的只读代码分析，行号对应 0.5.24 状态、2026-12-18 工作区快照
> **范围**：只改 `packages/ui/` 下的展示与交互。**不动** `packages/adapters/` 的编排/重试/超时参数、**不动** Android Java、**不动** 版本号与 CI。
> **本批目标**：把已有功能的操作闭环补完整，不新增功能、不改运行时取数行为。

---

## 0. 动手前必读：环境与门禁

| 项 | 值 |
|---|---|
| Node | `.nvmrc` = `22.23.4`；`engines: >=22.18.0 <23`（测试脚本直接 `import` `.ts`，依赖 Node 原生类型剥离） |
| 类型检查 | `npm run check`（`tsc -p tsconfig.json`，strict） |
| 测试 | `npm test`，8 项、约 2 秒、纯 mock 不联网不启 Electron |
| 构建 | `npm run build`（esbuild；**应保持 WARNING = 0**） |
| 门禁 | `npm run check && npm test && npm run build` |
| CI | GitHub Actions 云端异步，`push` 即返回，本地不需要等；`node-version-file: .nvmrc` |

**约定**：先补断言再改实现（参考 `scripts/test-bridge.mjs` / `test-ctx.mjs` 的写法）；改完做一次变异验证确认断言不是恒真。新增测试须接进 `npm test`，**任何测试不允许静默跳过**。

**双端共用提示**：`packages/ui/` 是桌面与 Android 共用的同一份渲染器，下列改动会自动影响两端。Android 返回键由 `apps/android/app/src/main/java/com/agg/reader/MainActivity.java:272` 派发
`window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`，因此 1.2 必须在真机上验证。

---

## 1. 修复「重试」无效 + Escape 一次退两层

**优先级：最高。** 两条都直接决定"退一层 / 重试一次"是否符合直觉，改动量小。

### 1.1 阅读器错误页的「重试」点了没反应（确凿缺陷）

- **现象**：章节加载失败出现 `.error-box`，点「重试」后既不出现 spinner、也不再发请求。
- **根因**：
  - `packages/ui/src/pages/Reader.tsx:846` 是 `onClick={() => onNavigate(index)}`；
  - 真正触发加载的 effect 在 `:422`，依赖 `[ctx, chapter?.url, index, reloadNonce]`。`index` 不变 → effect 不重跑 → 什么都不发生。
  - 能真正刷新的函数是 `refreshChapter`（`:615-622`）：`removeContentCache(contentCacheKey(site.id, chapter.url))` → `ctx.clearCache?.()` → `setError('')` → `setReloadNonce(n => n + 1)`；目前只挂在工具栏图标（`:684`）。
- **修复**：
  1. 错误页按钮改为 `onClick={refreshChapter}`。
  2. 工具栏刷新图标补 `title`／可见文案，说明"清缓存并重新取当前章"（目前无提示，用户不知道它和错误页「重试」的区别）。
  3. 可选：错误页按钮文案改为「重新加载（清缓存）」，避免与"仅重试请求"混淆。
- **验收**：
  - 让源返回失败（或断网）→ 出现错误页 → 点「重试」→ 出现 spinner 且发起新请求（诊断日志可见新的取数记录）→ 恢复后能正常加载。
  - 工具栏刷新图标与错误页按钮行为一致（同一函数）。
- **风险**：`refreshChapter` 在 `chapter` 为 `null` 时直接 `return`；错误页场景 `chapter` 必然存在，无需额外处理。清缓存符合"重试"直觉，不改变正常加载路径。

### 1.2 Escape / 安卓返回键可能一次退两层（按代码推断，需实测确认）

- **现象**：按一次 Escape（或安卓返回键）从阅读页直接退回搜索页，而不是退回上一层。
- **根因**：
  - `packages/ui/src/App.tsx:322-329` 全局监听 `Escape` → `back()`；`back` 定义在 `:286`，为 `setStack(s => s.slice(0, -1))`。
  - `packages/ui/src/pages/Reader.tsx:526-534` **也**监听 `Escape` → `onBack()`；而 `App.tsx:556` 传的正是 `onBack={back}`，即同一个函数。
  - 两个监听都挂在 `window`、都没有 `stopPropagation`，一次按键执行两次 `slice`。
- **修复（推荐方案 A）**：删掉 `Reader.tsx` 里的 `Escape` 分支，全局统一由 `App.tsx` 处理。
  - **必须同时**：把 `Reader.tsx:528` 的 `if (e.target instanceof HTMLInputElement) return;` 判断上移到 `App.tsx` 的全局 handler（现在全局 handler 没有这层保护，删掉 Reader 分支后输入框里按 Escape 会误退一层）。
  - 保留 `Reader.tsx` 的 `ArrowLeft` / `ArrowRight` 翻章分支与其输入框早退判断。
  - 方案 B（不推荐）：`stopPropagation` 对同一 target 上的其它 listener 无效，需 `stopImmediatePropagation` 或重构监听层级，收益低。
- **验收**：
  - 桌面：阅读页按一次 Escape 只退一层；设置页输入框里按 Escape 不退出页面。
  - Android：返回键（`MainActivity.java:272` 的 `d > 1` 分支）只退一层；`d <= 1` 仍走 `exit`。
- **风险**：`App.tsx` 的监听依赖 `[route.name, back]`，删除 Reader 分支后不需要改依赖；注意别把 `Reader.tsx` 的翻章键盘监听一并删掉。

---

## 2. 搜索卡片显示源数、显式化首选源优先、支持停止搜索

### 2.1 合并结果算出了 `sourceCount` 却从没渲染（确凿缺陷）

- **根因**：`MergedBook.sourceCount` 定义在 `SearchPage.tsx:35`；`merge()` `:165-197` 中 `:181` 初始化 1、`:184` 累加；但 `renderGrid` `:199-208` 从未用到该字段。
- **修复**：在 `.book-card` 内加角标，`item.sourceCount > 1` 时显示 `×N` 或 `N 源`；可选同时显示 `item.siteId` 对应的源名，让用户知道点进去落在哪。
  - 样式参考 `.group-count`(`:286`/`:2512`) 与 `.book-cover`(`:659`/`:2895`)。**注意** `styles.css` 中 `.book-card` 有两段定义（`:651` 基础、`:2891` 主题覆盖），新样式放在两处之后或文件末尾，避免被主题覆盖吃掉。
- **验收**：搜索一本多源书 → 卡片出现源数角标，且与失败源数量、逐源筛选结果一致；单源书不显示角标。

### 2.2 「落地优先首选源」——当前已隐式生效，本项改为**防回归**（更正上一轮推断）

- **事实核查**：`useSites()` 的 `sites` 来自 `packages/ui/src/sites.tsx:90` 的 `filterSites(allSites, settings)`；`store.ts:239-255` 的 `filterSites` 在同 `kind` 内按
  `preferredSource[kind] === site.id` 置顶、再按 `sourceRank` 排序。`SearchPage` 的 `searchable`(`:76`) / `visibleSites`(`:91`) 都基于它，
  因此 `merge` 的遍历顺序**已经**是首选源优先，`siteId` 通常取自首选源。`settings.preferredSource` 是
  `Partial<Record<SiteKind, string>>`（按 `site.kind` 索引，不是单一字符串）。
- **所以这不是待修缺陷，请勿改动排序**。本项实际要做的是把它显式化并加保护：
  1. 在 `scripts/test-settings.mjs` 补一条断言：`filterSites` 输出中，同 `kind` 内 `preferredSource[kind]` 指定的源排在最前，且 `sourceRank` 次之。
  2. `merge` 的 `else` 分支（`existing.sourceCount += 1` 处）补一行注释，说明"首次插入的 `siteId` 依赖 `visibleSites` 顺序，顺序由 `filterSites` 保证"，避免后人改成无序遍历。
  3. 首选源搜索失败时 `merge` 会跳过它（`if (st.status !== 'done') continue`），落到下一个成功源，属**合理降级**，不要"修"它。
- **验收**：新增断言通过；改坏 `filterSites` 的排序能使测试失败（变异验证）。

### 2.3 支持「停止搜索」（旧请求仍在跑）

- **现象**：换关键词后旧搜索请求仍跑完，占着并发额度且可能触发 WAF；界面没有停止入口。
- **根因**：`runRef`(`:68`、`:109` `const id = ++runRef.current`) 只做过期结果丢弃（`:121`、`:126`、`:134`），没有取消在途请求；`site.search(ctx, keyword)` 也没有 signal 参数。
- **修复（低风险版，本批采用）**：
  1. 加「停止」按钮：执行 `runRef.current++`，把所有在途回调判为过期；把 `states` 中 `loading` 的置为 `idle`（或 `done` 空结果），`subjectState` 复位为 `idle`；`loadingCount` 归零。
  2. **不引入 AbortController**：真取消需要在 `SiteCtx` / `DocOpts` 里透传 `AbortSignal`，改动面大、涉及全部适配器，留到后续排期。
- **验收**：输入长关键词触发搜索 → 点停止 → 不再有状态更新或结果合并；再输入新关键词能正常重搜；`Promise.all` 自然收敛后无异常。
- **风险**：`runRef` 递增后旧 `run` 的 `await Promise.all` 仍会结束，但所有 `setOne` 都被 `id === runRef.current` 挡掉，不会污染状态；注意 `searchBangumi` 的 `.then/.catch` 已有同样的 `id` 判断。

> 顺带记录（**不在本批范围**）：失败源 chip `:475-489` 的「重试」实际是 `ctx.verify(...)` 弹验证窗口、成功才 `run(query)`，文案与预期不符；建议后续改为「验证后重搜」或点击前加提示。

---

## 3. 把 STV 的重试 / 冷却状态透到阅读器提示

**优先级：三项里最低，但能显著消除"不知道在等什么"。**

- **现象**：STV（SangTacViet）首章慢时，阅读器只有 spinner 加「正在加载…」(`Reader.tsx:838-840`)，无进度、无重试次数；用户只能去设置里导诊断日志。
- **内核其实已有完整状态**：`packages/adapters/src/sites/sangtacviet.ts` 里有域名冷却（`:362`、`:579`、`:600`）、12/20/30s 递进冷却（`:623-665`）、`retry on next domain`(`:665`)、`same exit marked down`(`:626`)、`domain code7 cooldown`(`:631`)、VIP 章冷却（`:530`、`:560`）、key 复用（`:739-751`）。
- **现成通道，无需改接口**：`sangtacviet.ts:74-79` 的 `audit()` 走 `globalThis.__aggLog`；`packages/ui/src/logger.ts:63` 安装 `__aggLog` 并写入 localStorage 诊断日志。
  `SiteCtx`（`packages/core/src/types.ts:204-228`）**不需要**新增 `onProgress` 之类成员，适配器运行时逻辑**不需要**改。
- **修复建议（可自行调整实现，约束不变）**：
  1. `logger.ts` 增加轻量订阅，例如 `export function subscribeDiag(cb: (e: LogEntry) => void): () => void`，在日志写入点调用订阅者，返回取消订阅函数。
  2. `Reader.tsx` 用 `useEffect` 订阅，只处理 `tag === 'sangtacviet'` 且 `message` 在白名单内的几条，映射为一句中文，在 spinner 下方渲染一行状态文字：
     - `retry on next domain` → 「正在换域名重试（第 N 次）」
     - `skip domain in cooldown` / `same exit marked down` / `domain code7 cooldown` → 「域名冷却中，稍后自动重试」
     - `prefetch skipped in cooldown` → **不显示**（后台预取，不是当前章状态）
  3. 示例样式 `className="reader-status"`，仅一行浅色小字，不影响现有布局。
- **硬约束**：
  - **不得改动任何重试次数、超时、冷却时长、key 复用阈值**——这些是真机日志反复调出来的（见 `sangtacviet.ts` 顶部注释与 `:72` 的 "grantcontext 可能需要 18s" 说明）。
  - 必须 `useEffect` cleanup 取消订阅；`__aggLog` 是全局单例，Reader 重挂载不得重复订阅。
  - 诊断日志内容、设置页导出功能保持不变。
- **验收**：模拟失败/换域 → spinner 下方出现可读状态且随重试推进变化；普通源（非 STV）不显示任何状态；导出诊断日志与改动前一致；快速进出阅读页多次无重复订阅/内存泄漏。

---

## 4. 改动文件与建议顺序

| 顺序 | 任务 | 预计涉及文件 |
|---|---|---|
| 1 | 1.1 + 1.2 | `packages/ui/src/pages/Reader.tsx`、`packages/ui/src/App.tsx` |
| 2 | 2.1 + 2.2 + 2.3 | `packages/ui/src/pages/SearchPage.tsx`、`packages/ui/src/styles.css`、`scripts/test-settings.mjs` |
| 3 | 3 | `packages/ui/src/logger.ts`、`packages/ui/src/pages/Reader.tsx`、`packages/ui/src/styles.css` |

每一步独立跑一次门禁，便于定位回归来源。**不涉及**：`packages/adapters/`、`apps/android/`、`apps/desktop/src/`、版本号（`scripts/version.mjs`）、CI workflow。

---

## 5. 验收清单（逐条勾选）

- [ ] `npm run check && npm test && npm run build` 全绿，esbuild WARNING = 0
- [ ] 错误页「重试」能真正重新加载并清缓存
- [ ] 桌面 Escape、Android 返回键一次只退一层；输入框内按 Escape 不误退
- [ ] 搜索卡片显示源数角标，多源/单源表现正确
- [ ] `filterSites` 首选源排序有回归断言，变异验证能挡住改坏排序
- [ ] 「停止」后无残留状态更新，可再次正常搜索
- [ ] STV 慢章显示重试/冷却状态；非 STV 源不受影响；诊断日志导出不变
- [ ] Android 真机验证 1.2 与 3 的展示（file:// 环境）

---

## 6. 明确不在本批范围（避免范围蔓延）

- 安全三条（CSP、主窗口 `sandbox`、Android 外链交给系统浏览器 + release 关调试）：CSP/sandbox 容易影响 `hls.js` blob worker 与 Android `file://`，需真机验证窗口再做。
- STV 编排纯函数化 + 适配器固定 HTML 夹具契约测试；搜索缓存持久化；AbortController 真取消。
- 播放器倍速/清晰度浮层、设置页搜索框、Toast 队列、窄窗口响应式、选源偏好引擎等路线项。
- 版本号变更、commit/push、发版。

---

## 7. 实施记录（2026-12-18）

| 清单项 | 实际改动 | 与清单的差异 |
|---|---|---|
| 1.1 | `Reader.tsx` 错误页按钮改调 `refreshChapter`，文案「重新加载」；工具栏刷新图标 title 明确"清缓存并重新获取" | 无 |
| 1.2 | `App.tsx` 全局 Escape handler 加输入框早退判断；`Reader.tsx` 删除 Escape 分支，保留左右翻章 | 无 |
| 2.1 | `renderGrid` 加 `.source-count` 角标，hover 显示落在哪个源；`styles.css` 末尾追加样式（避开两处 `.book-card` 定义） | 无 |
| 2.2 | `scripts/test-settings.mjs` 补「首选源优先于 `sourceRank`」组合断言 | 原已有「首选源置顶」「按 rank 排序」两条断言，本轮补的是**组合优先级**；排序逻辑未动 |
| 2.3 | `SearchPage` 加「停止搜索」：`runRef.current += 1` + 清空 states/subjects；`subjectState === 'loading'` 时也显示停止入口 | 无；旧请求仍会写缓存但不更新 UI |
| 3 | `logger.ts` 加 `subscribeDiag` + `stvStatusHint` 白名单；`Reader.tsx` 订阅并在 spinner 下显示 `.reader-status`；换章清空 | 映射函数放在 `logger.ts` 而非 `Reader.tsx`，便于单测；`__aggLog` 通道由 `main.tsx:7` 的 `initLogger()` 安装，已确认 |

**新增测试**：`scripts/test-logger.mjs`（白名单映射、订阅/取消、订阅者隔离、诊断日志仍写入），接入 `npm test`，现为 9 项。

**门禁**：`npm run check` ✅ · `npm test` 9 项全过 ✅ · `npm run build` ✅（WARNING 0）。
**变异验证**：删 STV 白名单 / 取消订阅失效 / 订阅者抛错不隔离 / 去掉首选源优先级 → 对应测试均 exit=1，源文件已还原。

**仍未做**：Android 真机验证返回键与 STV 状态展示（本机无法真机）；清单第 6 节列出的所有"不在本批范围"项。
**未改版本号、未 commit/push、未发版。**
