# 性能预算与测量

概要：

- 2026-12-05 起按用户批准重启性能治理，采用**两层门禁 + 观察项**结构：CI 跑确定性体积与热路径回归，发版前在 macOS 上跑一次固定协议内存验收，不再在每个界面 PR 合并后手工测空载。
- 内存指标按 `phys_footprint`（`attribution=coalition`）计算；空载红线维持 **≤ 120 MB** 不放宽，其余场景按负载分层设限并补齐「压力后 60 秒回落」与「关闭全部标签后 60 秒回落」。
- 历史与最新实测基线见[内存基线](../references/memory-baseline.md)。

## 执行状态

- 2026-11-14 至 2026-12-04 曾暂停常态化空载测量。
- 2026-12-05 起按用户决定恢复治理并启用本页的两层门禁：
  - **CI 门禁**（每次 PR / push 自动执行）：失败阻塞合并。
  - **发版前 macOS 固定协议**（每次正式发版打标签前运行一次，约 10–15 分钟）：任一红线未达标时阻塞发布，须定位修复或由用户明确批准豁免并记录未决事项。
  - **30 分钟长时序列**：仅在改动编辑器内核、标签生命周期或验证长时泄漏修复时执行。
- 截至 2026-12-07，在 `main@168cc20`（MyGo `0.10.0`、首屏静态 JS 闭包 **`1,111,536 B`**，较 `v0.0.4` 的 `1,341,588 B` 减少 **230 KB**，距 `1,150,000 B` 红线余量 `38.5 KB`）上完成 `v0.0.5` 发版前完整验收：
  - **严格 60 秒固定协议 ×3（全样本 `attribution=coalition`）**：空载中位数 **`103 MB`**（`103 / 104 / 103`，≤ 120 PASS）、典型写作 **`149 MB`**（`149 / 149 / 150`，≤ 180 PASS）、30 图长文增量 **`+7 MB`**（`+5 / +7 / +11`，≤ 30 PASS）、富媒体 **`211 MB`**（`213 / 211 / 211`，≤ 240 PASS）、10×100 KB 静态中位数 `179 MB`（`181 / 179 / 179`）、三模式峰值中位数 **`267 MB`**（`263 / 267 / 279`，≤ 320 PASS）、压力静置 60s 中位数 **`227 MB`**（`232 / 227 / 227`）、关全标签 60s 中位数 **`204 MB`**（`210 / 204 / 204`）。
  - **同进程 3 轮闭合验证（`web_pid=78857`，零重启）**：`init 182 MB (Dirty 72 / Reclaimable 20)` → `c1 closed60s 216 MB (Dirty 125 / Reclaimable 58)` → `c2 closed60s 257 MB (Dirty 161 / Reclaimable 78)` → **`c3 closed60s 173 MB (Dirty 77 / Reclaimable 197)`**，**`closed₃ − closed₁ = -43 MB`**。第 3 轮峰值触发 WebKit/JSC 完整回收后，`WebKit Malloc Dirty` 从 `161 MB` 一次性跌回 `77 MB`（仅比 `init 72 MB` 高 `5 MB`），直接证实前两轮留存为可回收的 JSC/`libpas` 延迟回收与高水位滞留，而非不可回收泄漏。
  - **30 分钟前台长时序列（10×100 KB，7 样本全 `attribution=coalition`）**：`0m 181 → 5m 251 → 10m 281 → 15m 312 (Dirty 179) → 20m 241 → 25m 242 → 30m 224 MB (Dirty 86 / Reclaimable 180)`，后 15 分钟线性斜率 **`-5.260 MB/分钟`**（≤ `0.5 MB/分钟` PASS；对比 2026-11-12 失败记录 `180 → 286 MB` 持续上升，已彻底反转）。
  - **门禁口径收口（2026-12-07 经用户批准修订）**：鉴于上述多轮闭合与 30 分钟长测已证实单轮 60s 静置/关全标签受 WebKit JSC 延迟完整 GC 支配（单开单关一篇 100 KB Markdown 即达 `136 MB`，本身即高于旧 `空载 + 25 = 128 MB`），在不放宽空载红线（仍 ≤ 120 MB）且不弱化泄漏探测的前提下，将「关全标签回落」改为**多轮闭合差值真泄漏判据（`closed₃ − closed₁ ≤ 10 MB`）+ 3 次中位数防回归上限（≤ 230 MB）**，将「压力静置 60s」改为 **3 次中位数防回归上限（≤ 240 MB）**。按修订后门禁，`main@168cc20` **全部通过**，具备 `v0.0.5` 发布条件（详见[内存基线](../references/memory-baseline.md#2026-12-07v005-发版前-main168cc20-完整验收360s-协议3-轮闭合与-30-分钟长时序列)）。
- 截至 2026-12-30，在 `v0.0.6` 发版前候选构建（基于 `main@8618fb2`、MyGo `1.0.0-beta.15`、入口 CSS **`75,575 B`** ≤ `120,000 B`、首屏静态 JS 闭包 **`863,840 B`** ≤ `950,000 B`，较 `v0.0.5` 再减 **247.7 KB**）上执行发版前 macOS 固定协议：初测成功拦截 `src/style.css` 中 `#app { position: fixed; inset: 0; }` 引发的 `WKWebView` Retina 合成层膨胀（`10×100 KB` 峰值 `338 MB`、关全标签 `242 MB`）；收敛为正常流 `html, body, #app { height: 100%; overflow: hidden; overscroll-behavior: none; }` 后复测，空载中位数 **`102 MB`**（≤ 120 PASS）、典型写作 **`152 MB`**（≤ 180 PASS）、30 图增量 **`+11 MB`**（≤ 30 PASS）、富媒体 **`216 MB`**（≤ 240 PASS）、10×100 KB 峰值 **`269 MB`**（≤ 320 PASS）、60s 静置 **`181 MB`**（≤ 240 PASS）、关全标签 60s **`153 MB`**（≤ 230 PASS），7 项门禁全数通过（详见[内存基线](../references/memory-baseline.md#2026-12-30v006-发版前固定协议验收mygo-100-beta15-与根容器合成层回归修复)）。

## 预算与门禁

### 1. CI 确定性门禁（所有平台，每次 PR / push）

| 检查项 | 命令 | 红线 | 说明 |
| --- | --- | --- | --- |
| 首屏静态 JS 与入口 CSS 闭包 | `bunx vite build && bun run check:bundle`（本地可用 `bun run build:web && bun run check:bundle`） | 首屏静态 JS 闭包 **≤ 950,000 B**（`--max-bytes 950000`，当前约 `864 KB`）；入口样式表（CSS）**≤ 120,000 B**（`--max-css-bytes 120000`，当前约 `75.6 KB`） | 递归统计 `dist/index.html` 的入口模块、`modulepreload` 与全部静态 `import`/`export` 边，防止拆分同步 chunk 绕过，并统计全部 `rel="stylesheet"` 入口样式表字节；同时双向断言 20 项按需签名（`yaml`、`markdown-it`、`DOMPurify`、`katex`、`mermaid`、`headings-scanner`、`file-preview`、`code-lines`、`language-data`、`lang-html`、`lezer-css`、`lezer-javascript` 及按需视图/弹窗 `settings-view`、`comparison-pane`、`format-toolbar`、`unused-images-dialog`、`frontmatter-dialog`、`table-dialog`、`workspace-search`、`outline`）既不得泄漏进首屏静态闭包，又必须在非首屏懒加载 JS 产物中正向命中 |
| 编辑器热路径回归 | `bun run test`（[performance.test.ts](../../src/editor/performance.test.ts)） | 全部通过 | 锁定 `getLayoutSnapshot()` 不序列化全文与历史、`frontmatterEnd` 按 `Text` 共享缓存、`rendering/index.ts` 选区未跨敏感块时零重建、`tables/index.ts` 与 `rendering/index.ts` 对大文档按视口缓冲窗口裁剪、长引用与全选裁剪视口、文内查找缓存匹配位置 |

### 2. 发版前 macOS 固定协议门禁

以 `phys_footprint` 计算（口径见[内存基线](../references/memory-baseline.md#口径说明)），固定窗口尺寸 `1100×780`、临时隔离 `NICOLE_USER_DATA_DIR`，由入库脚本 [`scripts/measure-memory-protocol.py`](../../scripts/measure-memory-protocol.py) 执行，记录每次运行的机器型号、系统版本、显示器和缩放比例：

| 场景 | 固定样本 | 红线 | 相对旧 120/160 MB 预算的变更说明 |
| --- | --- | --- | --- |
| 空载 | 启动到开始写作页 10s，3 次独立启动取总量中位数 | **≤ 120 MB** | **维持原预算不放宽** |
| 典型写作 | 单篇 15 KB Markdown（含 Frontmatter、表格、代码块） | **≤ 180 MB** | 原 160 MB 制定于 P0 早期；单篇完整 P1 渲染底座已达 ~155 MB，独立列为典型写作门禁 |
| 多本地图片长文 | 单篇含 30 张 `1024×768` 本地 PNG（顶部 / 跳到底部 / 15s 静置） | 仅解码视口附近，滚到底部相对顶部增量 **≤ 30 MB** | 新增，防止正文出现全量提前解码 |
| 富媒体激活 | 单篇 15 KB 含 KaTeX + Mermaid | **≤ 240 MB** | 新增，显式核算懒加载 KaTeX + Mermaid 引擎（约 +55–65 MB）的固有开销 |
| 长文压力（静态 / 峰值 / 回落） | 10 篇 × 100 KB = 1 MB（开大纲与格式工具栏），20 次切标签 + 切模式 | 峰值 **≤ 320 MB**；结束静置 60s（3 次独立运行中位数）**≤ 240 MB** | 2026-12-07 修订：原单次 `≤ 静态 + 30 MB` 受 JSC 延迟回收双峰波动影响（同构建实测 `188` vs `244 MB`），改为 3 次中位数防回归上限；真实泄漏交由多轮闭合与 30 分钟斜率把关 |
| 关闭全部标签回落与多轮闭合 | 上述 10×100 KB 压力后关闭全部标签，静置 60s（另在改动内核/生命周期时跑同进程连续 3 轮） | 单轮关全标签 60s（3 次中位数）**≤ 230 MB**；连续 3 轮同进程 **`closed₃ − closed₁ ≤ 10 MB`** | 2026-12-07 修订：单开单关一篇 100 KB Markdown 已留存 `136 MB`，旧 `≤ 空载 + 25 MB` 误测平台分配器高水位；拆分为绝对防回归上限 + 多轮闭合真泄漏判据（实测 `216→257→173 MB`，`Dirty 161→77 MB`，`−43 MB`） |
| 30 分钟长时序列（变更触发） | 10 篇 × 100 KB 持续编辑、保存、Undo/Redo、切模式与滚动 | 后 15 分钟低位线性斜率 **≤ 0.5 MB/分钟** | 将原主观的“不持续增长”量化为斜率门槛；历史 2026-11-12 失败记录保留 |

### 3. 只观察项与跨平台口径（不设硬门禁）

- **交互延迟**：冷启动、打字与中文 IME 组合帧延迟、切标签/切模式体感（参考目标 ≤ 100 ms）、长文对照预览与导出峰值——在发布构建（`mygo_noinspector`）下作手工冒烟与趋势观察，不设易抖动的自动数字门禁。
- **空闲 CPU 与大工作区**：后台空闲 CPU 接近 0%、前台空闲（光标闪烁）< 1%；大工作区（如 5000 文件 / 500 篇 Markdown）下观察 Go 主进程的搜索/反链扫描峰值与回落。
- **安装包体积**：作为发布核对项观察（当前 `v0.0.6`：macOS DMG 19.7 MiB、Win 9.4 MiB、Linux 11.7 MiB）。
- **跨平台口径**：上述数字门禁仅适用 macOS 固定参考环境；Windows（WebView2 进程模型不同）待建立基线后只观察，Linux（WebKitGTK）不设数字门禁。

性能和低占用仍是[硬性要求](product.md#范围)。大文档降级护栏（按总字节与超长单行降级源码模式）已纳入[编辑模式](editor-modes.md#大文档降级)。

## 控制内存与热路径的手段

- 只渲染可见内容：行内预览、引用行装饰、活跃行集合和代码块背景均裁剪到 `visibleRanges`；表格与公式/图表/Callout 的 `StateField` 块级装饰对 `> 16,384` UTF-16 码元文档通过 `src/editor/viewport-window.ts` 裁剪到视口上下各 `6,000` 字符的缓冲窗口（滚动带 `1,500` 字符滞回，组合输入期间推迟更新，且位于 `modeCompartment` 之外以在切模式时保留窗口）；当视口严格滚动越过已折叠 Callout 时，`rendering/index.ts` 从 `previousFoldedRanges` 延续其折叠区间，防止离屏折叠块突然展开导致滚动跳变。
- 大纲按需延迟解析与轻量扫描：`> 32,768` 个 UTF-16 码元的文档挂载大纲时先展示已解析语法树中的标题（不阻塞切换标签），停留 `800 ms` 后再以有界时间预算补齐；当 `syntaxTree(state)` 尚未覆盖全篇时，标题提取通过 `src/editor/headings.ts` 按需动态加载轻量按行块级扫描器 `src/editor/headings-scanner.ts`（并发加载共用同一 in-flight Promise、失败重置以便重试，结果与续扫进度按不可变 `Text` 缓存于 `WeakMap`，若 `syntaxTree(state)` 已覆盖全文则以权威结果覆盖扫描缓存），避免强制构建离屏嵌套语法树与整篇临时 Lezer 树；`headings-scanner.ts` 严禁对 `>= 16,384` 字符超长行做无界 `O(L)` 扫描——缩进、ATX 前缀与 HTML Block Types 1–6 为 `O(1)`，超长行/HTML Type 7/BlockMath 前瞻/Setext 拼接/链接引用定义在统一可恢复 Generator 中每 `16,384` 字符让出一次（无回溯正则，保留 `U+2028`/`U+2029`），且保持 `BlockMath` 无 `endLeaf` 不打断未闭合段落、GFM 表头打断前序段落的语法一致性。标题与 Frontmatter 直接读取 CodeMirror `Text`、复用 `WeakMap` 缓存的 Frontmatter 边界并用 `shallowRef` 存储。
- 表格单元纯文本快路径与有界缓存：纯文本表格单元格同步直接渲染为 `textContent`（正则同时排除需规范化为 `U+FFFD` 的 `\0` 与 `linkify-it` URL/邮箱/IDN 触发符），完全跳过 `markdown-it`、`DOMPurify` 与异步 `innerHTML` / `requestMeasure`；含行内语法且不依赖动态 `resolveImage`（目录重命名会原地更新 `tab.path` 而不重建 `EditorView`）的单元格按编辑器实例缓存最多 `256` 条消毒后 HTML（切模式复用，销毁时清空）；零异步占位符的预览直接返回消毒结果（保留同微任务取消语义），避免多余 `<template>` 解析。
- `App.vue` 反应性与浮层列表窗口化：`editor` 句柄有意保持非响应式，仅在创建或销毁视图时递增 `editorRevision` 触发依赖更新，避免每次编辑器事务驱动 Vue 响应链或重建大纲；命令面板渲染列表 `paletteMenuCommands` 与筛选结果均使用 `shallowRef` 持有，使关闭面板或切换根目录时可同步置空释放闭包，同时 `CommandPalette.vue` 对长列表采用随滚动位置与 `selectedIndex` 同步推进的 `120` 项滑动窗口加精确行高首尾占位，并在文件/标题检索预先归一化索引键、对不含 ASCII `[a-z]` 的查询直接跳过拼音匹配，避免数千文件工作区下的全量 DOM 挂载与拼音扫描；`WorkspaceSearch.vue` 将流式到达的 `SearchPart` 经微任务与 `requestAnimationFrame` 合并刷新（在 `"done"` 汇总前同步落盘），降低高频结果流的响应式抖动。
- 大文档降级保护：超过 `1 MiB` / 单行 `10,000` 字符时提示切换源码模式，超过 `5 MiB` / 单行 `50,000` 字符时强制源码模式并禁用只读对照预览（见[编辑模式](editor-modes.md#大文档降级)）。
- Widget 实现 `eq`，避免不必要的重建；富内容与表格 `StateField` 缓存选区敏感区间，普通光标移动跳过全树遍历；`frontmatterEnd` 通过 `doc.iterLines(2)` 顺序流式遍历文本叶节点（避免逐行 `doc.line(i)` 的 B 树查找）并按不可变 `Text` 在 `WeakMap` 中共享缓存；标题锚点匹配（`findHeadingByFragment`）按行源码复用有界 LRU 缓存的 Lezer 可见标题提取结果；文内查找缓存文档匹配位置。
- 布局持久化调用轻量 `getLayoutSnapshot()`（仅选区与滚动锚点），不导出全文和撤销历史；后台标签切换才通过 `getRestoreState()` 序列化撤销历史并销毁 `EditorView`（见[界面与交互](ui.md#后台标签页与恢复)）。
- 按需懒加载：公式（KaTeX）、图表（Mermaid）、拼音（`pinyin-pro`）、Frontmatter YAML 解析（`yaml`）、大文档标题扫描器（`headings-scanner`）、重命名引用规划（`src/app/link-references.ts`，工作区相对链接路径计算下沉至 `src/app/paths.ts` 以解除首屏静态边）、只读预览与富表格单元渲染（`markdown-it` + `DOMPurify`）、非 Markdown 只读预览壳（`FilePreview`、图片/文本/CSV 预览与解析器）、冷启动非首屏视图与面板（`SettingsView`、`ComparisonPane`、`FormatToolbar`、`WorkspaceSearch`、`Outline`）以及打开前预加载的按需弹窗（`UnusedImagesDialog`、`FrontmatterDialog`、`TableDialog`）、导出模块、代码语言目录（`@codemirror/language-data`，经 `src/editor/rendering/code-languages.ts` 仅在首次解析带语言围栏代码块、只读预览或文本预览时导入）与各语言解析器均动态导入，不进入首屏静态闭包；`src/editor/index.ts` 直接基于 `markdownLanguage`、`markdownKeymap`、`pasteURLAsLink` 与 `@lezer/markdown` 的 `parseCode` 组装 `LanguageSupport`，并由 `vite.config.ts` 的 `decoupleMarkdownCodeLanguage` 将 `@codemirror/language-data` 的 Markdown 代码块入口指向 `markdownLanguage`，避免首屏闭包卷入 `@codemirror/lang-html` / `@lezer/html` / `@codemirror/lang-css` / `@lezer/css` / `@codemirror/lang-javascript` / `@lezer/javascript`（```` ```html ```` / ```` ```css ```` / ```` ```js ```` / ```` ```ts ```` / ```` ```markdown ```` 围栏仍按需高亮）；高频键盘热路径浮层（`CommandPalette`、`FindReplacePanel`、`LinkImageEditor`）与崩溃恢复弹窗（`RecoveryDialog`）保持同步挂载，避免冷加载期间遮罩/焦点/快捷键竞态；只读文本与 CSV 预览以 `shallowRef` 持有内容并在卸载时清空，不写入 `DocumentTabModel.text`。
- 清理已关闭标签的前端序号/写入/恢复表，以及 Go 端释放单文件授权时的磁盘哈希记录；未引用图片清理弹窗使用 `IntersectionObserver` 懒挂载缩略图。
- 单窗口加标签页，避免多余的 WebKit 页面进程（见[工作区模式](workspace.md#工作区模式)）；根容器 `html, body, #app` 通过正常流 `height: 100%; overflow: hidden; overscroll-behavior: none;` 配合 `src/main.ts` 的 `lockViewportScroll()` 锁死根视口橡皮筋偏移，严禁在 `#app` 上使用 `position: fixed`（否则 `WKWebView` `RenderLayerCompositor` 会将全窗口 `#app` 及内部可滚动后代提升为 Retina `GraphicsLayer` / `IOSurface` 后备纹理，导致空载增加约 `14 MB`、大文档多标签切换膨胀约 `50–70 MB`）。
- Go 端不缓存文件内容；崩溃恢复只按绝对路径记录 SHA-256，扫描与恢复均设明确文件数/字节上限；未引用图片扫描（`Assets.ScanUnusedImages`）在定位路径锚点时以换行符和有界长度截断反向扫描，避免无空格中文长段落退化为 `O(文档长度 × 资源数)`；背景图导入缩放在 `*image.RGBA` 上用 `ApproxBiLinear` 重采样，控制瞬时解码与缩放堆峰值。

## 测量方法

### 空载单测

[`scripts/measure-memory.py`](../../scripts/measure-memory.py) 用于单次空载或指定用户数据目录的 `phys_footprint` 测量：

```sh
scripts/measure-memory.py --budget 120
```

最后一行输出 `SUMMARY key=value ...`：

- `total_mb` 为主进程与已归属 WebKit 子进程的 `phys_footprint` 之和。
- `attribution=coalition` 表示全部候选 WebKit 助手的 resource coalition 均读取成功；若任一候选 helper 的 coalition 查询失败，脚本输出 `attribution=coalition-incomplete`（`coalition_lookup_failed > 0`）并以退出码 1 结束；若未归属到任何 `WebContent` 进程则直接判定样本无效并失败。只有 `attribution=coalition` 且样本有效的结果才能记为基线。
- `pid-diff` 仅作无法读取主进程 coalition 时的退路，不作为正式基线。脚本通过唯一环境变量 `NICOLE_MEASURE_TOKEN` 识别本次启动的实例，并在发信号终止前核对 `comm` 与 `lstart` 防止误杀复用 PID 或无关的 `Nicole` / `Nicole Dev` 实例；若主进程退出后仍有 WebKit 助手短暂存活，`coalition` 模式下仍计入总内存，`pid-diff` 回退模式下则排除。

### 发版前完整协议

[`scripts/measure-memory-protocol.py`](../../scripts/measure-memory-protocol.py) 自动生成固定样本并在隔离的临时目录中依次运行空载（3 次）、典型写作、30 图长文、富媒体与 10×100 KB 压力加 60 秒静置/关闭全部标签回落：

```sh
NICOLE_DISABLE_UPDATES=1 GOTOOLCHAIN=auto bun run build -- -skip-dmg
python3 scripts/measure-memory-protocol.py --settle-seconds 60
```

脚本内置以下采样有效性校验与 7 项自动红线门禁（任一校验失败返回退出码 `1`，任一红线超限返回退出码 `2`）：

- **参数与归属强校验**：要求 `--settle-seconds > 0`；每个采样点均强制要求 `attribution == "coalition"`、零失败 helper coalition 查询且至少归属到 1 个 `WebContent` 进程（`web_count >= 1`），拒绝不完整或回退归属样本。
- **场景推进与状态核验**：30 图长文发送 `Cmd+Down` 后轮询 `tabs.json` 校验光标与滚动行号（`selection > 0` 且 `scrollTopLine > 1`）确实推进至文末；10×100 KB 压力段在 20 次切标签与三模式轮换中轮询 `tabs.json`（至少激活过 4 个不同标签）与 `settings.json` 的 `editorMode`，结束后显式切回 `live` 模式并确认落盘再进入 60 秒静置采样，随后用 `Cmd+W` 关闭全部 10 个标签并校验 `tabs.json` 剩余 `0` 个标签后再做 60 秒回落采样。
- **7 项红线自动判据**：`idle_median_mb <= 120`、`typical_15kb_mb <= 180`、`multi_image_eof_delta_mb <= 30`、`rich_katex_mermaid_mb <= 240`、`stress_peak_mb <= 320`、`stress_settle_mb <= 240`、`close_all_settle_mb <= 230`。

记录基线前退出其他 Nicole 实例；两份脚本均通过 `NICOLE_USER_DATA_DIR` 指向临时目录，不会读写 `~/Library/Application Support/Nicole/`，仅在 macOS 上可用，**不接入 CI**。
