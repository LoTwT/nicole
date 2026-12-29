# 开发

概要：

- 环境要求、依赖安装和常用命令。
- 开发时由 `mygo dev` 同时运行 Vite 和桌面应用，前端改动走 Vite 热更新。
- 构建产物在 `build/<os>-<arch>/`；发布与自动更新见[发布与自动更新](release.md)。

## 环境要求

| 工具 | 要求 | 说明 |
|---|---|---|
| Go | 1.27.3 以上 | `go.mod` 要求 1.27.3；本机版本较低时用 `GOTOOLCHAIN=auto` 自动下载。 |
| Bun | 1.4.4 | 管理前端依赖并运行 Vite、Vitest。 |
| MyGo | 1.0.0-beta.15 | 由 `go.mod` 的 `github.com/egoist/mygo` 和 `package.json` 的 `mygo-cli` / `mygo-runtime` 精确锁定为 `1.0.0-beta.15`。 |
| Xcode（macOS 可选） | Xcode 26+（完整 `Xcode.app`） | 仅 macOS 编译 Liquid Glass 图标（`assets/icons/AppIcon.icon` → `Assets.car` 与回退 `.icns`）需要 `xcrun actool`；仅有 Command Line Tools 时 `mygo` 会告警并回退普通 `.icns`，不影响本地开发，但打包与发布 CI 会强制校验 `Assets.car`。 |
| WebView | 系统自带 | macOS 13+ 使用 WKWebView；Windows 10/11 需要 WebView2 Runtime；Linux 需要 GTK 4.14+ 和 WebKitGTK 6.0。 |

`bunx mygo doctor` 可以检查开发机是否满足要求。

## 安装依赖

```sh
bun install
```

TypeScript 使用 6.0.x（当前 `^6.0.3`）。MyGo 模板默认安装 TypeScript 7，但 `vue-tsc` 3.3.14 通过 `require.resolve('typescript/lib/tsc')` 启动 `tsc`；TypeScript 7 的 `package.json` `exports` 不再导出该子路径，`bun run typecheck` 会以 `ERR_PACKAGE_PATH_NOT_EXPORTED` 失败（2026-11-14 实测）。在 `vue-tsc` 支持 TypeScript 7 前保留 6.0.x，不要为追版本移除 `vue-tsc`。

jsdom 固定在 30.1.x（当前 `^30.1.3`）。31.0.1 的 `requestAnimationFrame` 与现有 fake timers 测试交互时，`App.tabs.test.ts` 的“restores the scroll position of a background tab”在整文件运行时会一直等待动画帧并超时；单独运行该用例仍通过。升级 jsdom 大版本前先运行完整 Vitest。

`@codemirror/view` 精确锁定在 `6.43.15`。`6.44.0` 起，CodeMirror 在 `keydown` 和 `beforeinput` 收到 `event.isComposing === false` 时会立即结束组合状态，不再排除单独修饰键（`Shift`、`Meta` 等）和 `keyCode === 229`，且早于 Safari dead-key 的 20ms 收尾逻辑执行；这会导致 `src/App.*.test.ts`、`Outline.test.ts`、`format.test.ts` 和 `immersive.test.ts` 中的 7 个 IME 组合测试失败，并可能影响真实 WKWebView 下组合期间按修饰键时的自动保存与快捷键保护（2026-11-30 实测）。升级到 `6.44.x` 前需结合真实 WKWebView + 中文输入法实测并核对相关 IME 处理与测试。

根目录 `main.go` 只调用后端的 `app.Run()`；Go 后端及其测试放在 `internal/app/`，前端放在 `src/`，目录职责见[架构](architecture.md#进程和模块结构)。MyGo 仍以根目录的主包构建入口，并自动跟踪它导入的本地 Go 包；在项目根目录运行原有开发、构建与检查命令即可。

MyGo 生成的 TypeScript 客户端放在 `src/services/mygo.ts`，由 `mygo.config.ts` 的 `bindings` 指定。修改 Go 服务后重新生成：

```sh
GOTOOLCHAIN=auto bun run generate
```

`mygo dev` 和 `mygo build` 也会自动生成客户端。

## 开发

```sh
GOTOOLCHAIN=auto bun run dev
```

这个命令等价于 `mygo dev`：

1. 生成 TypeScript 客户端。
2. 启动 `devCommand`，也就是 Vite 开发服务器（默认 `http://localhost:5173`）。
3. 构建并启动 `Nicole Dev`。macOS 上是 `.mygo/dev/darwin-<arch>/Nicole Dev.app`（本机为 `darwin-arm64`），identifier 为 `me.eruoo.nicole.dev`，与安装版的数据隔离。
4. 修改 `src/` 下的前端文件时由 Vite 热更新页面；修改 Go 代码、`mygo.config.ts`、图标或资源时重新构建并重启应用。编译失败会保留上一个可运行的版本。

在终端里按 `r` 重新构建并重启，按 `q` 退出。只调试前端、且已经单独运行 Vite 时，可以给 `mygo dev` 加 `-skip-dev-command`。`vite.config.ts` 固定 `port: 5173` 且开启 `strictPort: true`（与 `mygo.config.ts` 的 `devUrl` 对齐，避免端口被占时静默换端口），并通过 `server.watch.ignored` 排除 `**/.mygo/**` 与 `**/build/**`，避免开发版或打包产物写入触发 Vite 无效刷新。

新增静态素材时，先生成或复制文件，再修改组件里的 `import`。如果素材尚未落盘就触发 Vite 热更新，导入会失败，已经打开的原生窗口可能保留旧组件；素材补齐后应按 `r` 重启开发窗口，并核对该窗口的实际画面。新浏览器页面加载成功不代表旧窗口已恢复。

只运行 `bun run dev:web` 也能打开 Vite 页面，但没有 Go 后端，界面底部会显示“Go 服务未连接”。

## 构建

```sh
GOTOOLCHAIN=auto bun run build
```

`mygo build` 会先执行 `buildCommand`（类型检查加 Vite 构建），再把前端嵌入 Go 程序，输出到：

```text
build/darwin-arm64/Nicole.app
```

默认还会生成 dmg；只验证 `.app` 时可以跳过：

```sh
GOTOOLCHAIN=auto bun run build -- -skip-dmg
```

应用名、identifier 和版本在 `mygo.config.ts` 中维护。`mygo build` 默认只构建本机平台；三个目标可以一次交叉构建：

```sh
GOTOOLCHAIN=auto bun run build -- -platform darwin/universal,windows/amd64,linux/amd64
```

macOS 的签名、通用二进制合成和 DMG 需要 macOS；Windows 安装包需要 `makensis`（本机没有时只跳过安装包并告警，产物仍有 EXE），Linux 的 `.deb` 和 `.tar.gz` 不需要额外工具。MyGo 0.9 起默认还生成 RPM 和 PKGBUILD，`mygo.config.ts` 的 `linux.formats: ["deb"]` 保持项目原有的 Debian 包产物集。发布构建由标签触发，见[发布与自动更新](release.md)。

## 应用图标

定稿形象、深浅配色与原图见[产品定位：宣传语与图标](specs/product.md#宣传语与图标)。原图与生成提示词保存在 `assets/icons/`，不放进会整体随包复制的 `resources/`。

修改原图后，在项目根目录重新导出并一起提交产物：

```sh
GOTOOLCHAIN=auto bun run icons
```

`scripts/generate-icons.go` 只使用 Go 标准库，所有处理均为确定性像素变换且按预乘透明度执行两遍可分离 Lanczos-3 重采样；相同字节内容不重写，并在写入 `.icon` 目录时清理预期清单之外的陈旧图层文件，避免触碰 mtime 触发 `mygo dev` 不必要的原生重编译与重启：

- **深浅带底板原图**：分别按 `icon-dark.png` 与 `icon-light.png` 各自的底板几何中心采样干净内区（避免 AI 生成圆角底板不对称、尺寸超界以及跨图借遮罩产生灰边），统一施加两项局部微调（抚平尾羽末端微翘小钩、按预乘透明柔化光核左侧偏硬椭圆边），将底板平滑重绘为深色 D1（`#271C5C → #110B2E`）或浅色 L1（`#F0F2FA → #D4D8EA`）垂直渐变，再以 8×8 超采样连续曲率 Apple Squircle 遮罩按平台目标占比输出；浅色版在保护顶部与左侧发光亮边（`luma > 0.78`）的前提下温和提纯中调琥珀并压低外圈淡橙晕边。
- **macOS Liquid Glass 分层图标（`.icon`）**：固定采用始终深色路线（LG-A：Default 为 D1 `#271C5C → #110B2E`，Dark 为压深版 `#1C1444 → #0B0720`），避免浅色玻璃在细飘带外产生冷灰折射描边，并保证 `actool` 为 macOS 13–15 生成的回退 `.icns` 也与跨平台深色品牌形象一致。`AppIcon.icon` 由三层构成：底层纯琥珀暖光晕（`aura.png`，关闭玻璃高光）、中层满亮仙灵前景（`seelie.png`，缩放 `0.835`，中性柔和阴影）、顶层对齐光核中心的柔光提亮层（`core-glow.png`，关闭玻璃高光）。
- **透明品牌标志**：保留 `brand-mark.png` 原图平滑抗锯齿边缘，清除外围低 alpha 噪点（`A <= 24`）并将主体不透明平台归一至 `255`，对左下斗篷尖角做纯暖琥珀线性淡出、按光学重心平衡留白、应用同样的尾尖与光核微调，并对高调外缘做暖琥珀压实以兼顾 Paper 亮底与 Ink 深底。
- **开发版变体**：在右下角绘制按底板比例缩放且避开满幅 Squircle 切角的独立不透明矢量抗锯齿 `DEV` 胶囊角标，方便双开 `Nicole` 与 `Nicole Dev` 时区分。

它生成：

| 文件 | 尺寸与底板占比 | 用途 |
|---|---|---|
| `assets/icons/AppIcon.icon/` | 1024 × 1024 分层 `.icon`（D1 Default / 压深 Dark） | macOS 正式版原生图标；由 `mygo.config.ts` 的 `macos.icon` 指定，构建时经 `xcrun actool` 编译为 `Assets.car`（macOS 26+ Liquid Glass）及规范 `80.5%` 回退 `AppIcon.icns`（macOS 13–15） |
| `assets/icons/AppIcon-dev.icon/` | 1024 × 1024 分层 `.icon`（顶层独立不透明 `DEV` 角标） | macOS 开发版（`Nicole Dev`）图标；MyGo `dev` 自动匹配 `macos.icon` 的 `-dev` 同名目录 |
| `resources/icon.png` | 1024 × 1024（D1，928/1024 紧凑占比） | Windows EXE/安装包、Linux 桌面入口图标与三端自动更新窗口图标；由 `mygo.config.ts` 的 `icon` 指定 |
| `resources/icon-dev.png` | 1024 × 1024（D1，928/1024 + `DEV` 角标） | Windows / Linux 开发版图标；MyGo 正式构建自动排除 `-dev` 资源 |
| `src/assets/icon-light.png` | 256 × 256（L1，246/256 近满幅） | favicon 的浅色版 |
| `src/assets/icon-dark.png` | 256 × 256（D1，246/256 近满幅） | favicon 的深色版 |
| `src/assets/brand-mark.png` | 256 × 256（透明无底板） | 开始写作页、设置“关于”页与 README 的透明品牌标志，亮暗主题共用 |

macOS 的 `.icon` 目录放在 `assets/icons/` 而非 `resources/`，因为 MyGo 会将 `resources/` 随三端安装包整体复制；`resources/icon.png` 保持 928/1024 紧凑占比，避免 Windows 任务栏小图标和 64×64 自动更新窗口图标显得偏小或内缩错位。原生图标固定采用深色体系，不随编辑器主题切换。由于 MyGo 在缺少完整 Xcode 时会静默跳过 `actool` 并回退到 `resources/icon.png`，`package.yml` 与 `release.yml` 的 macOS 校验步骤均会强制断言 `Contents/Resources/Assets.car` 非空且 `CFBundleIconName == AppIcon`。

favicon 使用已解析的亮暗主题，跟随系统或手动选择均会同步更新。开始写作页与设置“关于”页使用同一份透明主体，让应用画布自然透出，不增加一块不同颜色的底板。图标 URL 由 Vite 处理并随前端嵌入应用，不在运行时读取构建素材目录。修改原生图标后，应用须重新构建并重启；页面品牌标志由 Vite 热更新。

## 打包与自动更新

`mygo.config.ts` 的 `updates` 决定构建是否嵌入更新源。本地命令与结果：

| 命令 | 本地结果 |
|---|---|
| `bun run dev` | 构建开发版，不嵌入更新配置 |
| `bun run build`（无 `MYGO_UPDATER_PRIVATE_KEY`） | 告警 “Not signing an update”；macOS/Windows 不生成更新归档与清单 |
| `MYGO_UPDATER_PRIVATE_KEY=<私钥> bun run build` | 生成签名归档与 `update-*.json` |
| `MYGO_UPDATER_PRIVATE_KEY=… bun run build -- -upload` | 同上，并上传到对应 Release |
| `NICOLE_DISABLE_UPDATES=1 bun run build` | 不嵌入更新配置，不生成更新文件 |

- 私钥只从环境变量读取，不写进仓库；本地演练用一次性测试密钥对，见[下文](#自动更新的本地演练)。
- 不带私钥的构建不要当作可发布版本；发布流程见[发布与自动更新](release.md)。
- 完全关闭更新用 `NICOLE_DISABLE_UPDATES=1`，Package workflow 即如此。
- 版本与渠道只在发布时注入：`NICOLE_RELEASE_VERSION` 与 `NICOLE_RELEASE_TAG_PREFIX` 由 Release workflow 从标签写入，本地不需要设置（默认 `0.0.0-dev` / `v`）。两个变量必须同时设置。配置通过环境变量取值，不在检出目录写过程文件，Go 的 VCS 戳记因此保持干净。因为 `tsconfig.json` 不引入 Node 类型定义，`mygo.config.ts` 通过 `globalThis` 读取环境变量而非直接引用 `process.env`，以免破坏 `vue-tsc --noEmit`。
- 无/有私钥时更新文件的差异、差量、清单上传顺序和 `Enabled()` 的条件见 [MyGo 参考](references/mygo.md#自动更新)。

### 打包 workflow

`.github/workflows/package.yml`（Package）只能用 `workflow_dispatch` 手动触发，合并到 `main` 后在 Actions 页运行；PR 不打包，轻量检查见[上节](#ci)。它有三个 job：

- `macos-latest` 构建 `darwin/universal`，校验 `.app`、DMG、`Assets.car` 与 `CFBundleIconName=AppIcon`、ad-hoc 签名和 Info.plist 版本，上传 DMG。
- `ubuntu-latest` 先 `apt install nsis p7zip-full`，再构建 `windows/amd64`，校验 EXE 与安装包确实生成，上传 NSIS 安装包。
- `ubuntu-latest` 构建 `linux/amd64`，校验 `.deb` 的版本字段与 `.tar.gz`、`install.sh`，上传 Debian 包、归档和安装脚本。

三个 job 都在构建前设置 `NICOLE_DISABLE_UPDATES=1`，并检查 `mygo.config.ts` 求值后没有 `updates`；校验步骤还会确认构建出的可执行文件不含更新源地址（`<仓库>/releases`；Go 模块路径本身含仓库名，不能只查仓库名）。测试构建以提交 SHA 命名 artifact，不创建或发布 Release；正式发布见[发布与自动更新](release.md)。

### 自动更新的本地演练

用一次性测试密钥对演练构建端的签名链路，材料全部放在 `/tmp`，不进仓库；不要用正式私钥。

1. 生成一次性密钥并临时换上测试公钥：

   ```sh
   drill=$(mktemp -d)
   bunx mygo keygen -o "$drill"
   cp mygo.config.ts "$drill/mygo.config.ts.orig"
   pub=$(cat "$drill/mygo-update.pub")
   python3 - "$pub" <<'PY'
   import pathlib, sys
   path = pathlib.Path("mygo.config.ts")
   path.write_text(path.read_text().replace(
       "JUV50KDgCfG2HqXbO0rr+Qrx6xzWTvX59BCg5gGHo+0=", sys.argv[1]))
   PY
   ```

2. 带测试私钥构建，确认产出签名归档与清单：

   ```sh
   MYGO_UPDATER_PRIVATE_KEY=$(cat "$drill/mygo-update.key") \
     NICOLE_RELEASE_VERSION=0.0.5 NICOLE_RELEASE_TAG_PREFIX=test-v \
     bun run build -- -platform darwin/universal -skip-dmg -o "$drill/with-key"
   ```

   检查输出目录 `$drill/with-key/darwin-universal/` 里的 `nicole-0.0.5-darwin-universal.tar.gz`、`update-darwin-universal.json`：清单的 `version` 为 `0.0.5`，`notes` 来自 `CHANGELOG.md` 的 `## 0.0.5` 小节，`url` 指向 `test-v0.0.5` 标签，同时包含 `signature`、`signature2` 和历史 `changelog` 数组。

3. 恢复正式公钥，再验证无私钥时的行为：

   ```sh
   cp "$drill/mygo.config.ts.orig" mygo.config.ts
   git diff --exit-code mygo.config.ts
   bun run build -- -platform darwin/universal -skip-dmg -o "$drill/without-key"
   ```

   应只看到 “Not signing an update” 告警，输出目录没有更新归档和 `update-*.json`。

4. 清理：`rm -rf "$drill"`，并确认 `git status` 干净。开发版本地不嵌入更新配置；更新开关的判定见 [MyGo 参考](references/mygo.md#自动更新)。

## 数据隔离

应用的用户数据目录由 `userDataDir()` 决定：默认是 MyGo 的 `PathUserData`，即 macOS 的 `~/Library/Application Support/Nicole/`；设置 `NICOLE_USER_DATA_DIR`（必须是绝对路径）后完全使用该目录，不再读取或创建默认目录。窗口状态、`settings.json`、`tabs.json` 和 `recovery/` 都走这里，`configureUserDataPath()` 同时把 MyGo 的 `PathUserData`、`PathLogs`（`<dir>/logs`）和 `PathCache`（`<dir>/cache`）指向该隔离目录，使更新器状态、`App.Run()` 自动写入的 `crash.log` 和缓存文件一并隔离，不触碰系统默认目录。

本地开发和测试按下面的方式使用临时目录，不要读写用户正在使用的 `~/Library/Application Support/Nicole/`：

| 场景 | 用法 |
|---|---|
| `go test ./...` | 无需设置。`internal/app/app_test.go` 的 `TestMain` 为后端测试创建 `nicole-test-user-data-*` 临时目录并通过 `NICOLE_USER_DATA_DIR` 指过去，结束后删除。 |
| `mygo dev` | 开发版的应用名是 `Nicole Dev`，已与安装版分开；仍建议使用独立目录：`NICOLE_USER_DATA_DIR=$(mktemp -d) GOTOOLCHAIN=auto bun run dev`。 |
| 直接运行构建出的 `.app` | `NICOLE_USER_DATA_DIR=$(mktemp -d) ./build/darwin-arm64/Nicole.app/Contents/MacOS/Nicole`；不要从 `/Applications` 启动正在使用的 Nicole。 |
| 用 Launch Services 测试“打开方式” | `open --env NICOLE_USER_DATA_DIR="$(mktemp -d)" -a "$PWD/build/darwin-arm64/Nicole.app" --args`，或 `open --env ... -a ... /tmp/note.md`。 |
| 内存测量 | `scripts/measure-memory.py` 默认使用临时目录并自动清理；需要保留数据时传 `--user-data-dir /absolute/path`。 |

单实例锁按 `mygo.App.Name()` 区分命名空间：设置 `NICOLE_USER_DATA_DIR` 时（非 `MYGO_GENERATE`），`acquireSingleInstanceLock()` 将解析符号链接后的目录路径（失败时回退 `filepath.Clean`）取短 SHA-256 哈希临时拼入应用名，申请锁后通过 `defer` 立即恢复显示名称，不影响界面与日志展示。同一个数据目录只允许一个实例，第二个实例把命令行文件和激活请求交给第一个实例，再退出；不同数据目录可以同时运行，适合并存安装版和隔离测试版。锁只影响进程，不会改变用户看到的窗口或设置。

`mygo.App.Path(PathUserData)` 和首次 `mygo.App.Locale()` 调用都可能创建目录，因此 `configureUserDataPath()` 必须在 `App.Locale()` 之前执行（启动流程与 `TestMain` 均如此）。`mygo generate`、`mygo dev` 和 `mygo build` 会把应用编译成临时二进制 `Nicole-<pid>` 并以 `MYGO_GENERATE` 运行来生成 TypeScript 客户端；`configureAppLanguage()` 在 `MYGO_GENERATE` 下跳过 `App.Locale()`，`startupSettingsStore` 和 `startupWindowStateStore` 使用不会被读写的临时路径，因此 `mygo generate` 和 `mygo build` 不再在真实 `~/Library/Application Support/` 下创建空的 `Nicole-<pid>/` 目录。测试另外由 `TestMain` 指向临时目录；测试只读地对比 `~/Library/Application Support/` 下的条目即可确认没有新增或修改。

## 测试与检查

```sh
bun run typecheck     # vue-tsc --noEmit
bun run build:web     # vue-tsc --noEmit && vite build
bun run check:bundle  # 首屏静态 JS 闭包字节上限与按需引擎零泄漏校验
bun run test          # Vitest（unit: node + dom: jsdom）
gofmt -l .            # 应无输出
GOTOOLCHAIN=auto go vet ./...
GOTOOLCHAIN=auto go test -race ./...
```

前端测试按环境与层次划分：

- `vitest.config.ts` 拆分为 `unit`（`node`，不启动 `jsdom`）和 `dom`（`jsdom` + `src/test-setup.ts`）两个 project；零 DOM 依赖的纯逻辑、解析器与静态契约单测归入 `unit`，以减少环境启动开销并防止纯模块意外引入浏览器全局耦合。
- Composable 状态机单测放在 `src/app/use-*.test.ts`；应用外壳集成测试按域拆分为 `src/App.*.test.ts`（12 个文件），统一复用 `src/test-app-harness.ts`（固定 `navigator.platform = "MacIntel"`、在加载 `@codemirror/view` 前完成平台设置并导出 `EditorView`、预加载异步组件，以及向 `src/app/lazy-views-cold.test.ts` 提供 `preloadLazy: false` 冷加载模式）。`src/App.*.test.ts` 只验证跨组件接线、焦点/Esc 仲裁、单 `EditorView` 生命周期与 IPC 代际隔离，单文件建议保持在 `1,800` 行以内。
- 涉及 Lezer 语法树的解析器单测在断言同步装饰或补全前应调用 `ensureSyntaxTree` 预热，避免并发冷启动 JIT 时间片导致的解析截断抖动。

快捷键测试按测试声明的应用平台发送修饰键：macOS 只按 ⌘，Windows/Linux 只按 Ctrl，不读取运行测试的宿主平台；涉及 CodeMirror `Mod` 的测试在模块加载前固定 `navigator.platform`。Vitest 默认关闭 CSS 转换（含 `?raw` 导入），样式测试通过 `node:fs` 读取样式并在浏览器 TS 配置下以 `@ts-expect-error` 声明；`vi.waitFor` 每次轮询会推进 fake timers（可能顺带触发编辑器队列计时器）；jsdom 不执行浏览器默认的 `mousedown` 聚焦/失焦和布局计算，涉及焦点时序与滚动锚点的用例需显式模拟。

Vitest 覆盖三种模式的切换；挂载 `App.vue` 后切换亮暗主题，编辑器 DOM、选区和撤销历史保持不变；沉浸模式的 `Mod-b` 加粗；沉浸模式行首边界（标题、引用、无序/有序列表中的可见序号、任务项，嵌套/缩进/tab，←/⌥←/⌃←/Ctrl/Alt+←/⌃B/Home/点击/多光标/Shift，Enter/⇧Enter/⌃O 在块上方插行、Backspace/⌃H/⌥⌫）、1.5MB/6MB 恢复和程序化跳转的异步解析、goalColumn、模式切换/恢复和组合期间跳过、解析定时器清理和图片标记中点、解析截断后预览装饰补全（实时预览和沉浸模式）；编辑器选区变量在 Paper/Ink 下的实际层叠胜出规则且不使用 `!important`，Ink 选区回退为 `--color-lavender-900`；三种模式的代码块整块背景、无块内缝隙、背景层位于选区层之下、16px 外边距和引用起点、选区层同样裁剪、只装饰可见范围、解析推进后补齐且未解析到块尾不画底部圆角、组合输入期间只映射、行内代码和代码块内搜索匹配保留背景；任务框聚焦时裸空格与修饰空格的区分、主修饰键 F/G/A 与 ⇧G 的转发和 Windows/Linux 的 ⌃ 分支、非主修饰键与编辑事件的拦截、非折叠原生选区的清除且返回正文不重置滚动、`replaceDocument`/撤销移除聚焦任务框后的焦点恢复、窗口失焦期间移除后切回恢复、任务框仍连接时普通更新不抢焦点、其他控件和窗口失焦时不抢焦点、原生 Select All 菜单动作与 `selectstart` 的目标范围及监听器清理；应用命令（如 `Mod-i`）优先于 CodeMirror 默认键位；命令注册表的键位分平台显示、格式/段落命令和 `Prec.highest` 覆盖、应用与文件树命令由注册表分发、CodeMirror 键名匹配（字符优先、ASCII 字符不按物理字母回退，⇧⌘[/⇧⌘] 与非 US 布局可回退，Windows/Linux 键位）、文件树重命名框内按键与组合输入不分发、对话框打开时应用快捷键不分发、窄窗口浮出侧栏在对话框打开期间保持打开且取消后焦点回到发起按钮、侧栏显隐时焦点按消失的控件移动（主题按钮互换、其余回到顶栏开关、浮层关闭回到打开前位置或顶栏开关、窗口宽度变化和浮层内命令面板关闭同理）、浮层关闭标记不残留（窗口变宽后按 Esc、同一 tick 关闭再打开）、鼠标按下开关不夺取焦点且焦点与选区留在编辑器、浮层内打开命令面板时焦点不经过顶栏开关、焦点不在消失的控件中时不动、浮出侧栏的实际定位不被基础规则覆盖、编辑器宿主把 CodeMirror 的层叠上下文限制在编辑区内、开始写作页主按钮不显示快捷键且悬停提示保留快捷键、快捷键一律为浅色纯文字且界面中没有 `kbd`、命令面板/slash 菜单/模式菜单的快捷键右对齐并从注册表读取、悬停提示和右键菜单快捷键与注册表一致、注册表覆盖 ui.md 快捷键表的已实现行、关闭工作区先保存再确认且取消不改界面、关闭后回到开始写作页并隐藏侧栏且焦点在“打开文件夹”、恢复副本删除先于关闭和切换文件夹、关闭/切换在恢复副本超时后取消、切换打开失败重启脏标签副本、关闭失败保留单文件授权并重启脏标签副本、恢复对话框或页面对话框打开时不处理文件夹 drop、`workspaceClosed` 阻止启动恢复、最近项打开失败只按 Go 的固定缺失目录错误标为“已不存在”、启动恢复的其他错误不标记且按钮保持可用、最近打开只显示 5 条、侧栏不可见时状态栏显示唯一可见的主题按钮（开始写作页、单文件标签页、宽窗口手动隐藏侧栏、窄窗口侧栏收起和浮层打开），窄窗口下按钮不挤压状态文字、保存状态和提示在右侧容器并右对齐、长提示截断且保留 title、主题切换可用、最近打开名称胶囊与同名后缀、名称在长后缀下仍可见、缺失项可点击重试且成功后清除标记、仍缺失或其他错误时保持标记、右上角移除角标悬停/聚焦样式且点击只移除、缺失项淡化不影响角标、移除按钮名称含后缀和缺失状态、移除后的焦点回退、标记缺失后焦点留在同一打开按钮、其他项变化不抢焦点、最近打开分行纯函数和 ResizeObserver 重新分行/卸载清理、宽度差异很大的分行、开始写作页拖入单个文件夹与拒绝多个或文件、slash 菜单的 `/` 与 `、` 触发、选区替换、拼音与最近使用排序、无匹配关闭并保留文字、执行后删除查询、翻转定位、组合输入期间的按键归属、切换标签时销毁旧控制器、外部载入磁盘内容时关闭菜单；命令面板的三种模式与独立模式标识、命令模式按注册表状态要求过滤（工作区、活动 Markdown、标签页数量和关闭历史）、文件和标题拼音筛选、最近文件排序与上限、组合输入按键归属、`combobox`/`listbox`/活动项、Tab 焦点陷阱、Esc 焦点恢复、打开面板前选区保留、pinyin 命令执行与最近命令、⌘P/⇧⌘P/⇧⌘O 快捷键、文件列表复用已打开标签、标题跳转、slash/模式菜单关闭；面板内 ⌘P/⇧⌘P/⇧⌘O 切换模式并保留查询、空查询输入或粘贴 `>`/`@` 切换模式且不留下字符、空查询 Backspace 返回文件模式、模式切换写入 `aria-live` 状态区域（打开不写入、同一模式重复写入、播报延迟内连续切换只写入最后一次）、点击面板空白保持焦点、输入框不带共享焦点环、首次进入标题模式才提取并缓存标题、标题语法树超时提示、多行 Setext 合并、最近文件删除与改名清理、模态对话框与恢复对话框打开时不打开面板、外部文档变化关闭面板与执行前文档版本校验；大纲的固定/浮动布局与内容区宽度阈值、全局开关记忆和启动晚到设置、窄布局临时开关不写盘、frontmatter 与单一文章 H1 排除、空标题占位、真实编辑器中的标题跳转（24px 顶部间距、行首光标和焦点）、可见顶部所在章节、300ms 防抖、组合输入暂停与恢复、部分解析提示与后续补齐、文档变化后旧标题位置失效、文档先变化、首次/重新挂载后由真实 CodeMirror Safari dead-key 分支稍后结束组合且无新编辑或 DOM 事件时的自行恢复、切标签/外部载入后的定时器和监听清理、模式菜单互斥、完整鼠标默认焦点时序下的空白点击焦点回退与新控件焦点保留、待处理焦点恢复在另一浮层/重新打开/卸载时取消、命令面板入口和 Windows Ctrl+Shift+L 优先于选中同词；`localStorage` 主题迁移和 `app:open-file` 事件接收；多标签模型与视图分离（后台标签页没有 `EditorView`、DOM 只有一个 `.cm-editor`）、切回恢复选区/滚动/撤销、保存写到模型自己的路径、输入法组合期间不自动保存且组合结束后重新计时、组合取消回原样不保存、其他标签不受组合影响、组合开始前已运行的计时器到点不写盘、排队或写入期间开始的组合在写盘前重查、排队保存被挡后仍恢复并重新计时、写前被挡保留失败状态、连续组合等到真正停顿、丢失 `compositionend` 后按视图销毁/失焦/普通按键恢复保存、失效标记按标签隔离、按鼠须管实测事件序列不写拼音、组合期间关闭/切换/隐藏仍保存组合文字、长时间组合继续更新恢复副本、保存失败与混合换行状态不被组合结束改变、审阅暂停标签保持暂停、关闭与批量关闭确认、按根目录记住和恢复标签与最近文件、单文件标签页、重命名同步、后台标签页的外部修改和删除、15 个标签的标签栏、同名区分、标签命令键位和标签栏键盘操作；装订册布局、文件树按需读取与键盘导航、空文件夹展开不显示占位提示且仍可新建、文件树 Paper 悬停色的单独变量与选中行不受悬停影响、次要按钮在主按钮/空状态/占位页/对话框中的共用类与两主题颜色、文件树/命令面板/slash 菜单的共用选中行及选中行 KeyHint 的次要文字色、Ink 主按钮的填充与文字对比度及 on-accent 焦点环、侧栏工具行的根目录新建、空白失焦不抢焦点、最后一项删除后的空状态焦点、全部折叠和更多菜单、空白处右键菜单保留根目录动作并增加关闭工作区、更多菜单复制工作区路径、移除根目录行后树层级不变、工具行角色为 group、全部折叠后的焦点回退、从工具行取消新建后焦点归还、树中始终有一个 Tab 停靠点、右键菜单调用、状态栏和横幅优先级、外部修改与图片 `create` 事件的区分、重新保存已删除文件后刷新文件树、文件夹切换的防重入和取消保护、对话框焦点陷阱；崩溃恢复的列表、全部恢复/逐个查看/全部丢弃、Esc 等同逐个查看、恢复到磁盘未变/已更改/缺失三种状态、单文件恢复、副本计时不随按键重置、字数口径和时间格式、对话框打开期间磁盘变化后的重新判定、未确认基线、改名后的副本迁移、关窗等待副本操作、打开文件转交延后、其他标签在对话框期间继续自动保存、重新列表失败不按旧快照写回、审阅编辑后按实际磁盘文本决定保留、等待重新列表期间的 watcher 更新和不可恢复副本不写盘、副本去重包含未确认基线；图片 URL 的解析，粘贴、拖入 token 链路，插入凭据的位置映射、组合输入排队和撤销步；`src/services/` 的薄封装。Go 测试覆盖绑定服务、文件树和排除规则、文件操作的路径守卫与 generation、监听自写过滤、关闭工作区后的无根状态（文件、文件树、监听、图片、标签、设置和恢复服务拒绝或返回空状态）、不存在的文件夹返回固定错误、`workspaceClosed` 的设置与清除、拖入文件夹 token 的一次性、过期和路径筛选、单文件授权与显示、设置存储、标签页布局存储的根目录校验、最近文件校验与清理、恢复副本的路径授权与 generation、`diskState` 判定、未确认基线不记录哈希、单文件恢复的安全复核和一次性授权、父目录符号链接、单文件读盘失败不可恢复、JSON 字节上限与 HTML 字面写入、8MB/64MB 上限与替换豁免、损坏文件备份与配额排除、损坏备份按时间保留最新 20 个且不影响有效副本、文件名和内容 id 一致、磁盘哈希在切换根目录时保留仍打开的单文件、测试数据隔离、图片协议的路径守卫与 Content-Type、drop token 的一次性和过期、图片保存的文件名、并发写入与原子失败。
查找替换的 Vitest 覆盖真实 CodeMirror 的查询、大小写和正则开关、无效表达式、计数、循环导航、单行与跨行选区、Unicode/中文/emoji、正则捕获组替换、全部替换的单一撤销步和自动保存模型、匹配配色与代码块层级、面板位置和窄窗约束、焦点/IME/Esc、切换标签清理、任务框快捷键转发以及平台键位。修复轮补充残留 F3 默认入口不改变无效查询、字符串重叠匹配的计数/当前装饰/播报、任务框 Alt+Mod-F 与 Windows/Linux Ctrl+H/F3/Shift-F3、查找输入框打开三种命令面板、opener 恢复与卸载回退、模式菜单双向互斥及 Esc 关闭后恢复模式开关焦点、浮动大纲与查找互斥、slash 与查找在真实 contentDOM target 上的 Esc 所有权顺序。Go 服务的既有测试不受前端查找改动影响，CI 仍会完整运行 Go 套件。

工作区全文搜索的 Vitest 覆盖入口与命令面板、选项、流式分组、计数与高亮、截断/无结果/错误、清空与 Esc 焦点、slash/查找/固定或浮动大纲与搜索输入框的 Esc 所有权、搜索中 ⌘N 先回到树再新建、组合输入、窄浮层、旧查询迟到结果、换根和销毁取消、点击结果的稳定行/列、完整行/匹配/结束行指纹与文档/行锚点校验、UTF-16 选区与居中、脏标签保留、同行重复文字不误跳、前面行长度变化后的重定位、零宽/跨行/长匹配、过期和缺失文件安全、读盘期间后续标签选择或更新结果使旧跳转失效、打开结果后目标标签/视图/文档身份复核。Go 测试覆盖当前工作区搜索的 Markdown/隐藏目录/node_modules/符号链接范围、枚举后替换为文件/目录链接或非普通文件的读取拒绝、FIFO 打开不阻塞、打开后按 FD 类型拒绝、字面/大小写/RE2 正则/非法表达式/零宽与跨行匹配、UTF-16 列与 CRLF/CR 位置、完整行/匹配/结束行指纹向量和锚点边界、流式顺序、非 Markdown 遍历途中的取消和同文件待发送行的取消、generation 停止、1000 处边界与截断、超长行片段、读取错误；搜索服务仍由 `src/services/search.ts` 薄封装，Channel 生命周期由页面管理。

链接、图片与选区编辑的 Vitest 覆盖直接键入 `*`/反引号/`~`/`[` 的包裹与排除条件、真实 DOM `beforeinput`/`input` 在 keydown 之前或之后到达的异步路径、早到 keydown、晚到 `keyCode:229`、beforeinput 后选区变化与失焦的状态失效、组合已消费/空结束/结束前来源/非空未消费尾部/预编辑与最终结果不同/未协调取消清理的生命周期、DOM 先更新且 CM 后协调的字符尾部按普通替换、最终结果已等于选中文本的组合不吞下一次直接输入、组合期间外部载入替换映射范围后不误造尾部且下一次直接输入仍正常、尾部消费后新直接输入、已识别的组合/粘贴/拖放/replacement 输入类型排除、连续反引号加层及其选择/文档生命周期失效、非空选区的 `(` 等括号按普通替换而不再配对、没有直接按键记录的非直接输入和真实 DOM replacement、首尾 Unicode 空白、多光标混合空选区、全空选区交给 `closeBrackets`、连续标记和单撤销；实时预览/源码的 `[文字]()` 光标位置、沉浸模式单目标与多选区批量链接草稿、每个目标独立字段、一次完成/一个撤销、Esc 全部取消、任一目标失效整批取消、未确认草稿不落盘，沉浸点击保留正文焦点与 Tab 进入、普通点击只作用于沉浸模式、Mod 加点击不打开编辑弹框；命令面板/slash/浮动大纲/模式菜单与弹框的互斥、切换标签和外部载入关闭弹框、目标编辑后失效、查找输入框拥有 Esc 且链接草稿保留；弹框 340px 目标宽、上下翻转、编辑器宿主与窗口 viewport 交集留边、固定大纲旁右缘、宿主/窗口/滚动/布局变化、小区域有界滚动与底部操作可达、宿主不可用不绘制、多组字段有界滚动、Enter/Esc/IME；Markdown destination 尖括号外壳与字面 `%3C`/`%3E` 的区分、仅改替代文本保留原 destination、真正改地址后的 remote/data/local 序列化、link/image 共用最终合法 destination（空格或不成对括号使用外壳、语法字符按需转义、地址清空且 title 存在时显式空 destination `<>`、无 title 保留 `()`、解析后地址与 title 保持）、图片路径逐段转义与已有转义/remote/data/query/fragment 保持、本地解析往返、remote/data 禁用以及 Go `RevealImage` 的 generation、隐藏目录、`node_modules`、非图片、非普通文件和符号链接逃逸拒绝。

链接导航的 Vitest 覆盖 destination 单遍反斜杠/实体转换（完整命名引用、未知完整引用与无分号引用、HTTP query、解码后恶意 scheme）、HTTP(S)/工作区 Markdown/当前 fragment 分类、相对与根相对归一、越根/encoded separator/坏编码/NUL/盘符/query/单文件相对拒绝、GitHub 风格标题 id/重复/别名/可见文本（非空格空白不生成连字符）、三种模式完整 mousedown→mouseup→click 的手势不增加选区、普通正文同手势仍增加选区、弹框“打开”读取未确认字段不落盘、当前和跨文件锚点、空 fragment、workspace 与已授权 dirty 单文件目标复用、缺失/两次 incomplete、IME 期间不导航及迟到结果丢弃；弹框取消、字段修改、替换 owner、起始无弹框后打开新 owner、来源 editor/view 重建、tab/根/来源文档变化和外部失败后的 await 出口不再插入标签、定位、抢焦点、显示旧提示或关闭新弹框，合法自身激活仍把所有权交给目标。共享 pending 回归覆盖普通重复打开只读一次且保持 caret 0、合法 deferred heading handoff、popup 失效或 source view 重建后普通打开加入 pending 时旧锚点不复活，并保留搜索结果在共享 pending 上的较新意图优先级。R9 activation 回归进一步覆盖 existing/pending 两种 target、较新普通同文件打开、target popup-cycle/view-rebuild/编辑和旧 search 在新普通打开后的失效；正对照包括无干扰 existing/pending 标题跳转与正常 search 选区。R10 source qualification 回归覆盖 pending search 期间 popup 改字段、source 编辑和 source view 重建均不插 target、不移动选区、不销毁新 popup，并覆盖 source 保持时的正常 pending search 与无 tab 的开始写作、preview 入口。Go 测试用 stub 验证 `Application.OpenExternalURL` 只把完整 HTTP(S) 且无控制字符的 target 交给 `Shell.OpenExternal`，非法 scheme/host 调用数为 0。

用户模板的 Go 测试覆盖固定目录、缺失目录、BOM/CRLF、大小写扩展名、非法 UTF-8、单文件 64 KiB、100 个候选、1 MiB 总正文、符号链接目录和文件、FIFO 不阻塞、权限错误、无根/旧 generation、读取中途停止、共享读取器取消转整体失败和返回前复查；Vitest 覆盖变量展开、模板命令的插入与选区、slash 和命令面板的按次加载、单次撤销、保存当前文档、最近命令、旧根迟到快照、警告提示和组合输入期间的焦点与按键，以及延迟读取时的“正在读取用户模板”、加载中 Enter 的普通换行、读完无匹配才关闭、组合继续输入时不应用新快照、菜单关闭后丢弃迟到响应/警告、slash 执行和销毁共用完整关闭路径且 `onClose` 只通知一次、命令面板渲染快照在 Esc/执行/换根/关根后同步释放、关闭或换根后同名迟到模板不复活菜单或进入新根。FIFO 和权限用例按平台跳过。

固定格式工具栏的 Vitest 覆盖注册表三组命令与名称/键位/高亮、段落下拉的真实菜单 DOM 和 Esc 焦点返回、隐藏镜像测量的“更多”集合无重复且可在窄 DOM 执行、组合输入期间全部禁用；真实 App 中覆盖全局开关在开始页只记忆不显示、打开 Markdown 后显示、命令面板只提供当前可用的显示/隐藏项、迟到设置不覆盖用户选择、连续切换按顺序写回最后意图、当前选区执行与焦点/高亮/撤销、切标签和命令面板接管时清理菜单，以及切换开关不重建 `EditorView`。第 1 轮修复回归还覆盖响应式重排把聚焦项移回按钮行时关闭“更多”并回到可达 trigger、浮动大纲接管时关闭段落菜单并保留大纲焦点、ChangeSet 隐式映射选区后加粗高亮更新，以及光标在链接文字内时链接按钮高亮。Go 测试覆盖 `formatToolbarVisible` 默认关闭、显式 `false` 往返、缺失/错误类型只回退本字段、其他设置保留和并发写入不丢字段。

设置标签页与全局偏好的 Vitest 覆盖 `settings` 标签类型从五个入口（侧栏底部、无侧栏时的状态栏、⌘,、命令面板、应用菜单）唯一打开、无工作区可用、Ctrl+Tab 顺序、关闭后回到上一个文档、关闭其他/全部包含设置、设置激活时无 `EditorView`/模式/大纲/保存状态且文件快捷键不写后台文档、是否能显示模式控件的开始页/空工作区/设置页/正常文档状态、切根和关闭工作区保留设置、`tabs.json` 载荷过滤设置、批量关闭取消的原子性；侧栏不可见时状态栏左下角成对显示主题与设置按钮及侧栏显隐时的双向焦点迁移；字体输入即时更新 CSS 变量并在停顿后合并一次 `SetFonts`、返回文档保持选区和撤销；初始读取未完成时修改字体只保留意图、读取后用真实未改字段合并保存，读取完成前不写未知字段，迟到读取不覆盖用户已改的值、快速连续字体输入只写最后意图、早期主题/字体/布尔写入失败回到真实已保存基线并显示提示；初始化读取暂时失败后，重新打开设置或再次修改字体触发共用至多一个 in-flight `Get` 的有界重取，重取期间的新输入最终胜出、不重跑工作区启动恢复，重取失败明确提示且不写未知字段；较早普通读取在进入设置后返回不激活标签，设置后新普通打开和同一 pending join 仍完成，工作区与单文件、accept/read 交接均受同一资格约束，失活单文件授权按现有生命周期释放；系统真实 `onOpenFile → receiveOpenedFiles` 前史覆盖旧 release 等待期间到达同路径新 offer、旧清尾不删除新 offer，以及旧清理完成后新 offer 的正对照；settings 来源搜索结果可打开定位，期间切换标签后失效；设置页真实 select/input/radio 焦点的 Ctrl+Tab 与 Mod+W 走同一注册表 dispatcher，其他输入编辑键不被放行；`slashEnabled` 关闭当前模式阻止新触发而其他模式正常；文件树只过滤文件、目录保留、已打开非 Markdown 标签不关闭、隐藏后缀只改树和标签显示名且重命名输入仍是完整名称。R4 切根恢复回归覆盖设置保留到恢复完成后关闭、恢复期间关闭后选中并挂载恢复文档、恢复期间用户选择不被抢、空恢复显示空工作区，以及关闭工作区期间关闭设置后不复活旧标签。R5 同一 Settings ID 回归覆盖无显式进入时后台占位让给恢复文档、⌘, 与同 ID tab 激活保留设置页和焦点，以及显式进入后再选文档或关闭设置不被旧意图抢回。`src/commands/shortcuts.test.ts` 校验每个平台的全部注册表键位（含第二键位）、撤销/重做来自 `historyKeymap`；`src/components/SettingsView.test.ts` 校验双栏分类导航与 `< 720px` 紧凑折叠及聚焦保持、首项分类 tab 焦点与方向键切换、四段式主题单选控件、未应用 CSS 草稿保留、快捷键搜索（含修饰键组合与懒加载拼音）、录制切分类/过滤清理与 `shortcut-recording-change` 归零、禁用保留值以及保留键位只读展示。Go 测试覆盖新字段默认值、缺失/null/错误类型逐项回退、`slashEnabled` 子字段独立容错且合法 `false` 保留、读取补默认不写盘、字体去空白、其他字段不丢和并发写入；单文件 offer 测试覆盖同一路径/alias 的旧新 ID、旧 dismiss 不消费新 offer、release 不删除未接受 offer，以及 `OpenedFiles` 同一路径待取项更新到最新 offer ID。

`placeNativeCaret` 每次上方插行都会调用，但只有编辑器被重建后、还没有真实点击就按键的路径才有可见效果（切标签或重启恢复）。仓库没有 WKWebView 场景；Vitest 只用 spy 断言 `Selection.collapse` 的节点和偏移，真实原生选区由发布前手测确认，不声称 jsdom 覆盖其副作用。



### 内存测量

```sh
NICOLE_DISABLE_UPDATES=1 GOTOOLCHAIN=auto bun run build -- -skip-dmg
scripts/measure-memory.py --budget 120
python3 scripts/measure-memory-protocol.py --settle-seconds 60
```

两份脚本均通过 `NICOLE_USER_DATA_DIR` 指向临时目录并自动清理（`measure-memory.py` 支持 `--user-data-dir` 保留目录），窗口从默认尺寸开始，不读取安装版的设置或窗口状态。

测量约定与门禁见[性能预算与测量](specs/performance.md#测量方法)。

## CI

[`.github/workflows/ci.yml`](../.github/workflows/ci.yml) 在 PR、push 到 `main` 以及手动 `workflow_dispatch` 时运行，分为三个 job：

- `checks`（`ubuntu-latest`）：执行与操作系统无关的前端检查、首屏包体积门禁、许可检查和格式检查——`bun install --frozen-lockfile`、`bun run typecheck`、`bun run build:web`、`bun run check:bundle`、`bun run test`、`bun run licenses` 加 `git diff --exit-code`，以及 `gofmt -l .`。
- `go`（`windows-latest`、`ubuntu-latest` 矩阵）：执行 `go vet ./...` 和 `go test ./...`；其中 `ubuntu-latest` 额外执行 `go test -race ./...` 检查 Go 后端并发竞态。
- `go-macos`（`macos-latest`，显示名 `Go (macos-latest)`）：保留与 `go` 相同的 `go vet ./...` 和 `go test ./...` 流程，但通过 `if: github.event_name == 'workflow_dispatch'` 在自动 `pull_request` / `push` 触发时直接跳过，避免 GitHub Actions 的 macOS runner 排队阻塞日常流程；手动触发 `workflow_dispatch` 时照常执行。

工作流只有 `contents: read` 权限，所有 action 都用提交 SHA 固定版本，Go/Bun 工具链安装由本地 composite action [`.github/actions/setup-toolchain/action.yml`](../.github/actions/setup-toolchain/action.yml) 统一维护。打包与发布由两个独立工作流承担：[`package.yml`](../.github/workflows/package.yml) 手动打测试安装包，[`release.yml`](../.github/workflows/release.yml) 由 `test-v*` / `v*` 标签触发发布，见[打包 workflow](#打包-workflow)与[发布与自动更新](release.md)。

## 目录与依赖边界

目录结构、依赖边界和主题切换约束见[架构](architecture.md#进程和模块结构)与[依赖边界](architecture.md#依赖边界)。字体见[主题与字体](specs/theming.md#字体)。

## 第三方声明

界面图标内联自 Lucide 1.66.0，运行时没有新增图标依赖。Lucide 的 ISC 许可、Feather 来源图标的 MIT 许可以及本项目使用的图标清单见根目录的 [THIRD-PARTY-NOTICES.md](../THIRD-PARTY-NOTICES.md)。修改图标或升级 Lucide 时同步更新该声明和 `src/components/AppIcon.vue` 的版本注释。

手写的 Lucide/Feather 声明和生成的运行时许可文本都登记在 `mygo.config.ts` 的 `resources` 中，由 MyGo 1.0.0-beta.15 复制进每个平台的产物：

| 平台 | 产物中的位置 |
|---|---|
| macOS | `Nicole.app/Contents/Resources/THIRD-PARTY-NOTICES.md`、`THIRD-PARTY-LICENSES.md`，DMG 内相同 |
| Windows | `Nicole.exe` 同级的两个声明文件，NSIS 安装包携带整个安装目录 |
| Linux | `/opt/nicole/` 下的两个声明文件（`.deb`），`.tar.gz` 解压目录顶层 |

运行时依赖的许可文本由 `bun run licenses` 生成到根目录的 `THIRD-PARTY-LICENSES.md`，不要手改。脚本先运行 `vite build`（`vite.config.ts` 的 `build.license` 将实际打包模块的许可清单写入 `dist/.vite/licenses.json`），读取实际进入 bundle 的模块及其许可；再遍历 `darwin/arm64`、`darwin/amd64`、`windows/amd64`、`linux/amd64` 的 `go list -deps` 结果，从模块缓存拼接每个模块根目录的 `LICENSE`、`NOTICE` 或 `PATENTS`，并加入 `$(go env GOROOT)` 下的 Go 标准库许可。`@ayingott/theme` 与 `tailwindcss` 只贡献 CSS，Vite 注入的 modulepreload helper 也不在模块扫描结果里，脚本会额外读取 `@ayingott/theme`、`tailwindcss` 和 `vite` 的许可文件。

新增、删除或升级前端生产依赖、Go 模块或 Go 工具链后，运行 `GOTOOLCHAIN=auto bun run licenses` 并提交生成的 `THIRD-PARTY-LICENSES.md`。CI 在 `ubuntu-latest` 上重新生成后执行 `git diff --exit-code`，生成结果过期会使检查失败；生成脚本覆盖三个发布平台的 Go 模块并集，结果不依赖运行平台。当前生成文件覆盖前端 bundle 中的 Vue、CodeMirror/Lezer、KaTeX、Mermaid、markdown-it、DOMPurify 及其运行时依赖、`mygo-runtime`、`pinyin-pro`、`style-mod`、`w3c-keyname`、`crelt`、`@marijn/find-cluster-break`、`@ayingott/theme`、Tailwind CSS 与 Vite（含其自带依赖声明），以及 Go 二进制中的 MyGo、`purego`、`go-text/typesetting`、`golang.org/x/text`、`golang.org/x/image` 和 Go 标准库；具体版本以生成文件为准。

`package.yml` 和 `release.yml` 在各自平台校验两个声明文件存在且与仓库内容一致；`release.yml` 还核对三个平台的更新归档，Linux 的 `.deb` 和 Windows 的 NSIS 安装包也会检查文件是否装入。不要把声明移出仓库根目录，或只在打包时临时生成而不提交；CI 校验的是仓库内的文件，缺失或过期都会失败。当前额外打包的是 KaTeX 数学字体，其许可随 KaTeX 收录；没有引入 `@ayingott/theme/fonts.css`。若以后引入该主题字体，需要把对应 OFL-1.1 文本加入声明或扩展生成脚本。
