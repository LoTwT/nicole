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
- 截至 2026-12-05，完成 `Outline.vue` 挂载延迟解析（`> 32,768` UTF-16 码元文档先读已有语法树、停留 `800 ms` 后再有界补齐）、大文档降级护栏，以及表格/富内容 `StateField` 视口缓冲窗口裁剪（`src/editor/viewport-window.ts`，对 `> 16,384` UTF-16 码元文档仅装饰视口上下各 `6,000` 字符范围，跨模式切换保留窗口），并修正固定协议脚本为真实三模式切换（`⌃⌘1/2/3` + `settings.json` 校验 + 轮中采样）后：
  - **已通过门禁**：空载（`107 MB` ≤ 120）、典型写作（`154 MB` ≤ 180）、30 图长文（`150 → 154 → 151 MB`，增量 `+4` ≤ 30）、富媒体（`212 MB` ≤ 240）、10×100 KB 真实三模式快切峰值（`280 MB` ≤ 320，且第 2 轮 `262 MB` 低于第 1 轮 `267 MB`）。
  - **对比观测（纯快切、不切模式）**：在未触发 800 ms 补齐的纯快切负载下，峰值降至 `233 MB`、60 秒静置降至 `194 MB`（距静态 `192 MB` 仅 `+2 MB`）、关全部标签降至 `159 MB`（WebContent `100 MB`）。
  - **仍未通过门禁（真实三模式切换协议）**：10×100 KB 真实切模式压力后 **60 秒静置已从 `264 MB` 降至 `234 MB`**（仍高于 `188 + 30 = 218 MB` 约 `16 MB`，**FAIL**）、**关闭全部标签后 60 秒回落已从 `239 MB` 降至 `224 MB`**（仍高于 `107 + 25 = 132 MB`，WebContent `166 MB`，**FAIL**）；剩余留存留待后续结合更深层堆采样或 30 分钟长时序列继续定位（详见[内存基线](../references/memory-baseline.md#2026-12-05outline-挂载延迟解析视口裁剪与-webcontent-留存排查)）。

## 预算与门禁

### 1. CI 确定性门禁（所有平台，每次 PR / push）

| 检查项 | 命令 | 红线 | 说明 |
| --- | --- | --- | --- |
| 首屏静态 JS 依赖闭包 | `bun run build:web && bun run check:bundle` | 原始十进制字节 **≤ 1,150,000 B**（目标逐步压至 `≤ 1,000,000 B`） | 递归统计 `dist/index.html` 的入口模块、`modulepreload` 与全部静态 `import`/`export` 边，防止拆分同步 chunk 绕过；同时断言 `yaml`、`markdown-it`、`DOMPurify`、`katex`、`mermaid` 不得泄漏进首屏静态闭包 |
| 编辑器热路径回归 | `bun run test`（[performance.test.ts](../../src/editor/performance.test.ts)） | 全部通过 | 锁定 `getLayoutSnapshot()` 不序列化全文与历史、`frontmatterEnd` 按 `Text` 共享缓存、`rendering/index.ts` 选区未跨敏感块时零重建、`tables/index.ts` 与 `rendering/index.ts` 对大文档按视口缓冲窗口裁剪、长引用与全选裁剪视口、文内查找缓存匹配位置 |

### 2. 发版前 macOS 固定协议门禁

以 `phys_footprint` 计算（口径见[内存基线](../references/memory-baseline.md#口径说明)），固定窗口尺寸 `1100×780`、临时隔离 `NICOLE_USER_DATA_DIR`，由入库脚本 [`scripts/measure-memory-protocol.py`](../../scripts/measure-memory-protocol.py) 执行，记录每次运行的机器型号、系统版本、显示器和缩放比例：

| 场景 | 固定样本 | 红线 | 相对旧 120/160 MB 预算的变更说明 |
| --- | --- | --- | --- |
| 空载 | 启动到开始写作页 10s，3 次独立启动取总量中位数 | **≤ 120 MB** | **维持原预算不放宽** |
| 典型写作 | 单篇 15 KB Markdown（含 Frontmatter、表格、代码块） | **≤ 180 MB** | 原 160 MB 制定于 P0 早期；单篇完整 P1 渲染底座已达 ~155 MB，独立列为典型写作门禁 |
| 多本地图片长文 | 单篇含 30 张 `1024×768` 本地 PNG（顶部 / 跳到底部 / 15s 静置） | 仅解码视口附近，滚到底部相对顶部增量 **≤ 30 MB** | 新增，防止正文出现全量提前解码 |
| 富媒体激活 | 单篇 15 KB 含 KaTeX + Mermaid | **≤ 240 MB** | 新增，显式核算懒加载 KaTeX + Mermaid 引擎（约 +55–65 MB）的固有开销 |
| 长文压力（静态 / 峰值 / 回落） | 10 篇 × 100 KB = 1 MB（开大纲与格式工具栏），20 次切标签 + 切模式 | 峰值 **≤ 320 MB**；结束静置 60s **≤ 静态值 + 30 MB** | 保留原 10×100 KB 跨版本样本；将原单一 160 MB 拆分为压力峰值与静置回落两条可证伪门禁 |
| 关闭全部标签回落 | 上述 10×100 KB 压力后关闭全部标签，静置 60s | **≤ 空载中位数 + 25 MB** | 新增，最直接的长期保留 / 泄漏探测器 |
| 30 分钟长时序列（变更触发） | 10 篇 × 100 KB 持续编辑、保存、Undo/Redo、切模式与滚动 | 后 15 分钟低位线性斜率 **≤ 0.5 MB/分钟** | 将原主观的“不持续增长”量化为斜率门槛；历史 2026-11-12 失败记录保留 |

### 3. 只观察项与跨平台口径（不设硬门禁）

- **交互延迟**：冷启动、打字与中文 IME 组合帧延迟、切标签/切模式体感（参考目标 ≤ 100 ms）、长文对照预览与导出峰值——在发布构建（`mygo_noinspector`）下作手工冒烟与趋势观察，不设易抖动的自动数字门禁。
- **空闲 CPU 与大工作区**：后台空闲 CPU 接近 0%、前台空闲（光标闪烁）< 1%；大工作区（如 5000 文件 / 500 篇 Markdown）下观察 Go 主进程的搜索/反链扫描峰值与回落。
- **安装包体积**：作为发布核对项观察（当前 macOS DMG 16.3 MiB、Win 7.8 MiB、Linux 9.6 MiB）。
- **跨平台口径**：上述数字门禁仅适用 macOS 固定参考环境；Windows（WebView2 进程模型不同）待建立基线后只观察，Linux（WebKitGTK）不设数字门禁。

性能和低占用仍是[硬性要求](product.md#范围)。大文档降级护栏（按总字节与超长单行降级源码模式）已纳入[编辑模式](editor-modes.md#大文档降级)。

## 控制内存与热路径的手段

- 只渲染可见内容：行内预览、引用行装饰、活跃行集合和代码块背景均裁剪到 `visibleRanges`；表格与公式/图表/Callout 的 `StateField` 块级装饰对 `> 16,384` UTF-16 码元文档通过 `src/editor/viewport-window.ts` 裁剪到视口上下各 `6,000` 字符的缓冲窗口（滚动带 `1,500` 字符滞回，组合输入期间推迟更新，且位于 `modeCompartment` 之外以在切模式时保留窗口）。
- 大纲按需延迟解析：`> 32,768` 个 UTF-16 码元的文档挂载大纲时先展示已解析语法树中的标题（不阻塞切换标签），停留 `800 ms` 后再以有界时间预算补齐；标题与 Frontmatter 直接读取 CodeMirror `Text`、复用 `WeakMap` 缓存的 Frontmatter 边界并用 `shallowRef` 存储，避免快速切换标签时触发整篇语法树与大批量离屏表格解析。
- 大文档降级保护：超过 `1 MiB` / 单行 `10,000` 字符时提示切换源码模式，超过 `5 MiB` / 单行 `50,000` 字符时强制源码模式并禁用只读对照预览（见[编辑模式](editor-modes.md#大文档降级)）。
- Widget 实现 `eq`，避免不必要的重建；富内容与表格 `StateField` 缓存选区敏感区间，普通光标移动跳过全树遍历；`frontmatterEnd` 按不可变 `Text` 在 `WeakMap` 中共享缓存；文内查找缓存文档匹配位置。
- 布局持久化调用轻量 `getLayoutSnapshot()`（仅选区与滚动锚点），不导出全文和撤销历史；后台标签切换才通过 `getRestoreState()` 序列化撤销历史并销毁 `EditorView`（见[界面与交互](ui.md#后台标签页与恢复)）。
- 按需懒加载：公式（KaTeX）、图表（Mermaid）、拼音（`pinyin-pro`）、Frontmatter YAML 解析（`yaml`）、只读预览与表格单元渲染（`markdown-it` + `DOMPurify`）、导出模块、代码语言解析器均动态导入，不进入首屏静态闭包。
- 清理已关闭标签的前端序号/写入/恢复表，以及 Go 端释放单文件授权时的磁盘哈希记录；未引用图片清理弹窗使用 `IntersectionObserver` 懒挂载缩略图。
- 单窗口加标签页，避免多余的 WebKit 页面进程（见[工作区模式](workspace.md#工作区模式)）。
- Go 端不缓存文件内容；崩溃恢复只按绝对路径记录 SHA-256，扫描与恢复均设明确文件数/字节上限。

## 测量方法

### 空载单测

[`scripts/measure-memory.py`](../../scripts/measure-memory.py) 用于单次空载或指定用户数据目录的 `phys_footprint` 测量：

```sh
scripts/measure-memory.py --budget 120
```

最后一行输出 `SUMMARY key=value ...`：

- `total_mb` 为主进程与已归属 WebKit 子进程的 `phys_footprint` 之和。
- `attribution=coalition` 表示全部候选 WebKit 助手的 resource coalition 均读取成功；若任一候选 helper 的 coalition 查询失败，脚本输出 `attribution=coalition-incomplete`（`coalition_lookup_failed > 0`）并以退出码 1 结束；若未归属到任何 `WebContent` 进程则直接判定样本无效并失败。只有 `attribution=coalition` 且样本有效的结果才能记为基线。
- `pid-diff` 仅作无法读取主进程 coalition 时的退路，不作为正式基线。

### 发版前完整协议

[`scripts/measure-memory-protocol.py`](../../scripts/measure-memory-protocol.py) 自动生成固定样本并在隔离的临时目录中依次运行空载（3 次）、典型写作、30 图长文、富媒体与 10×100 KB 压力加 60 秒静置/关闭全部标签回落：

```sh
NICOLE_DISABLE_UPDATES=1 GOTOOLCHAIN=auto bun run build -- -skip-dmg
python3 scripts/measure-memory-protocol.py --settle-seconds 60
```

记录基线前退出其他 Nicole 实例；两份脚本均通过 `NICOLE_USER_DATA_DIR` 指向临时目录，不会读写 `~/Library/Application Support/Nicole/`，仅在 macOS 上可用，**不接入 CI**。
