# `@ayingott/theme` 参考

概要：记录 `@ayingott/theme` 0.6.0 提供的内容、与 0.5.0 / 0.4.0 / 0.3.0 的差异和字体文件体积问题，供[主题与字体](../specs/theming.md)引用。

- 包名：`@ayingott/theme`
- 版本：0.6.0
- 仓库：`LoTwT/design-system`
- 主题包事实核对日期：2026-12-26
- Nicole 接入说明更新：2026-12-26

## 提供的内容

0.6.0 是一个纯 CSS 的 Tailwind v4 主题包，没有 JS 运行时。它提供：

- 语义颜色变量：`--surface-*`、`--text-*`、`--accent-*` 等。
- Paper（亮色）和 Ink（`.dark`，暗色）主题。
- 长文阅读层 `--reading-*`：65ch 行宽、1.7 行高、标题字号、链接色、代码背景色。
- 焦点和无障碍工具类（`focus-ring`、`focus-ring-inset`、`focus-ring-on-accent`）。
- 6 档物理动效时长与 5 个 `:root` 语义时长角色（`--motion-duration-feedback/exit/surface/enter/layout`）。

## 0.5.0 → 0.6.0 的变化

- **移除 Neo-Brutalism**：删除 `./brutal.css` 导出、`src/semantic/brutal.css` 与 `src/utilities/pressable.css`；`focus-ring` 移除 `--focus-ring-contrast-shadow`、`focus-ring-inset` 移除 `--focus-ring-inset-offset`/`-shadow`/`-contrast-offset`/`-contrast-shadow`，在 `prefers-contrast: more` 下统一直接使用 `box-shadow: none`。
- **动效时长语义化**：新增 `--duration-relaxed: 340ms` 与 5 个 `:root` 语义时长变量（`--motion-duration-feedback` `120ms`、`--motion-duration-exit` `120ms`、`--motion-duration-surface` `260ms`、`--motion-duration-enter` `340ms`、`--motion-duration-layout` `420ms`）；`--transition-interactive` 引用 `feedback`，`--transition-surface` 引用 `surface`，`--transition-motion` 拆分为透明度走 `surface`、位移走 `enter`，`--animate-pop-in` 改为引用 `enter`。默认入口不注入全局 `prefers-reduced-motion` 策略，由消费方在组件或应用层处理。
- **Paper/Ink 色板、圆角、阴影与阅读层不变**：所有对比度与圆角阶梯沿用 0.5.0。

## 0.4.0 → 0.5.0 的变化

- **圆角阶梯对齐 4px 栅格**：`--radius-md` `0.375rem`→`0.5rem`（8px）、`--radius-lg` `0.5rem`→`0.75rem`（12px）、`--radius-xl` `0.75rem`→`1rem`（16px）、`--radius-2xl` `1rem`→`1.5rem`（24px）；语义圆角 `--radius-card` `0.5rem`→`0.75rem`（12px）、`--radius-control` `0.375rem`→`0.5rem`（8px）；`--radius-sm`（4px）与 `--radius-xs`（2px）不变。
- **边框对比度加强**：Paper 的 `--border-strong` 由 `#85837f` 加深为 `#7a7874`（对 `--surface-panel` 为 3.94:1，对 `--surface-muted` 为 3.37:1）；Ink 的 `--border-default` 透明度由 `0.16` 提高到 `0.22`，`--border-strong` 由 `#7d797b` 提亮为 `#8a8790`（对 `--surface-panel` 为 4.95:1，对 `--surface-muted` 为 3.40:1）。
- **强调焦点环与交互色**：Paper 的 `--focus-ring-on-accent-color` 由 `var(--accent-contrast)` 改为 `var(--color-lavender-950)`；新增 `focus-ring-on-accent` 工具类（内缩 `outline-offset: -4px`）；`--shadow-focus` 改为读取运行时 `--focus-ring-shadow` 并新增 `shadow-focus` 工具类。Ink 的 `--accent-primary-hover` / `--accent-primary-active` 改为 `#7262ad` / `#57498c`，但 `--accent-primary` 仍为 `--color-lavender-700`（对画布 2.98:1）。
- **色板与代码高亮微调**：更新 `--color-lavender-500`、`--color-warning-700`（Paper 警示色更深，对画布 5.65:1）以及 `mint-900`、`sky-50/900`、`amber-900`、`rose-900`；Paper 与 Ink 的 `--color-syntax-*`（`keyword`、`string`、`function`、`number`、`comment`、`operator`）均调整以提升可读性。

## 0.3.0 → 0.4.0 的变化

- **强调色分工**：`--accent-primary` 改为填充面，只承载 `--accent-contrast` 内容；独立指示色（勾选框、进度、选中下划线等）使用 `--text-accent`。Paper 的 `--accent-primary` 从 `lavender-500` 改为 `lavender-300`，`--accent-contrast` 改为 `lavender-900`；Ink 的 `--accent-primary` 改为 `lavender-700`，`--accent-contrast` 改为 `#ffffff`。
- **z-index 顺序**：`--z-popover` 400→1000，`--z-tooltip` 500→1100，`--z-toast` 1000→1200；`--z-overlay` 800 和 `--z-modal` 900 不变。现在 popover 在 modal 之上。
- **颜色**：Ink 从偏紫的暖色 surface 改为中性冷灰；Paper 的 neutral 和 surface 色阶也调了；`--border-strong` 改为不透明色并保证至少 3:1；`--text-muted` 亮暗都变了。Ink 的 `--accent-soft` 从半透明 `rgb(156 143 217 / 0.18)` 改为不透明 `#2c2644`；Nicole 的选区回退处理见下表。
- **交互与阅读状态**：`--accent-primary-hover` / `--accent-primary-active` 在 Paper 改为 `lavender-400` / `lavender-500`，在 Ink 改为 `lavender-800` / `lavender-900`；`--accent-contrast-hover` / `--accent-contrast-active` 在 Paper 改为 `lavender-950`，在 Ink 随 `--accent-contrast` 改为 `#ffffff`。`--reading-link-hover` 在 Paper 改为直接读取 `--color-lavender-800`，不再跟随 `--accent-primary-active`；Ink 仍为 `--color-lavender-200`。Ink 的 `--focus-ring-on-accent-shadow` 从深紫改为 `rgb(199 182 245 / 0.22)`；Paper 不变。
- **代码高亮**：新增 Ink 的 `--color-syntax-*`，Paper 的 syntax 色加深。
- **其他 token**：`--opacity-*` 改为百分比；移除 `--container-xs` 到 `--container-2xl`（Tailwind 默认 container scale 继续可用）；`--ease-emphasized` 曲线改变；新增 `--shadow-2xs` / `--shadow-2xl`，`--shadow-card` / `--shadow-panel` 改为读取运行时变量。
- **字体家族**：内置字体家族名改为 `"Ayingott WenKai"`。Nicole 不引入 `fonts.css`，并在 `src/style.css` 覆盖四个 `--font-*` 变量，因此不受影响。

## 与 Nicole 相关的处理

| 变化 | Nicole 的处理 |
|---|---|
| 圆角阶梯升级（`--radius-card` 12px、`--radius-control` 8px） | 界面按三层圆角分工：容器/浮层用 `--radius-card`（12px），常规控件用 `--radius-control`（8px），≤24px 紧凑图标按钮、小徽标及 8px 内边距浮层内的紧贴控件用 `--radius-sm`（4px）以保持同心，行内代码与搜索高亮用 `--radius-xs`（2px）。 |
| `--accent-primary` 变成填充面（0.6.0 Ink 仍为 `lavender-700`） | Nicole 的主按钮颜色继续由 `--nicole-primary-*` 承载：Paper 沿用 `--accent-primary-*` / `--accent-contrast-*`，Ink 因对画布对比度（2.98:1，对 `--surface-panel` 为 2.81:1）继续使用 `lavender-300` 填充配 `lavender-900` 文字（含编辑器内的表格弹窗应用按钮）。焦点环沿用外部 `focus-ring` 覆盖 `--focus-ring-color`/`--focus-ring-shadow` 为 on-accent token（Paper 读取 `--color-lavender-950`，Ink 读取 `#ffffff` 对画布高对比），不切换为内缩的 `focus-ring-on-accent`（否则 Ink 下白色内描边会落在浅色 `lavender-300` 填充上）。 |
| 移除 `brutal.css` 与 `--focus-ring-contrast-shadow` | Nicole 从未引入 `brutal.css` 或 `pressable`；`src/style.css` 分段控件的 `prefers-contrast: more` 同步简化为 `box-shadow: none`。 |
| 0.6.0 语义动效时长角色（不注入全局 reduced-motion） | Nicole 在 `src/style.css` 的 `:root` 将语义时长收紧为桌面写作工具节奏（`feedback`/`surface`/`exit` 为 `var(--duration-fast)` 120ms，`enter` 为 `var(--duration-normal)` 180ms 用于模态弹窗、宽屏边栏纯 GPU 轻入场与窄窗抽屉收起，`layout` 为 `var(--duration-slow)` 260ms 用于窄窗浮出侧栏抽屉展开；其余浮层与宽屏固定边栏关闭保持瞬时），并将 `@theme` 的 `--default-transition-duration` 映射到 `var(--motion-duration-feedback)`；`@media (prefers-reduced-motion: reduce)` 下将 5 个角色及默认过渡归零并取消所有动效类动画/过渡。 |
| `--border-strong` 作为控件边界角色（≥ 3:1） | Nicole 通过 `@layer components` 的 `.field-control` / `.field-group` 将全站可编辑 `<input>`/`<select>`/`<textarea>`、`WorkspaceSearch` 复合搜索槽与表格编辑器输入框/下拉框统一绑定到 `--nicole-field-border`：Paper 以 `color-mix(in srgb, var(--border-strong) 90%, var(--surface-canvas))` 校准至 3.17:1（对 `--surface-subtle`）以贴合纸面细线感，Ink 沿用 `--border-strong`，悬停时平滑加深到 `--border-strong`；次要按钮和设置页四段式单选控件作为靠填充区分的已批准例外保留 `--border-default`。 |
| 默认选区对比度不足 | `src/style.css` 的 `--nicole-selection` 保留 `--reading-selection` 覆盖钩子，Paper 回退到 `--color-lavender-200`（`#ded4ff`），Ink 回退到 `--color-lavender-900`（`#3d345d`）；Ink 的 `--accent-soft` 与代码背景太接近。具体层叠与对比度见[编辑器主题](../specs/theming.md#编辑器主题)。 |
| Paper 的选中行和文件树悬停对侧栏太淡 | Nicole 用 `--nicole-selected-row`：Paper 为 `lavender-200`，Ink 为 `lavender-900`，文件树、命令面板和 slash 菜单共用；文件树悬停另用 `--nicole-file-tree-hover`：Paper `--surface-muted`，Ink `--surface-subtle`。两者都不改变全局 token。取值见[界面与交互](../specs/ui.md#视觉与动效)。 |
| 任务框的独立指示色 | `--nicole-checkbox-checked-*` 和勾选标记继续回退到 `--text-accent` / `--surface-canvas`，不随 `--accent-primary` 变浅。 |
| popover 高于 overlay 和 modal | 打开命令面板前关闭 popover 层和浮出侧栏；对话框只关闭 slash 菜单和模式菜单，浮出侧栏保持打开并使用 `--z-header` 位于对话框之下。 |
| `--opacity-*` 改为百分比 | Nicole 只用 Tailwind 的 `opacity-0`、`opacity-40`、`opacity-50`、`opacity-100`，不引用主题包的 `--opacity-*` token。 |
| 移除 `--container-xs` 到 `--container-2xl` | Nicole 使用 `max-w-[420px]` 和 Tailwind 默认的 `max-w-50`，不依赖这些 token。 |
| `--ease-emphasized`、`--shadow-2xs/2xl`、运行时 `--shadow-card/panel/focus` | Nicole 只直接使用 `--shadow-lg` 与 `focus-ring`，不受影响。 |
| 更新亮暗 `--color-syntax-*` | 编辑器与只读预览共用 `src/editor/rendering/rendering.css` 的 token 样式，读取主题包 0.6.0 代码高亮变量，回退色同步更新。 |

## 限制

- 不支持在一个主题里局部套用另一个主题。
- V0 版本没有组件。
- 阅读层仍没有 `--reading-caret`、`--reading-selection`、`--reading-checkbox-*`、`--reading-syntax-mark`、`--reading-quote-border` 等变量；Nicole 在 `src/style.css` 保留这些钩子并回退到语义变量，建议清单见[主题与字体](../specs/theming.md#待办补充主题包变量)。

## 字体文件

`fonts.css` 里的霞鹜文楷有两个字重，各约 8MB，而且没做子集化。主题包的 `--font-sans` 又把文楷放在第一位，一旦引入，所有中文界面都会去加载这个字体。0.4.0 把家族名改为 `"Ayingott WenKai"`，避免本地安装的霞鹜文楷替代拉丁正文或代码字体；这不改变文件体积和子集化问题。
