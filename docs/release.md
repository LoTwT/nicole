# 发布与自动更新

更新日期：2026-12-30。本文维护 Nicole 的版本规则、两条发布渠道、打标签与发布步骤、更新密钥管理、Release 资产一览和发布后验证清单；本地构建与打包 workflow 的用法见[开发指南](development.md#打包与自动更新)，MyGo 1.0.0-beta.15 的事实与来源见 [MyGo 参考](references/mygo.md#分发)、[自动更新](references/mygo.md#自动更新)和 [GitHub Actions](references/mygo.md#github-actions)。发布由 `LoTwT/nicole` 的 GitHub Releases 承担，也是 MyGo 内置更新的下载源。

## 版本号与两条渠道

- **版本号**：`major.minor.patch`（语义化）。仓库里的 `mygo.config.ts` 保持开发版本 `0.0.0-dev`，发布时**以标签中的版本为准**：Release workflow 从标签取出版本和渠道前缀，通过环境变量 `NICOLE_RELEASE_VERSION` 与 `NICOLE_RELEASE_TAG_PREFIX` 传给 `mygo.config.ts`，不为发版提交版本号改动。
  - 这种方式不向检出目录写入任何过程文件，`git status` 始终干净；Go 的 VCS 戳记因此不会带上 `-modified`，构建日志与 `mygo.App.Version()` 都和标签一致。youkai（MyGo 0.6.2，`mygo.json`）用的是 `git update-index --skip-worktree` 加改写配置；Nicole 不需要这一步。
  - 两个变量必须同时设置；只设置一个时配置加载直接失败。缺省值分别是 `0.0.0-dev` 和 `v`。
- **测试渠道**：标签 `test-v<版本>`（如 `test-v0.0.1`）。发布为**普通 Release**——MyGo 更新器只接受已发布、非草稿、非预发布的版本——但**不设为 latest**，标题与说明注明“测试版，勿用”。测试渠道构建的应用只检查 `test-v` 标签的 Release：`updates.tagPrefix` 为 `test-v`，MyGo 通过 GitHub API 找该前缀下最新的非草稿、非预发布 Release。
- **正式渠道**：标签 `v<版本>`（如 `v0.0.1`）。`updates.tagPrefix` 为 `v` 时，MyGo 把它当作“无前缀”：正式渠道构建读仓库 **latest Release** 的更新清单。因此测试版释放时一律 `--latest=false`，正式版发布时必须 `--latest=true`。
  - **第一个正式版必须以 latest 发布**。GitHub 在仓库没有显式 latest 时，`releases/latest` 会回退到最新发布的非草稿、非预发布 Release；所以在首个 `v*` 之前，唯一的测试版仍可能被 `releases/latest` 当作 latest。测试渠道构建只按 `test-v` 前缀查找，不会读到它；但正式渠道尚无安装时，这个回退不影响任何应用。首个正式版发布后，latest 应恒指向正式版。
- **渠道隔离靠 `updates.tagPrefix`**：前缀由 workflow 按标签写入，应用内嵌的更新源随渠道固定。同一把更新密钥签名两个渠道，公钥自 `0.0.1` 随包内置；晚加或更换公钥需要用户手动重装一次。
- **更新说明**：每个发布版本在 [CHANGELOG.md](../CHANGELOG.md) 有 `## <版本号>` 小节（两个渠道共用同一版本号的小节），小节文字进入该版本的更新清单（`update-*.json` 的 `notes`），即应用内“发现新版本”时显示的说明。**缺失对应小节时发布构建失败**，草稿 job 也会在构建前先检查。

## 更新配置与密钥

`mygo.config.ts` 的 `updates`：

```ts
updates: {
  publicKey: "JUV50KDgCfG2HqXbO0rr+Qrx6xzWTvX59BCg5gGHo+0=",
  github: "LoTwT/nicole",
  tagPrefix: "v", // Release workflow 按标签注入 test-v
}
```

- 公钥与私钥为 Ed25519 对（`mygo keygen` 生成；私钥文件是 `mygo-update.key` 的内容）。**私钥只存于用户的密码管理器和仓库 secret `MYGO_UPDATER_PRIVATE_KEY`，绝不进仓库，也不交给 agent**。丢失私钥会使已安装应用无法再收到更新（搁浅，只能让用户手动重装新公钥的版本）；泄露则任何持有者都能向用户推送任意代码。
- 发布构建必须带 `MYGO_UPDATER_PRIVATE_KEY`；私钥与 `updates.publicKey` 不匹配时构建失败，发布 workflow 缺私钥也会失败。
- 平台签名不新增任何 secret：macOS 使用 ad-hoc 签名，不配置 Developer ID 与公证；Windows 不签名。见[不依赖付费证书的分发路线](#不依赖付费证书的分发路线)。
- 应用侧使用 MyGo 的 `updater.Plugin`（`internal/app/app.go`），提供由 `mygo/ui` 原生绘制的更新窗口和“检查更新…”菜单项；哪些构建能检查更新由 MyGo 决定，见 [MyGo 参考](references/mygo.md#自动更新)。
- 各平台的更新归档、差量和清单由 `mygo build` 生成，发布资产见下表；生成规则见 [MyGo 参考](references/mygo.md#自动更新)。

## 文件关联

`mygo.config.ts` 的 `fileAssociations` 声明 `.md` 为 Markdown 文档，系统因此可以在“打开方式”中列出 Nicole，并把双击的 `.md` 路径交给 `App.OnOpenFile`。打包时 MyGo 会把它写进各平台的安装信息：macOS 的 `Info.plist`（`CFBundleDocumentTypes`）、Windows 安装包的注册表项和 Linux 的 `.desktop` 文件与 MIME 声明。它不改变更新清单、签名或 Release 资产；打包后仍按原检查核对 `.app`、EXE 和 `.deb` 的版本与架构。

发布前手测一次：把测试 `.md` 文件拖到构建出的 `.app` 或从“打开方式”选择 Nicole，确认收到 `app:open-file`；不要用 `/Applications` 里的正式安装来测试开发构建。Windows 和 Linux 的安装后关联仍待实测，见[发布后验证](#发布后验证)。

## 发布步骤

> **MyGo 1.0 首次发版前置门禁（Linux `0.x → 1.0` 升级边界，已于 `v0.0.6` 按方案 ② 确认执行）**：已发布的 `v0.0.1`–`v0.0.5` 由 MyGo 0.10.0（Linux GTK 3 / WebKitGTK 4.1）构建，其更新器不检查系统 GTK 版本且替换二进制前不会创建 `.mygo-previous` 回滚备份；而 MyGo 1.0.0-beta.15 构建的清单会继续输出兼容 0.x 的 `signature`。2026-12-30 发布 `v0.0.6` 前经用户明确确认采用方案 ②：直接在 `v*` 正式渠道发布 MyGo 1.0 构建，并在 [CHANGELOG.md](../CHANGELOG.md) `## 0.0.6` 与 [`scripts/generate-release-downloads.mjs`](../scripts/generate-release-downloads.mjs) 生成的 Release 顶部下载安装区醒目标注最低系统要求升至 **macOS 13+** 与 **Linux GTK 4.14+ / WebKitGTK 6.0**（Ubuntu 24.04+ / Debian 13+，提示 Ubuntu 22.04 / Debian 12 等旧 GTK 3 环境不支持 0.0.6 及后续版本）。

1. 在合并到 `main` 的候选提交上完成发版前 macOS 固定内存协议验收（见[性能预算与测量](specs/performance.md#2-发版前-macos-固定协议门禁)；若本版本改动编辑器内核或标签生命周期，同时执行 30 分钟长时序列），并将结果记入[内存基线](references/memory-baseline.md)。任一红线未达标时阻塞发布，须修复或经用户明确批准调整/豁免。
2. 确认目标版本号已在 [CHANGELOG.md](../CHANGELOG.md) 有小节、相对同一渠道的上一发布版递增，且要发布的提交已合并 `main`；首个正式版的版本号不与测试渠道比较，因此已有 `test-v0.0.2` 时仍可发布 `v0.0.1`。
3. 在合并提交上打标签并推送（由主会话在用户批准后执行）：
   - 正式版：`git tag v0.0.2 && git push origin v0.0.2`
   - 测试版：`git tag test-v0.0.2 && git push origin test-v0.0.2`
4. `Release` workflow（[release.yml](../.github/workflows/release.yml)）由标签触发：
   1. **草稿 job**（`draft-release`）：校验标签（`test-v`/`v` + `major.minor.patch`）、CHANGELOG 小节，并用与构建相同的环境变量求值 `mygo.config.ts`，确认版本、`updates.github`（必须是本仓库）与 `tagPrefix` 正确；随后调用 `gh release view <tag> --json isDraft,url` 检查远端同名 Release（严格区分“Release 不存在”与 API/权限查询失败），若已存在非草稿（`isDraft != true`）的已发布版本则立即失败拒绝，防止覆盖已发布标签；接着执行发布前检查（pre-release checks：`bun run typecheck`、单次 `bunx vite build`、`bun run check:bundle`、`bun run test`、`bun scripts/generate-third-party-licenses.mjs --skip-build` 加 `git diff --exit-code`，以及 `gofmt -l .`、`go vet ./...`、`go test ./...`），通过后再次复核 `isDraft` 状态并创建或复用该标签的草稿 Release，三个平台 job 上传到同一草稿。
   2. **macOS job**（`macos-latest`）：`mygo build -platform darwin/universal -upload`，私钥经 `MYGO_UPDATER_PRIVATE_KEY`，`GH_TOKEN` 供上传；校验 `.app`、DMG、通用架构、`Info.plist` 的 `CFBundleShortVersionString`（macOS 上 `mygo.App.Version()` 直接读取该字段）、`Contents/Resources/Assets.car` 与 `CFBundleIconName=AppIcon`、ad-hoc 签名、两个第三方声明、归档与清单（清单版本等于标签，归档 URL 指向本标签）。
   3. **Windows job**（`ubuntu-latest`，先安装 NSIS 与 7-Zip）：`mygo build -platform windows/amd64 -upload`；校验 EXE、NSIS 安装包（含两个第三方声明）、`install.ps1`、归档与清单。
   4. **Linux job**（`ubuntu-latest`）：`mygo build -platform linux/amd64 -upload`；校验可执行文件、`.deb`（版本字段等于标签，两个声明安装到 `/opt/nicole/`）、`install.sh`、归档与清单。
   5. **发布 job**（`publish`，三个平台都成功后）：一次性下载全部 Release 资产到工作目录（`$sums_dir`），校验资产齐全并核对三份清单的版本与标签，按实际资产重新生成、比对后以 `--clobber` 上传 `SHA256SUMS`，随后单独执行一次仅针对 `SHA256SUMS` 的校验下载（`gh release download <tag> --pattern SHA256SUMS` 到独立目录 `$verify_dir`），通过 `cmp -s` 核对远端文件字节一致并在已下载资产目录执行 `sha256sum -c --strict`（避免重复全量下载安装包与归档）；校验通过后先发布草稿（测试渠道以 `--draft=false --prerelease=false --latest=false` 发布，标题“Nicole <版本>（测试版，勿用）”；正式渠道以 `--draft=false --prerelease=false --latest=true` 发布，标题“Nicole <版本>”），再从已发布 Release 读取最终资产 URL 生成说明顶部的[下载入口](#release-下载入口)并保存，保留原有更新说明（测试渠道在下载表前加警示）。
5. 失败处理：单平台失败可用 “Re-run failed jobs” 重跑，重跑以 `--clobber` 覆盖同一草稿里的同名资产；草稿 job 对同一草稿 Release 幂等（已存在草稿则复用，但若该标签已发布为非草稿则直接拒绝）。发布 job 会在发布前基于一次全量资产下载重新生成并复核 `SHA256SUMS`，上传后再单独回读 `SHA256SUMS` 做严格哈希核验：Release 上没有该文件时直接重建；复核发现缺行时补回，发现平台文件哈希与 MyGo 记录不一致时失败并指出应重跑的平台 job。GitHub Actions 的 “Re-run failed jobs” 会重跑失败的 job 及其下游依赖，单个 job 的 “Re-run job” 也会重跑该 job 及其 dependent jobs（见 [REST API 说明](https://docs.github.com/rest/actions/workflow-runs#re-run-a-job-from-a-workflow-run)），所以按提示重跑平台 job 即可，发布 job 会自动重跑，不需要再手动重跑；不要手动发布草稿。标签或 CHANGELOG 问题需要删远端标签重打（由主会话执行）或补小节后重新推送标签触发；已推送的标签不要在原标签上强推覆盖。
6. **首次发布重点看**：`MYGO_UPDATER_PRIVATE_KEY` 是否就位（否则三个平台在构建/校验阶段失败）；Windows job 的 NSIS 是否安装成功；Linux job 的 `.deb` 是否生成；发布 job 的资产清单是否与下表一致；发布后 latest 是否指向正式版。

Release 资产一览（`<版本>` 为标签版本，表列为 GitHub 上的存储名）：

| 文件 | 说明 |
| --- | --- |
| `nicole-<版本>.dmg` | macOS 通用安装镜像（ad-hoc 签名） |
| `nicole-setup-<版本>-amd64.exe` | Windows NSIS 每用户安装包（未签名） |
| `nicole_<版本>_amd64.deb` | Linux Debian 包（更新边界见[参考](references/mygo.md#自动更新)） |
| `nicole-<版本>-darwin-universal.tar.gz` | macOS 更新归档（签名） |
| `nicole-<版本>-windows-amd64.tar.gz` | Windows 更新归档（签名） |
| `nicole-<版本>-linux-amd64.tar.gz` | Linux 更新归档（签名；`install.sh` 安装用） |
| `update-darwin-universal.json` / `update-windows-amd64.json` / `update-linux-amd64.json` | 各平台更新清单（版本、说明、签名，缓存禁用） |
| `install.sh` / `install.ps1` | 安装脚本（macOS/Linux 共用 `install.sh`） |
| `SHA256SUMS` | 安装包、归档与脚本的 SHA-256 清单 |
| `nicole-<旧>-to-<版本>-<target>.delta` | 差量更新（可选；首版没有） |

两个第三方声明（`THIRD-PARTY-NOTICES.md` 与生成的 `THIRD-PARTY-LICENSES.md`）不单独上传为 Release 资产：它们已内置于三个平台的安装包、`.deb` 和更新归档，安装或解压后即可获得；单独资产不会随安装或更新落到用户机器上，只会增加资产校验与 `SHA256SUMS` 的维护面。`release.yml` 的资产清单因此没有新增项，各平台 job 仍会核对产物内的两个声明。

MyGo 1.0.0-beta.15 的文件名都不含空格（与 0.10.0 / 0.9.0 / 0.7.3 相同；youkai 的 0.6.2 是 `Youkai 0.0.1 arm64.dmg`、`Youkai Setup 0.0.1 amd64.exe`）。GitHub 上传时仍会把文件名中的空格存成 `.`，发布 job 的资产校验因此按“空格转 `.`”后的存储名比对；当前这些名字转换后不变。

## Release 下载入口

Release 说明按“下载安装 → 更新内容”排列。顶部三平台下载表突出系统名称、适用设备与最低系统要求（macOS 13+、Linux GTK 4.14+ / WebKitGTK 6.0）和下载链接，直接链接该版本的 macOS 通用 DMG、Windows x64 EXE 和 Debian 13+ / Ubuntu 24.04+ x64 DEB；表后保留 Linux tar.gz 安装版、旧 GTK 3 环境不兼容提示及两种 Linux 安装方式的升级区别。系统要求与安全提示、`SHA256SUMS` 链接和其他 Assets 说明收进“安装提示与文件校验”折叠区，使用 GitHub 支持的 `<details>` / `<summary>`，并保留标签与 Markdown 正文之间的空行。README 引导用户进入最新正式版的下载表。

`v0.0.1` 已于 2026-11-15 同步该下载表，五个资产链接均返回 HTTP 200；回读确认原有更新说明、12 份资产与 Release 属性保留，latest 仍为 `v0.0.1`。`v0.0.2` 已于 2026-12-01 由修复后的发布 job 自动生成该下载入口，五个资产链接均返回 HTTP 200 且不含 `/untagged-` 链接；`v0.0.3`（2026-12-02）、`v0.0.4`（2026-12-05）、`v0.0.5`（2026-12-07）与 `v0.0.6`（2026-12-30）同样自动生成该下载表，五个资产链接均返回 HTTP 200 且不含 `/untagged-` 链接，详见[发布后验证](#发布后验证)。

[`scripts/generate-release-downloads.mjs`](../scripts/generate-release-downloads.mjs) 读取 GitHub Release API 的 JSON，用资产的 `browser_download_url` 生成下载入口；缺少安装包、Linux 归档或校验文件时失败。发布 job 必须**先发布草稿，再读取 `/releases/tags/<tag>`** 调用该脚本并用 `gh release edit --notes-file` 保存说明——GitHub 的标签接口对草稿返回 404，且草稿阶段资产 URL 使用临时 `/untagged-<hash>/` 路径；发布后执行短重试轮询以吸收 GitHub API 传播延迟，确认 `.draft == false` 且全部资产 URL 已切换为 `/<tag>/`（不含 `/untagged-`）。`<!-- nicole-downloads:start -->` / `<!-- nicole-downloads:end -->` 之间的内容由脚本维护，重跑时替换，原有更新说明保留；测试渠道的警示始终位于下载表之前，且不会因重跑而重复（对早期将警示写在标记块外正文开头的 `test-v*` 说明也会剥离重复项）。

安装包、归档、清单、差量与脚本继续使用原资产名，以保持下载 URL、签名清单、安装脚本和 MyGo 自动更新兼容。优化下载入口不删除或重命名 Assets，也不改写应用内更新清单的 `notes`。调整已发布版本时，只更新目标 Release 的说明，不改标签、latest 或资产。

## 不依赖付费证书的分发路线

首版不购买 Apple Developer Program 或 Windows 代码签名证书，也不新增任何证书相关的 secret。

| 平台 | 路线 | 实际影响 | 状态 |
| --- | --- | --- | --- |
| macOS | MyGo 默认的 ad-hoc 本地签名，不做公证 | 在构建它的 Mac 上可运行；从网络下载到其他 Mac 时可能被 Gatekeeper 阻止。用户可能需要右键“打开”或到“系统设置 → 隐私与安全性”中逐次允许。具体提示与可用操作取决于 macOS 版本和管理策略。 | 部分实测（2026-11-01，Apple Silicon），详见[发布后验证](#发布后验证)。 |
| Windows | 不签名 | 新制品可能出现 SmartScreen 提示；Smart App Control 或设备策略可能直接阻止运行。 | 待实测 |
| Linux | 不签名 | 没有系统级签名检查；`.deb` 只提供手工安装，未配置 apt 软件源。 | — |

- 相关限制来自 MyGo 1.0.0-beta.15 的分发文档和 Apple/Microsoft 的说明：[MyGo 分发](https://mygo.egoist.dev/docs/distribution)、[Apple 打开应用](https://support.apple.com/en-us/102445)、[SmartScreen](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)、[Smart App Control](https://support.microsoft.com/en-us/windows/security/threat-malware-protection/smart-app-control-frequently-asked-questions)。
- 不能把实测结果推断到其他 macOS 版本、受管设备或其他系统；不能把“关闭整机保护”写成安装步骤，也不能承诺无提示启动或所有拦截都有“仍要运行”按钮。
- 需要改善分发信任体验时再评估 Developer ID、公证和 Authenticode；它们不在当前 PR 与首版范围内。这些签名只影响首次打开的信任提示，不改变 MyGo 更新链：更新始终由内置公钥验签。

## Linux 的更新边界

Nicole 同时发布 `.deb` 与 `.tar.gz`；发布说明必须写清两种安装方式分别由谁负责升级，不要承诺 `.deb` 用户会自动收到新版本。两者的安装位置、更新开关和签名校验条件见 [MyGo 参考](references/mygo.md#自动更新)。MyGo 0.9 起默认还会生成 RPM 和 PKGBUILD；`mygo.config.ts` 的 `linux.formats: ["deb"]` 固定只产出 Debian 包，以免改变 Release 资产与 `SHA256SUMS` 的核对范围。

## 发布后验证

以下清单在**真实发布之后**执行。`test-v0.0.1` 与 `test-v0.0.2` 已于 2026-11-01 发布并完成 macOS（Apple Silicon）安装与升级实测；首个正式版 `v0.0.1` 已于 2026-11-15 发布并完成资产、包内容和 latest 核对；`v0.0.2`（2026-12-01）、`v0.0.3`（2026-12-02）、`v0.0.4`（2026-12-05）、`v0.0.5`（2026-12-07）与 `v0.0.6`（2026-12-30）已先后发布，均完成资产、差量包、下载入口、签名清单、包内容与 latest 的只读核对。正式版的原生安装、应用内更新、Windows/Linux 实机交互和签名拒绝仍待实测。

已发布版本（各次 Release workflow 全部成功；均非草稿、非预发布，只有正式版设为 latest）：

| 版本 | Release | 构建提交 | workflow run |
|---|---|---|---|
| `test-v0.0.1` | [test-v0.0.1](https://github.com/LoTwT/nicole/releases/tag/test-v0.0.1) | `b2fac4f` | 41259415237 |
| `test-v0.0.2` | [test-v0.0.2](https://github.com/LoTwT/nicole/releases/tag/test-v0.0.2) | `545fb54` | 41262115772 |
| `v0.0.1` | [v0.0.1](https://github.com/LoTwT/nicole/releases/tag/v0.0.1) | `a8279a8` | [43677184066](https://github.com/LoTwT/nicole/actions/runs/43677184066) |
| `v0.0.2` | [v0.0.2](https://github.com/LoTwT/nicole/releases/tag/v0.0.2) | `7e9c310` | [46601904519](https://github.com/LoTwT/nicole/actions/runs/46601904519) |
| `v0.0.3` | [v0.0.3](https://github.com/LoTwT/nicole/releases/tag/v0.0.3) | `9a64dc0` | [46873421815](https://github.com/LoTwT/nicole/actions/runs/46873421815) |
| `v0.0.4` | [v0.0.4](https://github.com/LoTwT/nicole/releases/tag/v0.0.4) | `5593d2a` | [47499523077](https://github.com/LoTwT/nicole/actions/runs/47499523077) |
| `v0.0.5` | [v0.0.5](https://github.com/LoTwT/nicole/releases/tag/v0.0.5) | `e84549e` | [47763290484](https://github.com/LoTwT/nicole/actions/runs/47763290484) |
| `v0.0.6` | [v0.0.6](https://github.com/LoTwT/nicole/releases/tag/v0.0.6) | `bcc750d` | [52774107162](https://github.com/LoTwT/nicole/actions/runs/52774107162) |

2026-11-01 的安装与升级实测环境：macOS（Apple Silicon），使用 `darwin/universal` 的 DMG。2026-11-15 在 macOS 上只读检查实际下载的正式版产物，未启动或安装应用，也未扩展 Windows/Linux 实机验证。2026-12-01、2026-12-02、2026-12-05、2026-12-07 与 2026-12-30 同样在 macOS（Apple Silicon）上分别只读检查实际下载的 `v0.0.2`、`v0.0.3`、`v0.0.4`、`v0.0.5` 与 `v0.0.6` 产物，未执行原生安装、应用内升级、Windows/Linux 实机交互和签名拒绝测试。

`v0.0.1` 发布后核对结果（2026-11-15）：12 份资产齐全，`SHA256SUMS` 覆盖的 8 份安装包、归档和脚本全部匹配；三份更新清单的版本为 `0.0.1`、URL 指向 `v0.0.1`，说明与该标签的 CHANGELOG 小节一致，三个更新归档均通过内置公钥的 Ed25519 验签。三平台二进制的 Go 构建信息均指向 `a8279a8`，且 `vcs.modified=false`；macOS DMG 的版本、arm64/x86_64 通用架构和 ad-hoc 签名检查通过，Debian 包的版本与 amd64 架构正确。三平台更新归档、macOS DMG 和 Debian 包中的第三方声明与标签源码一致。安装脚本均指向正式 latest；API 确认 latest 为 `v0.0.1`，按测试前缀筛选的最新版本仍为 `test-v0.0.2`，未改动既有测试 Release。

`v0.0.2` 发布后核对结果（2026-12-01，macOS Apple Silicon 只读检查实际下载的产物）：15 份资产齐全（12 份常规资产 + 3 份 `0.0.1→0.0.2` `.delta` 差量包：macOS 约 2.8 MiB / 2,971,223 B，对应完整归档约 19 MiB；Windows 约 1.2 MiB / 1,240,434 B，对应完整归档约 9.6 MiB；Linux 约 1.1 MiB / 1,183,122 B，对应完整归档约 10 MiB），`SHA256SUMS` 覆盖的 11 项记录（8 份安装包、归档和脚本 + 3 份 `.delta` 文件）全部匹配。Release 说明中的 `<!-- nicole-downloads:start -->` 下载入口由修复后的发布 job 自动生成，5 个下载链接均返回 HTTP 200 且不含 `/untagged-` 链接。三份更新清单（`update-*.json`）的 `version` 均为 `0.0.2`、URL 均位于 `/v0.0.2/` 下、`notes` 与 `CHANGELOG.md` 的 `## 0.0.2` 小节逐字一致，且 3 份完整 `.tar.gz` 归档与 3 份 `0.0.1→0.0.2` `.delta` 差量包均通过 `mygo.config.ts` 内置公钥的 Ed25519 SHA-256 摘要验签。三平台二进制（`Nicole`、`Nicole.exe`、`nicole`）的 Go 构建信息均报告 `vcs.revision=7e9c3104e4ad824c84dec69ffefad20f0f26018b` 且 `vcs.modified=false`；macOS DMG 的 `Info.plist` 版本为 `0.0.2`、架构为 `arm64 x86_64` 通用二进制并通过 `codesign --verify --deep --strict` 检查；Debian `.deb` 包元数据为 `Package: nicole`、`Version: 0.0.2`、`Architecture: amd64`；3 份 `.tar.gz` 归档、macOS DMG（`Contents/Resources/`）和 Debian `.deb`（`/opt/nicole/`）内的 `THIRD-PARTY-NOTICES.md` 与 `THIRD-PARTY-LICENSES.md` 均与标签源码一致。`install.sh` 与 `install.ps1` 均指向 `releases/latest`；API 确认 `releases/latest` 为 `v0.0.2`，按 `test-v*` 筛选的最新测试版仍为 `test-v0.0.2`。原生安装、应用内升级执行、Windows/Linux 实机交互和签名拒绝仍待实测。

`v0.0.3` 发布后核对结果（2026-12-02，macOS Apple Silicon 只读检查实际下载的产物）：18 份资产齐全（12 份常规资产 + 6 份 `.delta` 差量包；`0.0.2→0.0.3`：macOS 约 1.0 MiB / 1,061,743 B、Windows 约 346 KiB / 354,032 B、Linux 约 313 KiB / 320,065 B；`0.0.1→0.0.3`：macOS 约 2.8 MiB / 2,961,098 B、Windows 约 1.2 MiB / 1,301,484 B、Linux 约 1.2 MiB / 1,234,814 B；对应完整 `.tar.gz` 归档分别为 macOS 约 19.2 MiB / 20,149,374 B、Windows 约 9.6 MiB / 10,096,149 B、Linux 约 10.1 MiB / 10,564,635 B），`SHA256SUMS` 覆盖的 14 项记录（8 份安装包、归档和脚本 + 6 份 `.delta` 文件）全部匹配 `OK`。Release 说明中的 `<!-- nicole-downloads:start -->` 下载入口已自动生成，5 个下载链接均返回 HTTP 200 且不含 `/untagged-` 链接。三份更新清单（`update-*.json`）的 `version` 均为 `0.0.3`、URL 均位于 `/v0.0.3/` 下、`notes` 与 `CHANGELOG.md` 的 `## 0.0.3` 小节逐字一致，且 3 份完整 `.tar.gz` 归档与 6 份 `.delta` 差量包均通过 `mygo.config.ts` 内置公钥的 Ed25519 SHA-256 摘要验签。三平台二进制（`Nicole` 的 `darwin-arm64` 与 `darwin-x86_64` 切片、`Nicole.exe`、`nicole`）的 Go 构建信息均报告 `vcs.revision=9a64dc010a1e346afa69bf820098b6b3a563aed2` 且 `vcs.modified=false`；macOS DMG（17,131,520 B）的 `Info.plist` 版本为 `0.0.3`、架构为 `arm64 x86_64` 通用二进制并通过 `codesign --verify --deep --strict` 检查；Debian `.deb` 包（10,066,840 B）元数据为 `Package: nicole`、`Version: 0.0.3`、`Architecture: amd64`；3 份 `.tar.gz` 归档、macOS DMG（`Contents/Resources/`）和 Debian `.deb`（`/opt/nicole/`）内的 `THIRD-PARTY-NOTICES.md` 与 `THIRD-PARTY-LICENSES.md` 均与标签源码逐字一致。`install.sh` 与 `install.ps1` 均指向 `releases/latest`；API 确认 `releases/latest` 为 `v0.0.3`，按 `test-v*` 筛选的最新测试版仍为 `test-v0.0.2`。原生安装、应用内升级执行、Windows/Linux 实机交互和签名拒绝仍待实测。

`v0.0.4` 发布后核对结果（2026-12-05，macOS Apple Silicon 只读检查实际下载的产物）：21 份资产齐全（12 份常规资产 + 9 份 `.delta` 差量包；`0.0.3→0.0.4`：macOS 约 1.2 MiB / 1,310,395 B、Windows 约 437 KiB / 447,717 B、Linux 约 403 KiB / 412,921 B；`0.0.2→0.0.4`：macOS 约 1.4 MiB / 1,491,718 B、Windows 约 549 KiB / 562,576 B、Linux 约 526 KiB / 538,781 B；`0.0.1→0.0.4`：macOS 约 2.9 MiB / 3,028,970 B、Windows 约 1.3 MiB / 1,332,365 B、Linux 约 1.2 MiB / 1,282,570 B；对应完整 `.tar.gz` 归档分别为 macOS 约 19.3 MiB / 20,203,854 B、Windows 约 9.6 MiB / 10,118,384 B、Linux 约 10.1 MiB / 10,598,039 B），`SHA256SUMS` 覆盖的 17 项记录（8 份安装包、归档和脚本 + 9 份 `.delta` 文件）全部匹配 `OK`。Release 说明中的 `<!-- nicole-downloads:start -->` 下载入口已自动生成，5 个下载链接均返回 HTTP 200 且不含 `/untagged-` 链接。三份更新清单（`update-*.json`）的 `version` 均为 `0.0.4`、URL 均位于 `/v0.0.4/` 下、`notes` 与 `CHANGELOG.md` 的 `## 0.0.4` 小节逐字一致，且 3 份完整 `.tar.gz` 归档与 9 份 `.delta` 差量包均通过 `mygo.config.ts` 内置公钥的 Ed25519 SHA-256 摘要验签。三平台二进制（`Nicole` 的 `darwin-arm64` 与 `darwin-x86_64` 切片、`Nicole.exe`、`nicole`）的 Go 构建信息均报告 `vcs.revision=5593d2a64f9ef052fb67bf52d15f61a65d5f4bee` 且 `vcs.modified=false`；macOS DMG（17,136,128 B）的 `Info.plist` 版本为 `0.0.4`、架构为 `arm64 x86_64` 通用二进制并通过 `codesign --verify --deep --strict` 检查；Debian `.deb` 包（10,099,716 B）元数据为 `Package: nicole`、`Version: 0.0.4`、`Architecture: amd64`；3 份 `.tar.gz` 归档、macOS DMG（`Contents/Resources/`）和 Debian `.deb`（`/opt/nicole/`）内的 `THIRD-PARTY-NOTICES.md` 与 `THIRD-PARTY-LICENSES.md` 均与标签源码逐字一致。`install.sh` 与 `install.ps1` 均指向 `releases/latest`；API 确认 `releases/latest` 为 `v0.0.4`，按 `test-v*` 筛选的最新测试版仍为 `test-v0.0.2`。原生安装、应用内升级执行、Windows/Linux 实机交互和签名拒绝仍待实测。

`v0.0.5` 发布后核对结果（2026-12-07，macOS Apple Silicon 只读检查实际下载的产物）：21 份资产齐全（12 份常规资产 + 9 份 `.delta` 差量包；`0.0.4→0.0.5`：macOS 约 906 KiB / 928,000 B、Windows 约 297 KiB / 304,619 B、Linux 约 274 KiB / 280,944 B；`0.0.3→0.0.5`：macOS 约 1.4 MiB / 1,450,116 B、Windows 约 498 KiB / 509,882 B、Linux 约 476 KiB / 487,044 B；`0.0.2→0.0.5`：macOS 约 1.4 MiB / 1,463,963 B、Windows 约 523 KiB / 535,605 B、Linux 约 494 KiB / 505,848 B；对应完整 `.tar.gz` 归档分别为 macOS 约 19.3 MiB / 20,235,792 B、Windows 约 9.7 MiB / 10,129,789 B、Linux 约 10.1 MiB / 10,608,324 B），`SHA256SUMS` 覆盖的 17 项记录（8 份安装包、归档和脚本 + 9 份 `.delta` 文件）全部匹配 `OK`。Release 说明中的 `<!-- nicole-downloads:start -->` 下载入口已自动生成，5 个下载链接均返回 HTTP 200 且不含 `/untagged-` 链接。三份更新清单（`update-*.json`）的 `version` 均为 `0.0.5`、URL 均位于 `/v0.0.5/` 下、`notes` 与 `CHANGELOG.md` 的 `## 0.0.5` 小节逐字一致，且 3 份完整 `.tar.gz` 归档与 9 份 `.delta` 差量包均通过 `mygo.config.ts` 内置公钥的 Ed25519 SHA-256 摘要验签。三平台二进制（`Nicole` 的 `darwin-arm64` 与 `darwin-x86_64` 切片、`Nicole.exe`、`nicole`）的 Go 构建信息均报告 `vcs.revision=e84549ed04bdf2a2dca8318f929a0ee5ebbc976c` 且 `vcs.modified=false`；macOS DMG（17,206,272 B）的 `Info.plist` 版本为 `0.0.5`、架构为 `arm64 x86_64` 通用二进制并通过 `codesign --verify --deep --strict` 检查；Debian `.deb` 包（10,109,604 B）元数据为 `Package: nicole`、`Version: 0.0.5`、`Architecture: amd64`；3 份 `.tar.gz` 归档、macOS DMG（`Contents/Resources/`）和 Debian `.deb`（`/opt/nicole/`）内的 `THIRD-PARTY-NOTICES.md` 与 `THIRD-PARTY-LICENSES.md` 均与标签源码逐字一致。`install.sh` 与 `install.ps1` 均指向 `releases/latest`；API 确认 `releases/latest` 为 `v0.0.5`，按 `test-v*` 筛选的最新测试版仍为 `test-v0.0.2`。原生安装、应用内升级执行、Windows/Linux 实机交互和签名拒绝仍待实测。

`v0.0.6` 发布后核对结果（2026-12-30，macOS Apple Silicon 只读检查实际下载的产物）：21 份资产齐全（12 份常规资产 + 9 份 `.delta` 差量包；`0.0.5→0.0.6`：macOS 约 12.3 MiB / 12,907,466 B、Windows 约 5.6 MiB / 5,913,103 B、Linux 约 6.2 MiB / 6,470,598 B；`0.0.4→0.0.6`：macOS 约 12.3 MiB / 12,933,521 B、Windows 约 5.6 MiB / 5,922,954 B、Linux 约 6.2 MiB / 6,485,929 B；`0.0.3→0.0.6`：macOS 约 12.4 MiB / 12,982,179 B、Windows 约 5.7 MiB / 5,937,989 B、Linux 约 6.2 MiB / 6,495,255 B；对应完整 `.tar.gz` 归档分别为 macOS 约 24.3 MiB / 25,439,160 B、Windows 约 11.8 MiB / 12,413,626 B、Linux 约 12.2 MiB / 12,804,966 B；因底层运行时由 MyGo 0.10.0 升至 1.0.0-beta.15 并内嵌 Liquid Glass `Assets.car`，跨主版本差量包体积较 0.x 同系小版本显著增大），`SHA256SUMS` 覆盖的 17 项记录（8 份安装包、归档和脚本 + 9 份 `.delta` 文件）全部匹配 `OK`。Release 说明中的 `<!-- nicole-downloads:start -->` 下载入口已自动生成（标注 macOS 13+ 与 Linux GTK 4.14+ / WebKitGTK 6.0 最低系统要求），5 个下载链接均返回 HTTP 200 且不含 `/untagged-` 链接。三份更新清单（`update-*.json`）的 `version` 均为 `0.0.6`、URL 均位于 `/v0.0.6/` 下、`notes` 与 `CHANGELOG.md` 的 `## 0.0.6` 小节逐字一致、均附带 MyGo 1.0 `signature2`，且 3 份完整 `.tar.gz` 归档与 9 份 `.delta` 差量包均通过 `mygo.config.ts` 内置公钥的 Ed25519 SHA-256 摘要验签。三平台二进制（`Nicole` 的 `darwin-arm64` 与 `darwin-x86_64` 切片、`Nicole.exe`、`nicole`）的 Go 构建信息均报告 `vcs.revision=bcc750d0c4b9597c19f4628b7181d54be9d2d0a3` 且 `vcs.modified=false`；macOS DMG（20,705,792 B）的 `Info.plist` 版本为 `0.0.6`、`CFBundleIconName=AppIcon`、`LSMinimumSystemVersion=13.0`、内含非空 `Contents/Resources/Assets.car`、架构为 `arm64 x86_64` 通用二进制并通过 `codesign --verify --deep --strict` 检查；Debian `.deb` 包（12,247,736 B，Windows NSIS 安装包为 9,882,151 B）元数据为 `Package: nicole`、`Version: 0.0.6`、`Architecture: amd64`、`Depends: libgtk-4-1 (>= 4.14), libwebkitgtk-6.0-4`；3 份 `.tar.gz` 归档、macOS DMG（`Contents/Resources/`）和 Debian `.deb`（`/opt/nicole/`）内的 `THIRD-PARTY-NOTICES.md` 与 `THIRD-PARTY-LICENSES.md` 均与标签源码逐字一致。`install.sh` 与 `install.ps1` 均指向 `releases/latest`；API 确认 `releases/latest` 为 `v0.0.6`，按 `test-v*` 筛选的最新测试版仍为 `test-v0.0.2`。原生安装、应用内升级执行、Windows/Linux 实机交互和签名拒绝仍待实测。

- **资产核对** — 实测（2026-11-01，`test-v0.0.1`/`test-v0.0.2`）：两个 Release 的全部资产已下载并逐个核对 `SHA256SUMS`，全部一致；三个平台的 `update-*.json` 版本与 URL 都指向对应标签。
- **第三方声明**：包内内容已按上文核对，安装后路径待实测。macOS 检查 `Nicole.app/Contents/Resources/` 下的 `THIRD-PARTY-NOTICES.md` 与 `THIRD-PARTY-LICENSES.md`；Windows 检查 `%LOCALAPPDATA%\Programs\Nicole\`（或用户选择的安装目录）下的两个文件；Linux 检查 `/opt/nicole/` 下的两个文件和 `.tar.gz` 顶层。内容应与标签源码的同名文件一致；平台 job 已自动核对产物，这里确认安装后的实际路径。
- **版本与渠道** — 部分实测（2026-11-01，macOS）：
  1. 实测确认测试版 0.0.1 能检测到 `test-v0.0.2`；测试版不读取正式版、正式版只检测最新正式版、首个正式版发布后测试版不会成为 `latest`：待实测。
  2. 2026-11-15 已确认 `releases/latest` API 指向首个正式版 `v0.0.1`，2026-12-01 已确认 `releases/latest` 更新为 `v0.0.2`，2026-12-02 已确认 `releases/latest` 更新为 `v0.0.3`，2026-12-05 已确认 `releases/latest` 更新为 `v0.0.4`，2026-12-07 已确认 `releases/latest` 更新为 `v0.0.5`，2026-12-30 已确认 `releases/latest` 更新为 `v0.0.6`，测试前缀下最新仍为 `test-v0.0.2`；两类应用实际检查更新时的渠道隔离与实机升级仍待实测。
  - 无正式版期间，`releases/latest` 依次返回 `test-v0.0.1` 和 `test-v0.0.2`，与[上文](#版本号与两条渠道)的首个正式版前回退说明一致。
- **检测与说明** — 部分实测（2026-11-01，macOS）：0.0.1 的“检查更新…”窗口显示 0.0.2 和 CHANGELOG 中的说明；更新后的 0.0.2 在启动约 13 秒后自动检查了一次（`updater.json` 的 `lastCheck` 与进程启动时间的差值）。启动后自动检查发现新版本并显示版本号和说明：待实测。
  - 测试提示：0.0.1 在 0.0.2 发布前已启动，启动时的检查已经做过，所以本次没有自动弹窗；验证升级要在新版本发布后重启旧版本并等待启动检查完成，或直接使用“检查更新…”。检查周期见 [MyGo 参考](references/mygo.md#自动更新)。
  - 说明文字与 CHANGELOG 小节逐字一致：待实测。
- **安装与重启** — 部分实测（2026-11-01，macOS）：
  1. 从 0.0.1 安装 0.0.2 后应用自动重启，界面显示 v0.0.2，与标签一致（后续发布可在设置页“关于”分组核对正在运行的版本号）；`Info.plist` 版本核对待实测。Windows 的文件属性或“应用和功能”、Linux 的可执行文件与菜单显示待实测。
  2. 更新后用户数据、窗口状态和历史记录保留：待实测。
  3. Windows 的 NSIS 安装目录（`%LOCALAPPDATA%\Programs\Nicole`）可写，以及原地更新后“应用和功能”里的 `DisplayVersion` 刷新（MyGo `v0.11.0+` / `1.0.0-beta.15` 已内置在 `InstallLocation` 匹配时自动刷新并在回滚时恢复，见[参考](references/mygo.md#自动更新)）：待实测。
- **文件关联** — 部分实测（2026-11-01，macOS 构建出的 `.app`）：用 `open -a <构建出的 .app> <临时 .md>` 打开，页面状态栏显示收到的绝对路径；Windows 注册表关联、Linux MIME 关联和未安装时的“打开方式”列表：待实测。
- **签名拒绝**：待实测。篡改清单或换密钥的归档应安装失败并显示错误，应用继续运行原版本。可用[开发指南](development.md#自动更新的本地演练)的一次性测试密钥对演练，勿用正式密钥。
- **macOS Gatekeeper** — 实测（2026-11-01，macOS Apple Silicon）：从浏览器下载的 `test-v0.0.1` DMG 安装后，首次打开被 Gatekeeper 拦截；在“系统设置 → 隐私与安全性”选择“仍要打开”后可以正常运行。更新到 `test-v0.0.2` 后打开没有再被拦截。其他 macOS 版本与受管设备待实测。
- **Windows SmartScreen**：待实测。首次运行安装包与更新后的 EXE 是否出现 SmartScreen、能否继续，需记录系统版本和策略；受管设备可能直接阻止。
- **Linux**：待实测。按[参考](references/mygo.md#自动更新)区分两种安装方式：`.tar.gz`/`install.sh` 版应能检测并安装更新；`.deb` 版不应出现后台更新检查。
- **差量更新**（从第二个版本起）— 部分实测（2026-11-01，2026-12-01、2026-12-02、2026-12-05、2026-12-07、2026-12-30 补充正式版只读核对）：`test-v0.0.2` 为三个平台各生成了 0.0.1→0.0.2 的差量包（macOS 约 25KB，完整归档约 10MB）；正式版 `v0.0.2` 已为三个平台生成并签名了 `0.0.1→0.0.2` `.delta` 差量包（macOS 约 2.8 MiB / 2,971,223 B、Windows 约 1.2 MiB / 1,240,434 B、Linux 约 1.1 MiB / 1,183,122 B），正式版 `v0.0.3` 已为三个平台生成并签名了 `0.0.2→0.0.3`（macOS 约 1.0 MiB / 1,061,743 B、Windows 约 346 KiB / 354,032 B、Linux 约 313 KiB / 320,065 B）与 `0.0.1→0.0.3`（macOS 约 2.8 MiB / 2,961,098 B、Windows 约 1.2 MiB / 1,301,484 B、Linux 约 1.2 MiB / 1,234,814 B）共 6 份 `.delta` 差量包，正式版 `v0.0.4` 已为三个平台生成并签名了 `0.0.3→0.0.4`（macOS 约 1.2 MiB / 1,310,395 B、Windows 约 437 KiB / 447,717 B、Linux 约 403 KiB / 412,921 B）、`0.0.2→0.0.4`（macOS 约 1.4 MiB / 1,491,718 B、Windows 约 549 KiB / 562,576 B、Linux 约 526 KiB / 538,781 B）与 `0.0.1→0.0.4`（macOS 约 2.9 MiB / 3,028,970 B、Windows 约 1.3 MiB / 1,332,365 B、Linux 约 1.2 MiB / 1,282,570 B）共 9 份 `.delta` 差量包，正式版 `v0.0.5` 已为三个平台生成并签名了 `0.0.4→0.0.5`（macOS 约 906 KiB / 928,000 B、Windows 约 297 KiB / 304,619 B、Linux 约 274 KiB / 280,944 B）、`0.0.3→0.0.5`（macOS 约 1.4 MiB / 1,450,116 B、Windows 约 498 KiB / 509,882 B、Linux 约 476 KiB / 487,044 B）与 `0.0.2→0.0.5`（macOS 约 1.4 MiB / 1,463,963 B、Windows 约 523 KiB / 535,605 B、Linux 约 494 KiB / 505,848 B）共 9 份 `.delta` 差量包，正式版 `v0.0.6` 已为三个平台生成并签名了 `0.0.5→0.0.6`（macOS 约 12.3 MiB / 12,907,466 B、Windows 约 5.6 MiB / 5,913,103 B、Linux 约 6.2 MiB / 6,470,598 B）、`0.0.4→0.0.6`（macOS 约 12.3 MiB / 12,933,521 B、Windows 约 5.6 MiB / 5,922,954 B、Linux 约 6.2 MiB / 6,485,929 B）与 `0.0.3→0.0.6`（macOS 约 12.4 MiB / 12,982,179 B、Windows 约 5.7 MiB / 5,937,989 B、Linux 约 6.2 MiB / 6,495,255 B）共 9 份 `.delta` 差量包，均通过 `SHA256SUMS` 与内置公钥的 Ed25519 验签。按[参考](references/mygo.md#自动更新)实机核对差量下载、应用更新与整包回退：待实测。
