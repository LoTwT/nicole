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

TypeScript 使用 6.0.x（当前 `^6.0.3`）。MyGo 模板默认安装 TypeScript 7，但 `vue-tsc` 3.3.14 通过 `require.resolve('typescript/lib/tsc')` 启动 `tsc`；TypeScript 7 的 `package.json` `exports` 不再导出该子路径，`bun run typecheck` 会以 `ERR_PACKAGE_PATH_NOT_EXPORTED` 失败（2026-11-14 实测）。在 `vue-tsc` 支持 TypeScript 7 前保留 6.0.x，不要为追版本移除 `vue-tsc`。`tsconfig.json` 开启 `"noUnusedLocals": true`，`bun run typecheck`（`vue-tsc --noEmit`）对 `src/**/*.ts` 与 `src/**/*.vue`（含生产与测试代码）执行未使用导入和局部变量门禁；项目刻意不引入 `@types/node`，通过 `node:fs` 读取仓库文件的静态契约单测（如 `src/style.test.ts`、`src/commands/registry.test.ts`）保留显式 `@ts-expect-error` 指令。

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
bun run typecheck     # vue-tsc --noEmit（含 noUnusedLocals 门禁）
bun run build:web     # vue-tsc --noEmit && vite build
bun run check:bundle  # 首屏静态 JS / 入口 CSS 字节上限与按需模块双向签名校验
bun run test          # Vitest（unit: node + dom: jsdom）
gofmt -l .            # 应无输出
GOTOOLCHAIN=auto go vet ./...
GOTOOLCHAIN=auto go test -race ./...
```

测试按环境与层次划分：

- `vitest.config.ts` 拆分为 `unit`（`node`，不启动 `jsdom`）和 `dom`（`jsdom` + `src/test-setup.ts`）两个 project；零 DOM 依赖的纯逻辑、解析器与静态契约单测归入 `unit`（仅可引用零运行时副作用的 `src/test-fixtures.ts` 与 `src/test-property.ts`，不得引入 DOM/Vue 夹具），以减少环境启动开销并防止纯模块意外引入浏览器全局耦合。
- Composable 状态机单测放在 `src/app/use-*.test.ts`；编辑器纯 TS 单测复用 `src/editor/test-helpers.ts`，界面组件单测复用 `src/components/test-helpers.ts`；应用外壳集成测试按域拆分为 `src/App.*.test.ts`（12 个文件），统一将 `src/test-app-harness.ts` 作为首条值导入（固定 `navigator.platform = "MacIntel"`、在加载任何 `@codemirror/*` 模块前完成平台设置并导出 `EditorView`、预加载异步分块，以及向 `src/app/lazy-views-cold.test.ts` 提供 `preloadLazy: false` 冷加载模式）。`src/App.*.test.ts` 只验证跨组件接线、焦点/Esc 仲裁、单 `EditorView` 生命周期与 IPC 代际隔离，单文件建议保持在 `1,800` 行以内。
- Go 后端测试位于 `internal/app/*_test.go`，共用 `internal/app/helpers_test.go`（与 Unix 专用的 `helpers_unix_test.go`）中的断言、工作区/设置/恢复夹具与真实路径临时目录辅助，并由 `internal/app/app_test.go` 的 `TestMain` 自动将 `NICOLE_USER_DATA_DIR` 指向临时目录并在结束后清理（见[数据隔离](#数据隔离)）。
- 涉及 Lezer 语法树的解析器单测在断言同步装饰或补全前应调用 `ensureSyntaxTree`（对已挂载 `EditorView` 需同步刷新 `LanguageState.tree` 时调用 `forceParsing`）预热，避免并发冷启动 JIT 时间片导致的解析截断抖动。

编写与维护测试的工程约束：快捷键测试按测试声明的应用平台发送修饰键（macOS 只按 ⌘，Windows/Linux 只按 Ctrl，不读取运行测试的宿主平台），涉及 CodeMirror `Mod` 的测试须在模块加载前固定 `navigator.platform`；Vitest 默认关闭 CSS 转换（含 `?raw` 导入），样式与文档契约测试通过 `node:fs` 读取仓库文件并在无 `@types/node` 的浏览器 TS 配置下保留 `@ts-expect-error`；`vi.waitFor` 每次轮询会推进 fake timers（可能顺带触发防抖或编辑器队列计时器）；jsdom 不执行浏览器默认的 `mousedown` 聚焦/失焦和布局计算，涉及焦点时序与滚动锚点的用例需显式模拟，`placeNativeCaret` 在 Vitest 中仅用 spy 断言 `Selection.collapse` 的节点和偏移，真实 WKWebView 原生选区副作用由发布前手测确认。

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

- `checks`（`ubuntu-latest`）：执行与操作系统无关的前端检查、单次前端打包复用、首屏包体积门禁、许可检查和格式检查——`bun install --frozen-lockfile`、`bun run typecheck`、单次 `bunx vite build`、`bun run check:bundle`、`bun run test`、`bun scripts/generate-third-party-licenses.mjs --skip-build` 加 `git diff --exit-code`，以及 `gofmt -l .`。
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

运行时依赖的许可文本由 `bun run licenses` 生成到根目录的 `THIRD-PARTY-LICENSES.md`，不要手改。脚本默认先运行 `vite build`（`vite.config.ts` 的 `build.license` 将实际打包模块的许可清单写入 `dist/.vite/licenses.json`；CI 或发布前检查已先行执行 `bunx vite build` 时，可传 `bun scripts/generate-third-party-licenses.mjs --skip-build` 直接复用既有 `dist/.vite/licenses.json` 避免重复打包），读取实际进入 bundle 的模块及其许可；再遍历 `darwin/arm64`、`darwin/amd64`、`windows/amd64`、`linux/amd64` 的 `go list -deps` 结果，从模块缓存拼接每个模块根目录的 `LICENSE`、`NOTICE` 或 `PATENTS`，并加入 `$(go env GOROOT)` 下的 Go 标准库许可。`@ayingott/theme` 与 `tailwindcss` 只贡献 CSS，Vite 注入的 modulepreload helper 也不在模块扫描结果里，脚本会额外读取 `@ayingott/theme`、`tailwindcss` 和 `vite` 的许可文件。

新增、删除或升级前端生产依赖、Go 模块或 Go 工具链后，运行 `GOTOOLCHAIN=auto bun run licenses` 并提交生成的 `THIRD-PARTY-LICENSES.md`。CI 在 `ubuntu-latest` 上重新生成后执行 `git diff --exit-code`，生成结果过期会使检查失败；生成脚本覆盖三个发布平台的 Go 模块并集，结果不依赖运行平台。当前生成文件覆盖前端 bundle 中的 Vue、CodeMirror/Lezer、KaTeX、Mermaid、markdown-it、DOMPurify 及其运行时依赖、`mygo-runtime`、`pinyin-pro`、`style-mod`、`w3c-keyname`、`crelt`、`@marijn/find-cluster-break`、`@ayingott/theme`、Tailwind CSS 与 Vite（含其自带依赖声明），以及 Go 二进制中的 MyGo、`purego`、`go-text/typesetting`、`golang.org/x/text`、`golang.org/x/image` 和 Go 标准库；具体版本以生成文件为准。

`package.yml` 和 `release.yml` 在各自平台校验两个声明文件存在且与仓库内容一致；`release.yml` 还核对三个平台的更新归档，Linux 的 `.deb` 和 Windows 的 NSIS 安装包也会检查文件是否装入。不要把声明移出仓库根目录，或只在打包时临时生成而不提交；CI 校验的是仓库内的文件，缺失或过期都会失败。当前额外打包的是 KaTeX 数学字体，其许可随 KaTeX 收录；没有引入 `@ayingott/theme/fonts.css`。若以后引入该主题字体，需要把对应 OFL-1.1 文本加入声明或扩展生成脚本。
