# 主题与字体

概要：

- 主题分三层：主题包基础变量、`reading-*` 阅读层、受限正文 CSS。
- 应用自己管理字体，不引入主题包的 `fonts.css`。
- CodeMirror 主题使用 CSS 变量，亮色/暗色切换不重建编辑器。
- HTML 导出携带独立文档的样式；PDF 由隐藏 WebView 打印。
- 建议主题包补充的阅读变量目前是 `LoTwT/design-system` 的待办。

## 主题分层

1. `@ayingott/theme` 提供的基础变量。
2. `reading-*` 阅读层：编辑区、阅读模式、导出 HTML 共用。
3. 受限正文 CSS：只对正文与对照区的后代施加规则，不影响应用界面；允许的选择器与属性见[写作偏好](#写作偏好)。

主题包 0.7.0 提供的内容、与 0.6.0 / 0.5.0 / 0.4.0 / 0.3.0 的差异和限制见 [`@ayingott/theme` 参考](../references/ayingott-theme.md)。

## 字体

字体由应用自己管理，**不引入** `@ayingott/theme/fonts.css`：字体文件的体积和 `--font-sans` 的优先级都会拖累中文界面（事实见[参考](../references/ayingott-theme.md#字体文件)）。

项目通过 `src/style.css` 的 Tailwind `@theme` 覆盖字体变量。下面是开发时修改应用样式的示例，已用 Tailwind v4 编译验证；设置页的阅读 CSS 不接受其中的 `@import` 和 `@theme`，日常字体选择使用设置页的字体字段。

```css
@import "tailwindcss";
@import "@ayingott/theme";

@theme {
  --font-sans:    system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
  --font-mono:    ui-monospace, SFMono-Regular, Menlo, monospace;
  --font-reading: var(--app-font-reading, Georgia, "Songti SC", serif);
}
```

- 界面和正文字体默认使用系统字体，不打包主题包字体。公式渲染所需的 KaTeX 数学字体随应用构建、在首次显示公式时按需加载，不替换界面/正文字体，也不请求远程字体。
- 设置里可以分别选择“界面 / 阅读 / 代码”字体，通过更新 `--app-font-sans`、`--app-font-reading` 和 `--app-font-mono` 变量即时生效；空字符串移除覆盖并回到既有字体栈。`customFontStack` 生成内联值前会剔除 `"`、`\`、`;`、`{`、`}` 及 ASCII 控制字符（`0x00–0x1f`、`0x7f`），防止用户输入破坏 CSS 声明边界。输入的是本机已装字体名称，应用不枚举、下载或验证字体，找不到时由浏览器继续使用同一字体栈中的回退字体。
- 界面字体影响 `--font-sans`；阅读字体影响 `--font-reading` 和正文的 `--reading-font-body`；代码字体只覆盖 `--reading-font-mono`，用于行内代码和围栏/缩进代码，不改变命令面板、slash 菜单等界面里的等宽标识。
- 字体变量只由页面根元素上的内联变量更新，CodeMirror 主题继续读取同一批 CSS 变量，因此修改字体不会重建 `EditorView`，也不会清空选区或撤销历史。
- 以后如果要内置字体，在用户启用时通过自定义协议和 `FontFace` 动态加载。
- 源码模式使用阅读字体，不用 Space Mono：它太宽，风格也太强。

## 编辑器主题

### 写作偏好

设置页的“长文写作”提供专注模式、打字机模式、中文排版优化、正文字号、行距、正文宽度、自定义快捷键和阅读 CSS。偏好保存在 `settings.json` 的 `writingPreferences` 组中，与工作区无关。

- 默认值沿用主题：字号 18px、行距 1.7、宽度 65ch；范围分别为 12–36px、1.2–2.4、40–100ch。专注与打字机默认关闭，中文排版优化（`cjkTypography`）默认开启（旧配置缺失该字段或字段损坏时回退为开启，显式 `false` 照常保存），快捷键覆盖和 CSS 默认为空。
- 字号、行距和宽度分别更新 `--reading-font-size`、`--reading-line-height`、`--reading-measure`；模式通过同一 `EditorView` 的 Compartment 更新，不重建视图或清空撤销历史。初始设置尚未读取时只保留修改字段的意图，不以默认值覆盖未知字段；写入失败回到最近已保存的一组，较早失败不会倒退较新意图。
- 中文排版优化属于纯显示排版，绝不改写 `.md` 源码，且只作用于只读阅读面（只读文档对照的 `.nicole-reading-preview` 与 HTML/PDF 导出），不施加于 CodeMirror 的 `.cm-content` 编辑区，以保护 WKWebView 光标命中与中文输入法组合稳定。开启时在预览容器挂载 `data-nicole-cjk-typography="true"`，启用 `text-autospace: normal`、`text-spacing-trim: trim-start` 与上下文 `font-feature-settings: "chws"`（不使用无条件 `"halt"`），并在 `pre`、`code`、`.katex`、`.nicole-math-block` 与 `.nicole-mermaid` 内恢复字面排版（`text-autospace: no-autospace`、`text-spacing-trim: space-all`、`font-feature-settings: normal`）；不支持 CSS Text 4 或无 `chws` 特性的字体自然降级。
- 专注模式淡化当前 Markdown 段落之外的正文；非空选区所在行保持清晰；输入法组合期间跳过行级淡化装饰重建，只映射已有位置，组合结束后再按最新语法刷新。打字机模式只在键盘输入、键盘导航或开启模式后把光标附近滚到中部，组合输入期间不主动滚动；指针点击、双击、拖选与任务框勾选进入“指针暂歇（Glance）”状态不触发居中，直到下一次键盘输入或方向键导航才恢复；滚轮与触摸后暂时让出滚动控制。
- 阅读 CSS（UTF-8 上限 `20 KB`）只作用于带 `data-nicole-reading` 的正文与对照区后代，设置页始终在作用域之外。支持平面的标签/类名/ID/后代规则及文字、颜色、边框、间距属性；禁止 `@import` 等 at-rule、外部 URL、转义、未闭合或跨行引号（`"` / `'`）、嵌套和定位布局属性。无效内容明确显示错误，不应用；“清除 CSS”和“恢复写作偏好默认值”始终位于作用域之外。
- 自定义快捷键支持就地按键录制：点击命令的快捷键按钮进入录制态（因 macOS WKWebView 点击 `<button>` 不移动 DOM 焦点，进入时显式调用 `focus()`；期间暂停窗口全局快捷键和原生撤销/重做加速键），直接按下目标组合键即可保存；按 `Backspace`/`Delete` 清空，按 `Esc` 取消。录制解析（`keyboardEventToKeybinding`）与运行时 `keybinding.ts` 对齐：优先取当前布局的可打印 ASCII `event.key`，仅对 Shift 符号或非 ASCII 输出（如 macOS `Cmd+Alt+B` 产出的 `"∫"`、西里尔布局）回退 `event.code`，并拒绝 IME 组合、单独修饰键、macOS 纯 `Option` 与 Windows/Linux `Ctrl+Alt`。退出录制态监听 `[data-shortcut-row]` 之外的窗口 `pointerdown`/`focusin` 而非按钮 `blur`，避免 WebKit 在点击冲突横幅“替换”前先触发 `relatedTarget === null` 的 `blur` 中断提交；冲突横幅显示期间放行 `Tab`/`Shift+Tab` 及冲突按钮上的原生 `Enter`/`Space`。冲突的可自定义命令在当前行就地提示归属并提供“替换 / 取消”一键解绑并改绑；保留键位与不可自定义冲突不会写入。底层存储仍沿用 CodeMirror 的 `Mod-Alt-b` 规范格式，`Mod` 表示当前平台的主修饰键；设置入口、关闭与切换标签保留默认键位。命令执行、提示、原生菜单（含撤销/重做）和快捷键帮助使用同一覆盖来源；撤销重做的默认值继续取自 `historyKeymap`。

CodeMirror 6 的主题直接使用 `var(--text-primary)` 这类 CSS 变量。切换亮色和暗色时只改 class，不需要重建编辑器配置。

当前实现：

- 主题保存在用户数据目录的 `settings.json` 中，取值为 `system`、`light`、`dark` 或 `background`（跟随背景图），默认 `system`。旧版存在 `localStorage` 的 `nicole-theme` 在启动时迁移到设置，成功后删除旧值，见[设置存储](workspace.md#设置存储)。
- `src/App.vue` 切换 `<html>` 上的 `.dark`。`system` 时监听 `prefers-color-scheme` 的变化并实时切换；明确的 `light`/`dark` 不随系统变化；`background` 时若已设置背景图且存在自动检测极性（`light`/`dark`），按背景图亮度自动选择 Paper（亮色，深字）或 Ink（暗色，浅字），未设置背景图时回退跟随系统。点击底栏 `ThemeToggle` 或在设置页改选 `light`/`dark`/`system` 会显式覆盖 `background`。切换主题、或处于 `background` 主题时更换/清除背景图，都会由 Go 调用 `mygo.Theme.SetSource` 同步原生菜单、右键菜单和对话框外观（`background` 解析为 `ThemeLight`/`ThemeDark`，无图时用 `ThemeSystem`）。
- favicon 使用已解析的亮暗主题，不单独监听系统外观；开始写作页共用一份透明品牌标志，让画布随主题自然透出。图标素材与原生默认图标的接入见[开发：应用图标](../development.md#应用图标)。
- `src/style.css` 在 `@theme` 中覆盖字体变量，在 `:root` 将 `--reading-scale-h1` 至 `--reading-scale-h4` 覆盖为相对 `--reading-font-size` 的比例 `em`（`1.667em / 1.333em / 1.111em / 1em`，默认 18px 下仍对应 30/24/20/18px，调大正文字号时标题同步按比例缩放），在 `@layer base` 统一设置原生 `checkbox`/`radio`/`range` 的 `accent-color: var(--text-accent)`，并定义 `--nicole-syntax-mark`、`--nicole-caret`、`--nicole-selection`、`--nicole-quote-border`、`--nicole-selected-row`、`--nicole-file-tree-hover` 和 `--nicole-primary-*`，缺失的阅读层变量回退到主题包现有变量。编辑区与只读预览/导出统一接入 `--reading-code-font-size`（`0.9375em`）、精排链接下划线（`1px`、`0.18em` 偏移、静止态 50% 混色、`prefers-contrast: more` 回退 `0.12em` 实色；悬停变色仅作用于只读预览）、引用块、分割线、图片 `--radius-control` 圆角、表格令牌与 Callout 首尾行内边距/右侧圆角（`padding-left: 1rem` 与代码块左缘对齐），并在只读预览/导出启用标题 `text-wrap: balance` 与段落 `text-wrap: pretty`。后两组是界面级覆盖，取值和原因见[界面与交互](ui.md#视觉与动效)，这里只保留变量名。`--nicole-selection` 在 Paper 回退到 `--color-lavender-200`（`#ded4ff`），在 `.dark` 下回退到 `--color-lavender-900`（`#3d345d`）；两者都保留 `--reading-selection` 覆盖钩子。Ink 的 `--accent-soft`（`#2c2644`）对代码块背景只有 1.01:1，因此不再作为选区回退。0.4.0 把 `--accent-primary` 定义为只承载 `--accent-contrast` 的填充面，因此编辑器光标和任务框这类独立指示色回退到 `--text-accent`，不随填充色变浅。亮色选区上的 `--text-muted` 为 4.28:1、`--reading-link` 为 4.42:1，低于 4.5:1；用户已确认接受，因为它们分别用于符号和带下划线的链接，且选区是临时状态。
- 字体偏好在 `App.vue` 中应用到 `document.documentElement` 的 `--app-font-sans`、`--app-font-reading` 和 `--app-font-mono` 内联变量；`src/app/settings-display.ts` 生成带既有回退栈的字体族。`--font-mono` 和命令面板等界面的等宽标识不随代码字体变化，`--reading-font-mono` 单独读取 `--app-font-mono`。字体输入在停顿约 350ms 后通过设置写队列合并保存。初始 `Get` 尚未返回时，页面只保留字段级修改意图并即时预览；此时不能把未读取的三个字段按空字符串组成 `SetFonts`。读取成功后，未修改字段使用真实已存值，与用户修改项一起写入；读取失败时不提交含未知字段的整组写入。初始化读取暂时失败后，重新打开设置或再次修改字体会触发一次有界重取，同一时刻最多一个 `Get`；重取期间的新输入最终胜出，重取不重跑工作区/标签页恢复。仍失败时显示明确提示，继续不写未知字段。迟到读取不会覆盖用户当前预览，也不会倒退较新的成功写入基线。
- 任务框变量同样在 `src/style.css` 定义：`--nicole-checkbox-border`、`--nicole-checkbox-bg`、`--nicole-checkbox-checked-border`、`--nicole-checkbox-checked-bg`、`--nicole-checkbox-mark` 和 `--nicole-checkbox-focus`。每个变量写成 `var(--reading-checkbox-*, …)`，主题包 0.7.0 仍未提供 `reading-checkbox-*` 时分别回退到 `--text-muted`、`transparent`、`--text-accent`、`--text-accent`、`--surface-canvas` 和 `--reading-focus`，满足[任务框](ui.md#任务框)的对比度要求。
- `src/editor/theme.ts` 的 `EditorView.theme` 和 `HighlightStyle` 只引用这些变量，不读主题状态，因此切换主题不会触发 `EditorView` 重建；对 `@codemirror/search` 安装了基础主题的 `.cm-searchMatch` 与 `.cm-searchMatch-selected`，`editorTheme` 通过额外前置 `.cm-content` 提升权重，使 Nicole 的语义变量无需 `!important` 即可胜出。
- 选区背景由 CodeMirror 的选择层绘制。基础主题的聚焦规则写成 `&light.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground`，编译后是生成的亮色作用域类加 `.cm-focused` 和三层后代，共五类；`editorTheme` 写出的 `&.cm-editor > .cm-scroller > .cm-selectionLayer .cm-selectionBackground` 本身是四类，编译时再前置生成的作用域类，同为五类。应用主题晚于基础主题挂载，同优先级时后者胜，因此覆盖聚焦和失焦两种状态都不需要 `!important`。`selection.test.ts` 解析实际样式表的层叠，验证亮暗模式下胜出的规则、`--reading-selection` 钩子、`!important` 的缺席，以及 `:root`/`.dark` 的源码顺序和 `@media print` 不会改变结果。
- `internal/app/window_state.go` 的 `BackgroundColor` 直接写 Paper 和 Ink 的 `--surface-canvas` 值，避免窗口创建到页面绘制之间闪出旧底色；主题包调整画布颜色时需要同步。
- 没有引入 `@ayingott/theme/fonts.css`；构建产物只额外包含公式所需的 KaTeX 数学字体。代码高亮、文本只读预览与 Markdown 只读预览共用 `rendering.css` 的 `.tok-*` 类，读取 `--color-syntax-*` 语义变量（`default` 下沿用 `@ayingott/theme` 语法色并在 `style.css` 补全 `--color-syntax-type`，Paper 为 `--color-mint-700`，Ink 为 `--color-sky-300`）。独立色板文件 `src/styles/code-themes.css` 提供 `vitesse`、`github`、`one`、`catppuccin`、`rose-pine`、`tokyo-night`、`monochrome` 7 套内置可选代码高亮主题（另加默认共 8 套），每套均成对定义 `:root[data-code-theme="..."]` 与 `:root.dark[data-code-theme="..."]` 的 9 组 `--color-syntax-*` 变量（`monochrome` 另含 `--color-syntax-keyword-weight: 600`），仅替换前景语法色而不改动代码块背景，自动跟随当前亮暗外观并由 HTML/PDF 导出按 `--color-syntax-*` 前缀自动捕获；`ui-contracts.test.ts` 仅对该色板文件豁免 `P-2` 颜色字面量检查，`style.test.ts` 对每套亮/暗色板的全部语法色在画布与代码块底色上校验 WCAG 2.1 对比度 ≥ 4.5:1。切换代码高亮主题只更新 `<html>` 的 `data-code-theme` 属性，不重建 `EditorView` 或重解析代码。Mermaid 的文字、节点和连接线通过宿主变量跟随亮暗切换，无需重新解析图表。

## 自定义背景图片

应用支持整窗通铺的自定义背景图片，亮色与暗色主题共用同一张图；HTML/PDF 导出不携带应用背景图。

- **导入与资源边界**：用户在设置页“外观 → 背景图片”经 Go 原生文件选择器（`Settings.PickBackgroundImage`）选取单张本地位图（PNG、JPEG、WebP、GIF；不支持 SVG）。Go 端以单次打开加 `io.LimitReader` 读取，拒绝符号链接、非普通文件、超过 32 MiB、非白名单解码格式或解码尺寸超过 `16384×16384` / `50 MP` 的图片。长边超过 `2560px` 时按比例双线性缩放至 `2560px` 以控制空闲内存与纹理开销（JPEG 缩放时按 EXIF `Orientation` 1–8 旋正；全像素检查透明通道，透明图编码为 PNG，不透明图编码为 JPEG 88 质量），未超限图片保留原字节。目标落盘、`settings.json` 更新、旧背景文件清理与原生主题同步均在 `settingsStore` 互斥锁内串行完成；若磁盘背景文件缺失，读取设置时在内存归一化为空而不改写磁盘文件。前端不接触本地路径。
- **读取协议**：通过既有 `nicole-image://localhost/app/background/<file>` 路径由 `internal/app/protocol.go` 提供，严格校验文件名格式与当前 `settings.json` 中的活动文件名，经 `os.OpenRoot` 打开且拒绝符号链接，并沿用 `nosniff`、沙箱 CSP 与禁止顶层导航守卫。
- **自动明暗极性（Auto Polarity）**：导入图片时在 Go 端以至多 `64×64` 均匀网格采样计算 WCAG 2.1 相对亮度（$Y = 0.2126 R_{\text{lin}} + 0.7152 G_{\text{lin}} + 0.0722 B_{\text{lin}}$，半透明像素按中灰 `0.5` 预合成）。平均亮度 $Y \ge 0.179$ 判定为 `light`（Paper 浅底深字），否则判定为 `dark`（Ink 深底浅字），结果写入 `settings.json` 的 `background.detectedTheme`，供主题选为 `background`（跟随背景图）时自动切换。
- **显示调节与界面层次**：`background` 配置支持不透明度（`0.05–1.0`，默认 `0.18`）、显示方式（`cover` 铺满、`contain` 完整显示、`repeat` 平铺，默认 `cover`）和九宫格对齐位置（默认 `center`）。启用背景图时根容器挂载 `data-has-background="true"`，在根背景色 `--surface-canvas` 之上渲染独立背景层，并通过 CSS 变量把编辑区/对照区/固定大纲底色（`--nicole-editor-bg`）与格式工具栏底色（`--nicole-toolbar-bg`）切为 `transparent`、固定侧栏底色（`--nicole-sidebar-bg`）切为 `color-mix(in srgb, var(--surface-panel) 58%, transparent)`、设置页分类导航底色（`--nicole-settings-nav-bg`）切为 `color-mix(in srgb, var(--surface-panel) 42%, transparent)`（设置正文区保持透明以便实时观察背景调节），全程不使用 `backdrop-filter`，也不重建 `EditorView`；窄窗口浮出侧栏（`.sidebar--overlay`）、浮层、对话框、代码块、选中行以及只读 CSV/TSV 预览的吸顶表头（`bg-[var(--surface-subtle)]`）仍保留不透明语义表面以保证可读性。

## 限制

主题包不支持在一个主题里局部套用另一个主题（见[参考](../references/ayingott-theme.md#限制)）。当前正文与对照跟随应用主题，HTML/PDF 导出捕获执行时的主题和阅读尺寸，输出方式见[文档工具](document-tools.md#导出与富文本)。

界面组件优先保持原生语义并借助 `src/style.css` 的 `@layer components` 原语类（`.field-control`、`.surface-popover`、`.icon-button`）统一外观，以守住首屏包体积预算并与既有焦点/IME/Esc 机制协同；只有未来确实需要大量复杂无头交互组件且放宽体积预算时，再按需引入 Reka UI 这类不带样式的组件库（见[参考](../references/ayingott-theme.md#限制)）。

## 待办：补充主题包变量

以下变量建议补充到 `LoTwT/design-system`，属于该仓库的待办，当前 0.7.0 尚未提供：

| 变量 | 用途 |
|---|---|
| `--reading-syntax-mark` | 露出的 `**`、`#` 等 Markdown 符号的颜色。0.7.0 已有 `--color-syntax-*`，但阅读层还没有对应变量。 |
| `--reading-syntax-*` | 代码高亮。 |
| `--reading-caret` | 光标。 |
| `--reading-selection` | 选区。 |
| `--reading-quote-border` | 引用块边框。 |
| `--reading-callout-*` | Callout。 |
| `--reading-table-*` | 表格。 |
