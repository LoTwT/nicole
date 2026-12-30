# 架构

概要：

- 桌面外壳使用 MyGo Web 模式，前端是 Vue 3 + Vite + Tailwind CSS v4，编辑器是 CodeMirror 6。
- `src/editor/` 是纯 TypeScript 模块，不依赖 Vue 和 MyGo；MyGo 调用集中在前端 `src/services/` 和 Go 后端 `internal/app/`。
- 前后端通过 MyGo 的类型化 IPC 通信。
- 渲染的 HTML 必须经过 DOMPurify；文件与协议访问默认限制在当前工作区，工作区外的单个文件需要按文件授权。
- 各功能的具体行为由对应规格定义，本文只记录结构和共享约束。

## 技术选型

| 层 | 选择 |
|---|---|
| 桌面外壳 | MyGo Web 模式，Go 后端。要求 Go 1.27.3 以上；`GOTOOLCHAIN=auto` 会在本机版本较低时自动下载所需工具链。 |
| 界面框架 | Vue 3 + Vite + **Tailwind CSS v4**（通过 `@tailwindcss/vite` 接入）。用户明确要求**不用 UnoCSS**。 |
| 编辑器 | CodeMirror 6 + `@codemirror/lang-markdown`（GFM），自己实现 decorations 和 widgets。 |
| 代码块高亮 | `@codemirror/language-data` 按需懒加载语言目录（经 `src/editor/rendering/code-languages.ts`），并按代码围栏语言名懒加载对应解析器；未知语言保留原文。Markdown 编辑器直接基于 `markdownLanguage` 与 `@lezer/markdown` 的 `parseCode` 组装，不预载嵌入式 HTML/CSS/JS 解析器。 |
| Slash 菜单与补全 | Slash 菜单由 `src/editor/slash.ts` 自定义 CodeMirror 扩展与 `src/components/SlashMenu.vue` 浮层实现；`@codemirror/autocomplete` 用于括号自动配对（`closeBrackets`）和工作区链接补全（`src/editor/link-completion.ts`）。 |
| 公式和图表 | KaTeX、Mermaid，首次实际显示时懒加载；公式字体和 CSS 随 KaTeX 加载，不请求 CDN。 |
| 导出 | markdown-it 加插件；PDF 用 WebView 自带的打印。用一组测试用例保证和编辑时（Lezer 解析）的渲染一致。 |
| 安全 | DOMPurify，见[安全](#安全)。 |
| 文件监听 | Go 端 `Workspace.Watch` 封装 `mygo.WatchFiles`，过滤自写后经 Channel 交给页面，见[工作区与文件](specs/workspace.md#文件监听)。 |
| 搜索 | MVP 阶段 Go 直接扫描文件；以后用 SQLite FTS5 trigram，见[工作区与文件](specs/workspace.md#搜索)。 |
| 测试 | Vitest 测编辑器，`go test` 测后端，MyGo `automation` 插件做端到端测试。 |
| 分发与更新 | GitHub Releases（`LoTwT/nicole`）+ MyGo 签名更新；应用侧用 `updater.Plugin`，见[发布与自动更新](release.md)。 |

MyGo 的接口与版本情况见 [MyGo 参考](references/mygo.md)。

## 进程和模块结构

```text
main.go                   Go 启动入口，仅调用 app.Run()
internal/
  app/                    Go 后端，同属 package app
    app.go                应用信息服务、插件与服务绑定、语言、窗口及启动接线
    workspace*.go         工作区、文件操作、只读预览校验、监听、搜索、模板与引用更新
    atomic_file.go        原子写入、临时文件与目录同步
    background.go         背景图片导入、缩放、EXIF 方向校正与相对亮度极性检测
    settings.go           全局设置存储与服务
    writing_preferences.go  写作偏好的校验与默认值
    single_file.go        单文件授权
    recovery.go           恢复副本与磁盘哈希
    opening_guard.go      文档挂载期毒文档防崩溃循环标记
    tabs.go               标签页布局存储
    assets*.go            图片导入、剪贴板纯文本读取、未引用图片扫描清理与平台文件操作
    export.go             导出目标、PDF 打印与富文本剪贴板
    menu.go               原生菜单
    open_file.go          系统打开文件队列
    protocol.go           图片协议
    single_instance.go    单实例锁与激活
    user_data.go          用户数据目录、损坏备份与 JSON 存储辅助
    window_state.go       窗口选项与状态
    *_test.go             与实现同包的后端测试
src/
  App.vue                 单窗口外壳：装订册布局、多标签文档模型、自动保存、外部变化/恢复横幅与主题
  main.ts                 挂载 Vue
  style.css               Tailwind、主题和字体变量
  styles/                 八套双极性代码高亮主题配色表（code-themes.css）
  assets/                 导出的深浅 favicon 与开始写作页透明品牌标志
  image-url.ts            解析/序列化 Markdown destination 与图片协议地址
  image-insertion.ts      粘贴、拖入图片与编辑器插入凭据的接线
  app/                    界面状态与纯逻辑辅助
    background.ts         背景图配置归一化、协议地址与图层样式映射
    code-themes.ts        代码高亮主题枚举、归一化与显示标签
    command-palette.ts    命令面板模式、文件/标题筛选与最近文件列表
    context-menu.ts       文件树、根目录和标签页右键菜单，快捷键取自注册表
    csv.ts                RFC-4180 CSV/TSV 有界表格解析器
    file-tree.ts          文件树节点、排序、展开与增量合并
    format.ts             共享错误文案提取与字节体积格式化
    line-endings.ts       换行风格检测与写回
    link-navigation.ts    链接地址语义、工作区路径分类与标题锚点
    outline.ts            大纲标题过滤、活动章节与布局阈值
    paths.ts              工作区相对路径解析与可见性守卫、标准相对链接路径计算、URL 段编码、路径拆分与主目录缩写
    platform.ts           平台判断、平台文字与本地化标签
    recent-layout.ts      开始写作页最近文件夹胶囊的均衡分行计算
    recovery.ts           副本计时器与恢复时间格式
    settings-display.ts   字体栈、文件显示名与文件树过滤
    status.ts             保存状态、横幅优先级和标签页圆点
    tabs.ts               标签页模型（含无路径的 settings 类型）、排序、同名区分、关闭问题与后台/引用快照映射
    word-count.ts         字数口径、CJK 统计与恢复副本的字数差
    writing-preferences.ts  写作偏好默认值与归一化、阅读排版范围裁剪、字数阅读统计与 CSS 作用域编译
    frontmatter.ts        YAML 表单草稿与 CST 局部修改
    document-export.ts    安全 HTML、资源内嵌与导出样式快照
    link-references.ts    重命名引用规划（按需动态加载）
    scroll-synchronization.ts  源行/比例双向同步与监听生命周期
    use-crash-recovery.ts 崩溃恢复副本队列、代际失效、扫描与恢复对话框控制器
    use-global-shortcuts.ts  窗口级四段 keydown 捕获/冒泡路由、IME 保护与 Esc 浮层优先级
    use-opening-guard.ts  文档挂载期 OpeningGuard 会话、双帧绘制结算与回退定时器控制器
    use-popovers-and-focus.ts  浮层互斥、模态对话框判定与统一焦点恢复控制器
    use-settings-store.ts 全局设置与写作偏好统一水合、单一顺序写队列（settingsWriteQueue）与 flushPendingWrites()、基线回滚及主题/代码主题/背景/字体状态
    use-tab-saving.ts     标签序列化保存队列、自动保存/保存中计时、IME 延迟与退出刷盘
    use-text-preview.ts   文本与表格只读预览共用的异步读取、取消守卫、全文复制与默认应用打开组合函数
    use-workspace-navigation.ts  工作区异步激活凭据、导航来源新鲜度校验与共享打开交接
    watch-events.ts       监听事件与已打开文档、文件树刷新范围的对应
    workspace-search.ts   搜索结果分组、高亮片段、内容指纹、错误文案与点击定位校验
  commands/               唯一命令注册表与键位系统
    registry.ts           唯一命令注册表与平台有效键位查询
    app.ts                应用、导航、文件树与编辑器历史桥接命令定义
    format.ts             行内、段落与插入格式命令及工具栏语法树状态检测
    search.ts             拼音模糊匹配（懒加载 pinyin-pro）与最近命令排序
    keybinding.ts         CodeMirror 键位格式化与受限物理键回退匹配
    keybinding-settings.ts  统一键位解析、平台绑定解析、快捷键覆盖、冲突与保留键验证
    shortcuts.ts          Esc 帮助常量与从注册表生成设置页生效快捷键分组
    snippets.ts           把当前根的用户模板快照转成普通 CommandDefinition
    types.ts              命令定义、作用域与上下文类型
  components/             界面组件
    dropdown-menu.ts      顶栏与格式工具栏共用的下拉菜单关闭、Esc 与焦点恢复组合函数
    AppSidebar.vue        侧栏外壳、宽度拖动、工作区工具行、搜索入口、底部入口
    FileTree.vue          按需读取的文件树、右键菜单、行内新建与重命名
    FileTreeNode.vue      递归树节点与键盘可见结构
    WorkspaceSearch.vue   侧栏全文搜索的输入、开关、流式结果与匹配高亮
    TopBar.vue            多标签标签栏与排序、模式切换、侧栏与大纲入口
    StatusBar.vue         字数与阅读时间、保存状态与临时提示、侧栏不可见时的主题与设置按钮
    ComparisonPane.vue    安全的只读文档对照、目标选择与链接转交
    AppDialog.vue         模态对话框、焦点陷阱与焦点恢复
    CommandPalette.vue    命令、文件和标题三种模式的命令面板
    FindReplacePanel.vue  正文宿主右上角的查找替换面板
    FormatToolbar.vue     顶栏下方固定格式工具栏、段落与“更多”菜单
    LinkImageEditor.vue   链接与图片编辑弹框、定位与焦点
    SlashMenu.vue         slash 命令浮层的定位、渲染与点击选择
    RecoveryDialog.vue    崩溃恢复列表与三个选择
    UnusedImagesDialog.vue  未引用 assets 图片扫描清单与显式移入废纸篓对话框
    EmptyState.vue        开始写作页与最近文件夹
    FilePreview.vue       非 Markdown 只读预览异步分发壳（按类型路由至图片/文本/表格/占位页）
    PreviewShell.vue      文本与表格只读预览共用的工具栏、元信息、操作按钮与滚动宿主壳层
    ImagePreview.vue      工作区可见图片的只读预览（缩放、平移、底色切换与外部刷新）
    TextPreview.vue       工作区可见文本与代码文件的只读语法高亮预览
    TablePreview.vue      工作区可见 CSV/TSV 文件的只读表格与原文预览
    NoFilePlaceholder.vue 工作区已打开但无活动文件时的占位页
    NonMarkdownPlaceholder.vue  不可预览的非 Markdown 文件占位页（含缺失态与启动器禁用提示）
    SettingsView.vue      全局设置页（分类导航、响应式折叠、外观、文件树、长文写作与受限阅读 CSS、快捷键录制/冲突替换与重置、关于）
    FrontmatterDialog.vue  元数据字段表单、显式应用与取消
    TableDialog.vue       GFM 表格可视化行列、对齐与单元格编辑模态对话框
    Outline.vue           大纲列表、定点跳转与当前章节
    InlineNameInput.vue   行内文件名输入框
    AppIcon.vue           内联 Lucide 1.66.0 图标
    ThemeToggle.vue       侧栏底栏与侧栏不可见时状态栏共用的主题切换按钮
    KeyHint.vue           浅色纯文字的快捷键提示
  editor/                 纯 TypeScript，不依赖 Vue 和 MyGo
    index.ts              createEditor、三种模式、widgets、核心命令、图片插入
    checkbox-focus.ts     任务框聚焦时的键盘、编辑与选区拦截及焦点恢复
    code-block.ts         代码块整块背景层、选区裁剪与可见块收集
    composition-state.ts  块级装饰共享的输入法组合状态桥接
    find.ts               CodeMirror 查询状态、查找/替换控制器、匹配高亮
    frontmatter.ts        纯字符串与按行文档的前置元数据边界扫描
    headings.ts           Lezer 语法树的 ATX/Setext 标题提取，供命令面板与大纲复用
    headings-scanner.ts   大文档语法树未完整覆盖时的按需懒加载轻量按行标题扫描器
    immersive-guard.ts    沉浸模式块首边界、选区保护、分片解析与按键行为
    jump-highlight.ts     大纲跳转与查找定位后的单次目标行 600ms 轻高亮装饰
    keymap.ts             从命令注册表构建 Prec.highest 编辑器键位表
    large-document.ts     大文档字节与超长单行阈值分级评估
    link-editor.ts        链接/图片目标、纯 UI 草稿会话、宿主边界与共用弹框定位
    link-completion.ts    工作区文件候选与标准链接补全
    markdown-context.ts   代码、HTML、前置元数据的公共上下文判断
    paste.ts              智能粘贴（图片误判防护、富文本 HTML 与 TSV 转 Markdown、字面上下文降级）
    scroll.ts             滚动锚点与文档顶部内边距的坐标换算
    slash.ts              slash 菜单的触发、查询状态、筛选、键盘选择与定位计算
    theme.ts              编辑器语法高亮与 CSS 变量主题
    viewport-window.ts    大文档块级装饰的视口缓冲窗口与滚动滞回
    whitespace.ts         标记外首尾 Unicode 空白的统一切分
    wrap.ts               直接键入标记字符时的选区包裹规则
    rendering/            Frontmatter/公式/图表/Callout 语法扩展、懒加载语言目录（`code-languages.ts`）与安全的只读 Markdown 预览
    tables/               GFM 表格网格、源码模型与有界草稿编辑
    writing.ts            专注与打字机模式，不改写文档
    types.ts              对外类型
  services/               MyGo 边界
    mygo.ts               生成的类型化客户端
    backend.ts            应用、工作区、文件操作、设置、标签页、单文件、恢复、挂载保护、导出、引用重命名、资源、原生菜单与打开文件事件的薄封装
    clipboard.ts          复制路径时的剪贴板回退
    watch.ts              工作区文件监听
    search.ts             工作区全文搜索的 Channel 封装
        │
        │ MyGo 类型化 IPC（绑定方法 / Channel / Event）
        ▼
Go（internal/app/，由根目录 main.go 启动）
  Application             版本、平台、Go 版本、外部 HTTP(S) 打开与手动检查更新（当前）
  updater.Plugin          原生更新窗口（mygo/ui）与“检查更新…”菜单（当前）
  Workspace               选择文件夹、列 Markdown、代际绑定写入、用户模板快照、关窗保存（当前）
  File tree / operations  ListDirectory、只读预览校验与文本读取、新建、重命名、废纸篓、默认应用、Finder、图片显示（当前）
  Workspace.Watch         mygo.WatchFiles 的 Channel 封装，过滤自写（当前）
  SingleFileService       工作区外单个 .md 的按文件授权、读写与显示（当前）
  OpenedFiles             系统“打开方式”的路径+offer ID 队列与 app:open-file 信号（当前）
  NativeMenu              页面请求的原生右键菜单，以及页面提供的 macOS 设置与编辑/纯文本粘贴菜单快捷键文本（当前）
  Settings                settings.json、主题与代码高亮主题、背景图片导入与亮度极性检测、最近文件夹、展开状态、侧栏宽度、编辑模式、大纲/工具栏、字体、写作偏好、文件树显示和 slash 模式开关（当前）
  WorkspaceTabs           tabs.json、当前根目录的标签页布局与活动标签（当前）
  Recovery                recovery/ 未保存内容副本、磁盘哈希与单文件恢复授权（当前）
  OpeningGuard            opening.json 文档挂载期防崩溃循环标记（Begin / Complete / TakeInterrupted）（当前）
  Assets                  图片存到 assets/，读剪贴板和原生拖入路径（当前）
  Image protocol          映射当前工作区图片与用户数据目录的活动背景图，并阻止顶层导航（当前；启动时注册）
  Window state            启动时在光标屏幕居中，沿用上次尺寸（当前）
  Workspace.Search        当前工作区 Markdown 的磁盘全文搜索，经 Channel 流式返回（当前）
  DocumentExports         一次性保存授权、原生 PDF 和富文本剪贴板（当前）
  Workspace references    快照预检、批次重命名、引用更新与恢复备份（当前）
```

根目录保留入口、依赖清单、构建配置、变更记录与第三方许可；前端代码放在 `src/`，Go 后端实现、平台变体和对应测试放在 `internal/app/`，构建辅助脚本放在 `scripts/`。`internal/app` 维持一个包，现有工作区、存储与恢复服务继续共享包内状态，外部由 `Run()` 统一装配，避免目录迁移迫使内部接线暴露为公共接口。新增 Go 后端文件沿用这个归属，测试与被测代码相邻。

`main.go` 只调用 `app.Run()`；`internal/app/app.go` 注册插件、绑定服务、注册图片协议、设置菜单和创建窗口。`index.html` 是 Vite 入口，`mygo.config.ts` 描述应用、文件关联、前端构建、生成客户端的位置和输出目录。

## 依赖边界

- `src/editor/` 是纯 TypeScript，不依赖 Vue，也不依赖 MyGo。编辑入口是 `createEditor`；只读呈现由 `src/editor/rendering/preview.ts` 的 `renderMarkdownPreview` 和 `renderInlineMarkdownPreview` 提供，两者返回 Promise HTML，接受图片解析器和可选 AbortSignal。调用方负责过期结果检查和链接导航，不创建第二个可编辑视图。
- MyGo 调用只放在 `src/services/` 和 `internal/app/`，其他前端模块通过 `src/services/` 间接使用后端能力。根目录的 `main.go` 只调用后端启动函数。生成的客户端直接输出到 `src/services/mygo.ts`。
- `internal/app/app.go` 注册 MyGo 的 `updater.Plugin`，绑定工作区、图片、设置、单文件、打开方式和原生菜单服务，注册图片协议并设置应用菜单；文件监听由 `Workspace.Watch` 在页面调用时开始。更新源、版本注入和发布流程见[发布与自动更新](release.md)。
- `src/services/` 是生成的 `mygo.ts` 客户端上的薄封装与类型重导出边界，不承载业务逻辑。`backend.ts` 集中包装 `Application`、`Workspace`、文件树操作、`Settings`、`WorkspaceTabs`、`SingleFileService`、`Recovery`、`OpeningGuard`、`Assets`、`DocumentExports`、`NativeMenu`、`OpenedFiles` 及对应事件，并重导出 `FileEntry`、`AppSettings`、`PreviewFileInfo` 等生成类型；`watch.ts` 和 `search.ts` 分别封装文件监听和全文搜索的 `Channel` 流并重导出 `WorkspaceFileEvent`、`FileWatchPart`、`SearchMatch`、`SearchPart` 等流式类型（`searchWorkspace().result` 仅在 Go 发来 `done` 时 resolve 或出错时 reject，主动 `close()` 后刻意保持 pending 且丢弃迟到消息，调用方不得假设 `close()` 会 settle `result`）；`src/app/` 与 `src/components/` 统一从 `src/services/{backend,watch,search}.ts` 引用后端方法与类型，不直接导入 `src/services/mygo.ts`。`clipboard.ts` 只负责复制界面文字，安全上下文优先走 `navigator.clipboard.writeText`，失败或不可用时回退到隐藏 `textarea` 加 `document.execCommand("copy")`，保证本地非安全上下文开发构建可用。封装不拼接路径，也不缓存文件内容。
- `src/app/` 放不依赖具体 Vue 组件实例的界面状态组合函数与纯逻辑辅助（其中 `use-settings-store.ts`、`use-crash-recovery.ts`、`use-opening-guard.ts`、`use-tab-saving.ts` 与 `use-text-preview.ts` 通过 `src/services/backend.ts`、`src/services/clipboard.ts` 或注入的接口隔离后端，不直接调用 MyGo：`use-opening-guard.ts` 以 `beginOpeningGuard` / `settleOpeningGuard` 协调挂载期 `OpeningGuard.Begin` / `OpeningGuard.Complete` 会话、双动画帧绘制结算与回退定时器；`use-settings-store.ts` 将全局设置与写作偏好的防抖组及即时开关统一收敛到单一顺序写队列 `settingsWriteQueue` 与 `flushPendingWrites()`，而 `writing-preferences.ts` 保持为纯领域默认值、范围裁剪、字数统计与受限 CSS 编译模块；`use-workspace-navigation.ts`、`use-popovers-and-focus.ts` 与 `use-global-shortcuts.ts` 仅协调外壳状态、焦点与全局快捷键），`src/components/` 只负责渲染和交互事件；`App.vue` 负责把这些模块与 `services/` 接起来，不直接调用 MyGo。`src/app/workspace-search.ts` 只处理流式结果的分组、行片段、128 位内容指纹和点击定位校验，`WorkspaceSearch.vue` 只处理输入、开关、渲染和 Channel 会话；`src/app/outline.ts` 基于 CodeMirror `Text` 过滤大纲标题、定位活动章节并给出 840px 布局阈值。
- `src/app/document-export.ts` 负责准备自包含文档，`internal/app/export.go` 只处理原生目标授权、隐藏打印窗口、落盘与剪贴板；`internal/app/workspace_references.go` 在既有根目录授权内固定 generation 并串行执行可恢复的多文件批次。它们的错误、取消和资源限制分别见[文档工具](specs/document-tools.md)与[重命名和引用更新](specs/workspace.md#重命名与引用更新)。
- `src/commands/` 保存唯一命令注册表、格式与插入命令、应用与文件树命令、键位匹配和显示、拼音搜索/最近使用逻辑；只依赖 CodeMirror、`src/app/platform.ts`，以及类型层面的 `src/app/file-tree.ts`，不依赖 Vue 或 MyGo（`setCommandKeybindings` 通过可选的 `onRead` 回调让 Vue 界面层响应式追踪快捷键覆盖，避免 `src/commands/` 引入 Vue）。`src/commands/snippets.ts` 只接收服务层传来的 `id`/`label`/`body` 快照，把用户模板转成同一种 `CommandDefinition` 并负责变量展开；`App.vue` 负责调用 `Workspace.ListSnippets` 和维护当前快照，命令层不接触 MyGo。`src/editor/slash.ts` 负责 slash 触发、查询和菜单状态，`src/components/SlashMenu.vue` 只负责渲染和定位；`src/app/context-menu.ts` 组装右键菜单并从注册表读取快捷键。`src/app/command-palette.ts` 处理面板模式标识、文件与标题排序；`src/editor/headings.ts` 从 Lezer 树提取标题；`src/components/CommandPalette.vue` 和 `src/components/Outline.vue` 只负责渲染和交互。
- 写作偏好与键位通过 `EditorHandle.setWritingPreferences` 和 `refreshKeybindings` 的 Compartment 原地更新；`setReadOnly` 在引用批次内冻结输入与格式快捷键，新挂载视图也必须继承批次只读状态，完成后恢复。
- `createEditor` 的调用形式如下，完整参数与返回类型见 [`src/editor/types.ts`](../src/editor/types.ts)：

  ```ts
  type EditorMode = "live" | "immersive" | "source";

  interface CommandKeyBinding {
    key?: string; // CodeMirror 键位，例如 "Mod-b"
    mac?: string;
    win?: string;
    linux?: string;
  }

  interface CommandTarget {
    readonly state: EditorState;
    dispatch(...specs: TransactionSpec[]): void;
  }

  type CommandScope = "editor" | "app" | "file-tree";

  interface CommandContext {
    view: CommandTarget | null; // 应用和文件树命令不依赖编辑器
    platform: AppPlatform;
    app?: AppCommandActions;    // App.vue 提供的打开、保存、切标签等动作
    fileTree?: FileTreeCommandContext; // 焦点节点与打开、重命名、删除、新建动作
  }

  interface CommandDefinition {
    id: string;
    label: string;
    pinyin?: string;        // 额外拼音和英文别名
    icon?: string;          // 供格式工具栏使用
    group: "inline" | "paragraph" | "block" | "insert" | "app";
    scope: CommandScope;
    glyph?: string;         // slash 菜单 22px 示意
    keys?: readonly CommandKeyBinding[];
    inSlashMenu?: boolean;
    requiresWorkspace?: boolean;
    requiresOpenTab?: boolean;
    requiresActiveMarkdown?: boolean;
    requiresMultipleTabs?: boolean;
    requiresClosedTab?: boolean;
    formatToolbarState?: "visible" | "hidden";
    run: (context: CommandContext) => boolean;
  }

  createEditor({
    parent,        // 挂载的 DOM 元素
    doc,           // 初始 Markdown 文本
    mode,          // 默认 "live"
    platform,      // 命令上下文里的平台，默认按 navigator.platform 推断
    commands,      // 本次编辑器额外的命令；共享注册表始终合并进来
    restore,       // 后台标签页的选区、顶部行、行内偏移和 historyField JSON
    find,          // 恢复全局查找条件，查找面板初始关闭
    writingPreferences, // 专注/打字机模式，通过 Compartment 原地更新
    linkCompletion, // 当前工作区的文件清单、来源路径与稳定 owner 身份
    resolveImage,  // 把图片 URL 解析成可显示地址；返回 null 时保留原文
    onPasteImage,  // 剪贴板里有图片时回调，参数是插入凭据
    onChange,      // 文档变化时回调全文
    onCompositionEnd, // DOM 组合结束时回调；CodeMirror 内部结束或视图销毁时不会回调
    onCompositionStart, // DOM 组合开始时回调
    onSelectionChange, // 选区实际改变后通知工具栏，包括文档变化引起的位置映射
    onEditLinkImage, // 链接/图片编辑会话；null 表示目标已失效
    onEditTable,  // GFM 表格模态编辑会话；null 表示目标已失效
    onOpenLink,   // Mod/Ctrl 点击链接的源码 destination
  }): EditorHandle
  ```

  `EditorHandle` 提供 `view`、`mode`、`search`、`setMode`、`replaceDocument`、`undo`、`redo`、`insertPlainText`、`containsPoint`、`createInsertionTicket`、`insertImages`、`getLayoutSnapshot`、`getRestoreState`、`setWritingPreferences`、`refreshKeybindings`、`setReadOnly`、`focus` 和 `destroy`。`search` 是当前视图的查找替换控制器，暴露查询、计数、导航和替换操作，并随 `destroy` 一起失效。`getLayoutSnapshot` 只读取选区、顶部行号和行内像素偏移供标签布局持久化，不导出全文和撤销历史；`getRestoreState` 额外序列化 `historyField`，后台标签页销毁视图时只保留这份状态和文本。`replaceDocument` 把磁盘上的新文本作为一次差异修改应用，映射选区并把可见区域顶部保持在原行。`undo()` / `redo()` 在输入法组合期间返回 `false`，不执行历史；`insertPlainText(text)` 在非只读且非输入法组合期间将纯文本作为用户输入事务替换进当前选区并滚动到可见位置；`containsPoint(x, y)` 按视口坐标判断落点是否在编辑器内；`createInsertionTicket(x, y)` 按视口坐标创建插入凭据，坐标不在编辑区内时返回 null；`insertImages(ticket, markdown)` 在一个事务里插入文本，因此是一个撤销步。编辑器持续对凭据做位置映射，中文输入法组合期间先排队，组合结束后再插入；多条排队插入逐条处理，前一条插入会映射后一条的位置。`onCompositionStart` 和 `onCompositionEnd` 只转发 DOM 组合事件：应用层用 `onCompositionStart` 清除“组合已失效”标记，用 `onCompositionEnd` 恢复被组合挡下的自动保存计时。CodeMirror 对 Safari dead-key 组合的内部收尾和视图销毁都不会触发回调，应用层需要自行兜底（见[工作区与文件](specs/workspace.md#输入法组合期间)）。`onPasteImage` 只把粘贴事件交给应用层，保存图片和生成 Markdown 由 `src/image-insertion.ts` 经 `src/services/backend.ts` 完成；编辑区不接触 MyGo。三种模式通过同一个 `Compartment` 重配置，`EditorView` 实例不变。编辑器命令的键位由注册表生成，统一通过 `Prec.highest` 注册，组合输入期间返回 `false` 交给输入法。

- 编辑器主题直接读取 CSS 变量；界面切换亮暗时只改 `<html>` 上的 `.dark`，不重建编辑器（见[主题与字体](specs/theming.md#编辑器主题)）。
- 命令注册表只有一份，各入口共用，见 [Slash 命令](specs/slash-commands.md#命令注册表)。`formatCommandShortcut` 把注册表键位转成平台显示文本，悬停提示、`KeyHint`、命令面板、右键菜单和测试都使用这一条路径；`createCommandKeymap` 统一生成编辑器命令的 `Prec.highest` 键位表。`src/commands/keybinding.ts` 先按字符匹配，再用 `w3c-keyname`、`event.code` 和 `keyCode` 做受限的物理键回退（ASCII 字符不按物理字母回退），`App.vue` 在窗口 `keydown` 捕获阶段分发 `scope: "app"` 的命令，让注册表键位先于 CodeMirror 的编辑器键位；`FileTree.vue` 只在文件树有焦点时分发 `scope: "file-tree"` 的命令。`pinyin-pro` 只在第一次打开 slash 菜单或命令面板时动态加载，命令最近使用记录存放在 `localStorage`。格式命令把事务标为 `input.format` 并用 `isolateHistory` 隔离撤销步；slash 执行把删除查询和命令产生的事务合并成一个事务。命令面板执行编辑器命令前恢复打开面板时记录的选区，文件模式的最近文件随 `tabs.json` 保存。
- 查找替换由 `src/editor/find.ts` 管理查询、计数与 CodeMirror 搜索命令，匹配高亮是编辑器扩展；`src/components/FindReplacePanel.vue` 只渲染状态并转发输入、按钮和键盘事件。`App.vue` 把活动编辑器的 `search` 控制器交给面板，切换标签或销毁视图时随编辑器一起清理；命令注册表里的四个查找命令只在编辑器有焦点时执行。CodeMirror 内置查找面板不显示，查找状态仍由 `@codemirror/search` 提供。
- 编辑模式的设计和限制见[编辑模式](specs/editor-modes.md)。

## IPC 用法

- MyGo 提供类型化 IPC：绑定方法、`Channel` 和 `Event`。
- 用 `mygo generate` 生成 TypeScript 客户端，输出路径由 `mygo.config.ts` 的 `bindings` 指定；本项目是 `src/services/mygo.ts`。
- 前端只通过生成的客户端和 `services/` 调用 Go；Go 用 `mygo.Bind` 暴露服务，用 `*mygo.Channel[T]` 推送流，用 `mygo.NewEvent[T]` 发送事件。
- 当前的最小服务是 `Application.Info()`，返回应用版本、操作系统、架构、Go 版本和主目录，用来验证前端与 Go 的调用链，并让界面把主目录写成 `~`。`Application.OpenExternalURL(target)` 只接受 Go 端复核为完整 HTTP(S)、有 host 且无控制字符的地址，再调用 MyGo 的系统外部打开；其他 scheme 和本地路径不经过这个入口。`Application.CheckForUpdates()` 直接调用 `updater.CheckForUpdates()` 唤起原生更新窗口，供设置页“关于”分组与 `app.check-for-updates` 命令共用。
- `Workspace` 提供 `PickFolder`、`OpenFolder`、`OpenDroppedFolder`、`CloseWorkspace`、`ListFiles`、`ListSnippets`、`ReadFile`、`WriteFile` 和 `FinishClose`，以及文件树的 `ListDirectory`、`InspectVisibleFile`、`InspectTreeFile`、`ReadPreviewText`、`CreateFile`、`CreateFolder`、`RenameEntry`、`TrashEntry`、`OpenWithDefaultApp`、`RevealEntry`、`RevealImage`、`Watch`、`Search`、`ReadReferenceSnapshot` 和 `RenameEntryWithReferences`。`InspectVisibleFile` / `InspectTreeFile` / `ReadPreviewText` 使用逐级 `openVerifiedDir` + Unix `O_NONBLOCK` + `Lstat`/`os.SameFile` 校验，不经 `EvalSymlinks` 避免符号链接存在性探针，不放宽 `ReadFile` 的 Markdown 限制。`ListSnippets` 只接收 `generation`，读取当前根固定的 `.nicole/snippets/`，边界和读取安全见[用户模板目录](specs/workspace.md#用户模板目录)。`PickFolder` 只返回用户在原生对话框中选择的路径；`OpenFolder` 只接受该路径、Go 记录的最近文件夹或系统提供的文件的所在文件夹，页面不能凭任意字符串切换根目录。只有“系统提供文件的父目录”这一来源会拒绝根目录、盘符根目录和主目录；用户主动选择、当前根目录和最近列表不受限制。`OpenDroppedFolder` 只接受 Go 发放的文件夹 token，不接收页面路径；token 和启动状态字段的规则见[拖入文件夹](specs/workspace.md#拖入文件夹)与[设置存储](specs/workspace.md#设置存储)。写操作携带打开时返回的 `generation`，路径和文件类型的规则见[工作区与文件](specs/workspace.md#路径守卫)和[写入保证](specs/workspace.md#写入保证)。
- 关窗时 Go 发出携带 `token` 的 `workspace:save-before-close` 事件并阻止关闭；前端保存后调用 `FinishClose(token, saved)`。保存失败时由 Go 弹出确认框，只有用户明确选择放弃才关窗；页面无响应时最多等待 5 秒。
- `Workspace.Watch(generation)` 用 `*mygo.Channel[FileWatchPart]` 流式返回 `ready` 和事件批次；底层是 `mygo.WatchFiles`，在 Go 端过滤 Nicole 自己的写入（见[工作区与文件](specs/workspace.md#忽略-nicole-自己的写入)）。工作区状态本身是可替换的单例，图片协议 handler 在启动时注册、运行时读取同一个状态。
- `SingleFileService` 提供 `AcceptSingleFile(path, offerID)`、`DismissOfferedFile(path, offerID)`、`ReadSingleFile`、`WriteSingleFile`、`RevealSingleFile` 和 `ReleaseSingleFile`；授权按解析后的绝对路径保存，只有 `App.OnOpenFile` 提供的同一 offer（或崩溃恢复复核）才能被接受。每次提供生成独立 offer ID，canonical/alias 共用当前 ID。打开系统文件的父目录是一次性授权：`OpenFolder` 成功后 Go 消耗对应提供项，取消时页面按 ID 调用 `DismissOfferedFile`。`ReleaseSingleFile` 只释放 grant，不消耗待确认的系统 offer。`OpenedFiles` 暂存系统传入的路径和 offer ID；`app:open-file` 只通知“有新文件”，页面收到信号后调用 `TakePendingOpenedFilesWithOffers` 一次取走队列，既覆盖启动时到达的文件，也不会重复交付同一个文件。`app:open-file` 与第二实例激活回调（MyGo 在主线程调用后再经 `OnOpenFile` 交付命令行文件）均定向到主窗口 `mygo.Windows()[0]` 而非当前聚焦窗口，以免失焦时丢失文件管理器传入的文件；该约束要求主窗口先于任何可选更新窗口创建。
- `Recovery` 提供 `Save(copy, generation)`、`List(generation)`、`Delete(id, generation)`、`Discard(ids, generation)` 和 `RestoreSingleFile(id)`。工作区副本只接受当前根和 generation；单文件副本写入时核对 `SingleFileService` 的授权。副本请求可带 `baselineUnconfirmed`，此时 Go 不记录也不沿用磁盘哈希。`List` 由 Go 读磁盘并返回 `diskState`、`text` 和 `diskText`，页面不自行读盘；`changed`/`missing` 的结果是列表时的快照，用户在对话框里做出选择前页面会重新 `List`。格式、上限和恢复规则见[工作区与文件](specs/workspace.md#崩溃恢复)。
- `Settings` 提供 `Get`、`MigrateLegacyTheme`、`SetTheme`、`SetCodeTheme`、`PickBackgroundImage`、`ClearBackgroundImage`、`SetBackground`、`SetEditorMode`、`SetOutlineVisible`、`SetFormatToolbarVisible`、`SetFonts`、`SetWritingPreferences`、`SetShowAllFiles`、`SetHideMarkdownExtension`、`SetSlashEnabled`、`SetSidebarWidth`、`SetExpandedFolders` 和 `RemoveRecentFolder`；最近列表由 `Workspace.open` 和 `Workspace.CloseWorkspace` 写入，页面只能通过 `RemoveRecentFolder` 移除记录；`SetTheme` 以及在 `background` 主题下的背景图导入/清除都会调用 `mygo.Theme.SetSource` 同步原生外观；`SetEditorMode`、`SetCodeTheme` 和 `SetSlashEnabled` 只接受既定枚举值，非法值在写盘前拒绝；`SetOutlineVisible` 保存宽布局的大纲开关，窄布局的临时浮层不写盘。前端 `useSettingsStore` 将字体、背景、写作偏好三个防抖组及所有即时设置写入（含 `SetEditorMode` 与 `SetOutlineVisible`）串行排入同一条 `settingsWriteQueue`，关窗或页面退出前通过单一 `flushPendingWrites()` 统一刷盘。`workspaceClosed` 由 Go 维护，页面只通过 `Get` 读取；语义见[设置存储](specs/workspace.md#设置存储)。
- `WorkspaceTabs` 提供 `Get(root)` 和 `Save(root, tabs, active, recentFiles)`，只接受当前打开的根目录；标签和最近文件路径都是相对路径，只用于显示和恢复，不构成文件授权。格式和限制见[工作区与文件](specs/workspace.md#标签页存储)。
- `NativeMenu.PopupNativeMenu` 在调用窗口的页面坐标显示原生菜单，返回选中项 ID 或空字符串；页面最多传 64 项，ID 唯一。`NativeMenu.SetSettingsAccelerator` 只把页面从命令注册表格式化的快捷键文本写到 macOS 应用菜单的“设置”项；该菜单项仍通过页面事件执行 `app.settings`，Go 不保存键位表。`SetEditAccelerators(undo, redo)` 与 `SetPastePlainAccelerator(accelerator)` 同步原生撤销、重做和“粘贴并匹配样式”菜单项的生效键位，空值只停用该加速键（录制快捷键期间暂停以免原生菜单抢键）。正文的 WebView 右键菜单由 `Page.OnContextMenu` 裁剪，见[安全](#安全)。
- 搜索通过 `Workspace.Search(request)` 和 `*mygo.Channel[SearchPart]` 流式返回匹配行与最终汇总；请求只带 generation、查询和两个选项，不带路径。扫描范围、上限、取消和 UTF-16 位置协议见[工作区与文件](specs/workspace.md#搜索)。
- `Assets` 提供 `PasteImage(docPath, generation)`、`ImportImages(docPath, generation, dropToken)`、`ReadClipboardText()`（由 Go 端直接读纯文本剪贴板，避免触发 WebView 剪贴板权限弹窗）、`ScanUnusedImages(generation, unsavedOverrides)` 和 `TrashUnusedImages(paths, generation)`。粘贴时页面先排除同时含富文本/正文与预览 PNG 的剪贴板，仅在真实图片或文件管理器复制图片时走 `PasteImage`；Go 端先读剪贴板里的本地文件列表；列表非空时只导入其中的图片，没有图片就返回“剪贴板没有图片”，只有列表为空时才读 PNG 位图；拖入时 Go 从 `Window.OnFileDrop` 保存的路径中按一次性 token 取文件。同一个原生 drop 还可能带文件夹 token，页面用它调用 `Workspace.OpenDroppedFolder`。页面不接触路径，图片字节也不经过 IPC；token 规则见[拖入文件夹](specs/workspace.md#拖入文件夹)。未引用图片清理只能由用户显式触发，扫描对每篇 Markdown 叠加原始、HTML 实体解码、反斜杠转义解码与百分号编码/解码视图以匹配 Nicole 及标准写法，遇不可读或超限文档时 fail closed；确认后移入系统废纸篓并返回 `{trashed, failed}` 以便部分失败时保留剩余项重试。
- `OpeningGuard` 提供 `Begin(kind, root, path)`（返回单调递增 token）、`Complete(token)`（`token == 0` 用于正常退出强制清理，正数只清除匹配 token，防止旧文档延迟回调清掉新文档保护）和 `TakeInterrupted()`（前端由 `src/services/backend.ts` 的 `beginOpeningGuard` / `completeOpeningGuard` / `takeInterruptedOpening` 封装，并由 `src/app/use-opening-guard.ts` 的 `beginOpeningGuard` / `settleOpeningGuard` 会话控制器统一管理帧后结算与超时回退），在 `PathUserData/opening.json` 记录当前正在挂载的工作区文档并在首帧渲染后（含回退定时器）、切换或关闭时清除；若上次进程在挂载期间异常退出，下次启动跳过自动激活该标签并提示，避免毒文档导致启动崩溃循环。
- `src/services/backend.ts` 封装 `Assets.PasteImage`、`Assets.ImportImages` 和 `assets:file-drop`。DOM 拖放事件本身没有路径，只用于阻止浏览器默认行为；页面通过 `assets:file-drop` 从 Go 拿到一次性 token 和落点坐标，用 `EditorHandle.containsPoint` 确认在编辑区内后才创建插入凭据。绝对路径只保存在 Go，页面不记录拖放计数。
- `DocumentExports` 提供 `Pick`、`SaveHTML`、`SavePDF`、`Cancel` 和 `CopyRichText`，由 `src/services/backend.ts` 封装。目标 token、取消、资源边界和原生打印方式见[文档工具](specs/document-tools.md#导出与富文本)；重命名引用批次的快照与执行接口见[工作区与文件](specs/workspace.md#重命名与引用更新)。

各接口的具体语义、错误传播和背压行为见 [MyGo 参考](references/mygo.md#绑定与-ipc)。

## 安全

根据 MyGo 的[页面信任模型](references/mygo.md#页面信任模型)，从自定义协议加载的页面是受信任的，可以直接调用 Go 方法。Markdown 里的原始 HTML 如果直接渲染，就能调用这些方法去读写文件。

因此：

- 渲染出来的 HTML 一律先经过 DOMPurify 清洗；预览 HTML、内联 SVG 与受限阅读 CSS 在检测 `url(...)`、`image-set(...)`、`@import` 等外部资源原语时，同时核对空白替换与零宽剥离注释两种归一化结果，阻断借 `red/**/url(...)`、`0/**/image-set(...)` 等注释切分词法绕过外部资源拦截。
- 沙箱 iframe 可能会额外起进程，尽量不用。
- Go 的文件服务限制见[工作区与文件](specs/workspace.md#路径守卫)。工作区内的读取、写入和文件操作都以 `os.OpenRoot` 的根为边界，并在操作前用 `filepath.EvalSymlinks` 确认目标仍在工作区内；文件树操作不能借 `..`、绝对路径、盘符路径或符号链接越出根目录。
- 全文搜索只接受 generation、查询和两个选项，没有路径或根目录参数；Go 用 `os.Root` 扫描当前根，打开文件时逐级核对目录和文件身份，跳过枚举后变成符号链接或非普通文件的条目，并跳过隐藏目录和 `node_modules`。返回的行片段有长度上限，完整行、结束行和匹配只发送固定长度指纹。切换工作区后旧搜索按 generation 停止，页面也不能把单文件授权当成搜索范围。见[搜索](specs/workspace.md#搜索)。
- 工作区外的文件采用按文件授权：`SingleFileService` 只保存通过 `App.OnOpenFile` 提供并在页面确认后的解析绝对路径（以及崩溃恢复复核通过的曾授权路径）。读写只接受完全相同的路径，列出目录、访问同目录其他文件、相对路径和目录本身都拒绝；授权不跨重启保存，关闭标签页时释放。见[单文件标签页](specs/workspace.md#单文件标签页)。
- **单文件授权经崩溃恢复延续的代价**：`Recovery` 目录里可能出现用户上次已授权的单文件路径。恢复时 Go 先核对路径：必须仍是普通 `.md` 文件、没有变成符号链接、父路径未改变，文件不存在时仍允许授权以便原路径重建；通过后才授权一次。对话框选择由页面保证；Go 只保证副本 id 存在于 `recovery` 目录、路径曾被授权、每条只能恢复一次。`List` 会把曾授权路径的 `diskText` 返回给页面。因此副本最多让一条曾授权路径跨重启延续一次；如果攻击者已经能写 `recovery/` 目录或界面数据目录，本地文件的机密性和完整性已不受这层边界保护。见[崩溃恢复](specs/workspace.md#崩溃恢复)。
- 文件树的“用默认应用打开”在 Go 端按白名单分类：图片、PDF、纯文本和常见办公文档可直接打开；已知启动器类型（PATHEXT、macOS 脚本/快捷方式、Linux `.desktop` 等）直接拒绝；其他类型和 Unix 可执行文件必须先经过 Go 弹出的原生确认框，页面无法绕过。详见[文件操作](specs/workspace.md#打开方式的安全规则)。
- 链接打开先经过 `src/app/link-navigation.ts` 的只读分类，不把任意地址直接交给系统或文件接口。HTTP(S) 只走 `Application.OpenExternalURL` 的 Go URL 校验和 `Shell.OpenExternal`；工作区 Markdown 相对/根相对路径归一后进入原有 `ReadFile` 根、隐藏目录、`node_modules`、普通文件和符号链接守卫，已授权且同物理路径的单文件标签只复用内存、不重新授权；工作区可见目录内的非 Markdown 本地文件经词法可见守卫与 `InspectVisibleFile` 校验后在应用内打开对应只读预览标签或占位页（不在正文直拉外部程序，不存在、目录或符号链接仅提示且不建空标签）；单文件标签页不获得任何相对文件读取或打开授权。路径/fragment 各只做一次 URI 解码，Markdown 转义和字符引用在分类前单遍解释，且只有完整命名引用会解码；标题锚点未完整解析时不当作缺失。见[链接导航](specs/workspace.md#链接导航)。
- 系统“打开方式”传入的路径先记为带独立 offer ID 的“已提供”，不会自动授权；`AcceptSingleFile` 只接受路径和当前 offer ID 都匹配的提供项，页面不能凭任意字符串自行授权，旧确认也不能消费后来到达的新 offer。打开父目录是一次性授权，成功打开后由 Go 消耗，取消或失败后由页面按 ID 调用 `DismissOfferedFile` 消耗；当授权来源只是系统文件时，根目录、盘符根目录和主目录在前后端都拒绝。`app:open-file` 只是“有新文件”的信号，页面收到后调用 `TakePendingOpenedFilesWithOffers` 清空队列，避免事件与启动时读取重复交付。
- 原生右键菜单只接收菜单项 ID、文字、快捷键、禁用状态和页面坐标，不接收命令或文件内容；菜单项由 Go 组装，选择结果只把 ID 返回页面。正文与图片预览的 WebView 右键菜单删除“重新载入”“后退”“前进”、“打开链接”“在新窗口打开链接”“下载链接”以及“在新窗口打开图像”“下载图像”“拷贝图像地址”（保留原生“拷贝链接”与“拷贝图像”），非开发构建还删除“检查元素”。
- 文件关联只让系统把 `.md` 路径交给 `App.OnOpenFile`；在用户于页面确认“只打开这个文件”之前，Go 不读写该文件。
- 设置存储、标签页布局、单文件授权和恢复副本都只使用 Go 的文件接口；测试和开发构建通过 `NICOLE_USER_DATA_DIR` 指向临时目录，避免修改用户正在使用的数据（见[开发](development.md#数据隔离)）。标签页布局只接受当前根目录，路径只用于显示和恢复，不能授权访问文件。应用启动时请求单实例锁；不同的 `NICOLE_USER_DATA_DIR` 使用独立的锁命名空间，因此隔离的测试/开发实例不会被误转交给安装版。
- 图片协议只映射当前工作区，handler 在启动时注册，运行时读取可替换的工作区状态。
- 图片协议的 URL 带 `generation`，切换文件夹后旧请求返回 404，不会读到新工作区里的同名文件。
- 拖入路径只从 `Window.OnFileDrop` 进入 Go；页面只能提交一次性 token，不能指定任意路径。路径筛选、过期和一次性规则见[拖入文件夹](specs/workspace.md#拖入文件夹)。
- 工作区可以在运行时关闭。`CloseWorkspace` 清空根并递增 `generation`，依赖根目录的服务返回“没有打开工作区”或 404，内存中的磁盘哈希被清除；`WorkspaceTabs` 和 `Recovery` 不再读写该根的记录，页面不能借关闭后的旧 `generation` 访问原目录。见[工作区与文件](specs/workspace.md#没有打开的根目录)。
- 协议只接受 `.png`、`.jpg`、`.jpeg`、`.gif`、`.webp`、`.svg`，只接受 GET 和 HEAD；路径经过与文件读写相同的检查并用 `os.Root` 打开，越界、隐藏目录、`node_modules`、符号链接逃逸和目录都返回 404。
- 响应显式设置 `Content-Type`、`X-Content-Type-Options: nosniff` 和 `Cache-Control: private, no-cache`，不会把伪装成图片的 HTML 当页面执行；URL 中的 `generation` 保证切换工作区不命中旧目录缓存，同时允许对原地修改的图片重新校验生效。
- **顶层导航与宿主信任边界**：MyGo 默认把自定义协议、`file:` 和 `about:` 页面当作可调用 Go 方法的受信任页面。主窗口通过 `OnWillNavigate` 只放行应用自身前端源 `mygo://localhost`（开发模式下额外放行当前 Vite `devUrl` 源），取消 `nicole-image:`、`file:`、`about:`、`data:`、`blob:` 与外部 `http(s):` 等其余顶层导航，并通过 `SetWindowOpenHandler` 拒绝打开新窗口，既防止本地文件或图片协议借导航取得 Go IPC 权限，也避免拖拽或原生链接动作在未触发 `OnClose` 保存前卸载页面。PDF 导出的隐藏打印窗口同时启用临时会话与 `PageOptions.Untrusted`（并锁定 `about:blank`、拒绝新窗口），使 `about:blank` 打印页不能调用 Go IPC 或接收广播事件，宿主自身的 `EvalContext` 与 `PrintToPDF` 仍正常工作；导出保存对话框以 `CallerWindow(ctx)` 绑定发起窗口。
- **SVG**：SVG 可能内嵌脚本。页面只用 `<img>` 加载图片；导入时去掉 BOM、XML 声明（禁止在 `?>` 前出现 `>` 以防 HTML5 提前闭合处理指令）、合法 XML 注释（拒绝 `<!-->`、`<!--->`、`--!>` 及内部含 `--` 的多义注释）和 DOCTYPE（内部子集仅允许单双引号字面量且深度有界）后要求第一个元素是 `<svg`。协议响应同时设置 `Content-Security-Policy: default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; sandbox`，即使直接访问 SVG，脚本也不会执行，外部资源和内嵌对象也不会加载。因此允许显示工作区里的 SVG，但禁止它成为可执行页面。

## 主要风险

| 风险 | 应对 |
|---|---|
| 中文输入法在 macOS WKWebView 里的表现 | 技术验证第一周就测；拼音输入过程中不能重建当前行的渲染，见[中文输入法](specs/editor-modes.md#中文输入法)。 |
| MyGo 的 API 可能变化 | MyGo 处于 1.0 beta 预发布阶段（当前锁定 1.0.0-beta.15，beta 间仍可能有破坏性调整，见[参考](references/mygo.md)）；锁定版本，并把所有调用集中在 `src/services/` 和 `internal/app/`。 |
| 沉浸模式的边界情况多 | 先把实时预览做好，再逐步补齐沉浸模式，见[编辑模式](specs/editor-modes.md)。 |
| Linux 的 WebKitGTK 能力较弱 | 平台优先级排在最后，见[平台优先级](specs/product.md#平台优先级)。 |
