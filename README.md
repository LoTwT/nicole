<p align="center">
  <img src="src/assets/brand-mark.png" width="96" height="96" alt="Nicole 图标" />
</p>

<h1 align="center">Nicole</h1>

<p align="center">
  面向个人文章和文档的轻量桌面 Markdown 编辑器<br />
  macOS · Windows · Linux
</p>

<p align="center">
  <a href="https://github.com/LoTwT/nicole/releases">下载与版本记录</a> · <a href="docs/index.md">文档索引</a>
</p>

文件保持普通 `.md` 源码，可以继续用 Git 管理，也可以交给其他编辑器打开。

基于 MyGo、Vue 3 和 CodeMirror 6，界面运行在系统 WebView 中。

## 下载

打开[最新正式版](https://github.com/LoTwT/nicole/releases/latest)，在说明顶部的“下载安装”表中选择系统：macOS（13+）下载 DMG（Apple Silicon / Intel 通用），Windows x64 下载 EXE，Debian 13+ / Ubuntu 24.04+ x64（GTK 4.14+ / WebKitGTK 6.0）下载 DEB。其他满足 GTK 4.14+ 与 WebKitGTK 6.0 的 Linux 发行版可查看同一区域的 tar.gz 安装版。

## 当前能力

下面介绍当前源码中的功能，已发布安装包的功能以对应版本说明为准。

- 实时预览（支持行内元素级源码显露）、沉浸和源码三种编辑模式，支持 Slash 命令、格式快捷键和可选工具栏。
- 文件夹工作区、多标签、文件树和工作区外单个 Markdown 文件；自动保存、崩溃恢复与大文档分级源码保护。
- 命令面板（支持文件、命令与标题切换，拼音筛选及中文/全角前缀）、查找替换，以及工作区全文搜索、链接补全与重命名引用更新。
- 大纲面板（宽屏固定列与窄窗浮层），支持活动章节追踪、定点跳转与大文档延迟解析。
- 工作区内非 Markdown 文件的应用内只读预览（图片缩放平移与底色切换、文本/代码语法高亮、CSV/TSV 表格预览）。
- GFM 表格可视编辑、代码语言高亮、KaTeX 公式、Mermaid 图、可折叠 Callout 和 Frontmatter 表单。
- 智能剪贴板粘贴（富文本 HTML / 表格 TSV 转 Markdown、纯文本粘贴）与图片粘贴/拖入（保存到工作区 `assets/` 并插入相对路径），支持扫描并清理未引用图片。
- 专注和打字机模式、字数与阅读时间、标签排序、只读文档对照及同步滚动。
- 亮暗主题、整窗自定义背景图片（支持自动明暗极性）、多套代码高亮主题、字体和阅读尺寸、原地快捷键录制与自定义、受限正文 CSS，以及只读对照预览与导出的纯显示中文排版优化（不改写源码）。
- 导出自包含 HTML、PDF，或复制为富文本。

功能边界见[产品范围](docs/specs/product.md)、[编辑模式](docs/specs/editor-modes.md)与[文档工具](docs/specs/document-tools.md)。

## 开发

先按[环境要求](docs/development.md#环境要求)安装 Go、Bun 和所在平台所需的 WebView 依赖。MyGo CLI 随项目依赖安装。

以下命令使用 Bash 或 Zsh 语法：

```sh
git clone https://github.com/LoTwT/nicole.git
cd nicole
bun install --frozen-lockfile
GOTOOLCHAIN=auto bun run dev
```

这会生成前端调用接口，启动 Vite 和原生开发应用。前端修改走热更新，Go 代码修改后自动重新构建。环境配置、数据隔离和客户端生成的细节见[开发指南](docs/development.md)。

### 本地构建

构建关闭自动更新的本地测试包：

```sh
NICOLE_DISABLE_UPDATES=1 GOTOOLCHAIN=auto bun run build
```

产物放在 `build/<os>-<arch>/`，比如 Apple Silicon 上的应用位于 `build/darwin-arm64/Nicole.app`。默认构建当前平台，跨平台打包、签名和正式发布见[开发指南](docs/development.md#构建)及[发布说明](docs/release.md)。

### 检查

在项目根目录运行：

```sh
bun run typecheck
bun run test
gofmt -l .
GOTOOLCHAIN=auto go vet ./...
GOTOOLCHAIN=auto go test ./...
```

完整检查范围见[测试与检查](docs/development.md#测试与检查)。

## 文档

- [文档索引](docs/index.md)：按阅读场景查找规格和参考资料。
- [产品定位与范围](docs/specs/product.md)：功能分期和已定决策。
- [架构](docs/architecture.md)：技术选型、目录结构、模块边界和 IPC。
- [界面与交互](docs/specs/ui.md)：布局、命令、快捷键和设置。
- [文档工具](docs/specs/document-tools.md)：Frontmatter、导出和富文本复制。

第三方软件与图标的声明见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) 和 [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md)。
