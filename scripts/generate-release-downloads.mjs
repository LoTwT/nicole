import { readFileSync } from "node:fs";

const release = JSON.parse(readFileSync(process.argv[2], "utf8"));
const match = /^(test-v|v)(\d+\.\d+\.\d+)$/.exec(release.tag_name);
if (!match) throw new Error(`Unsupported release tag: ${release.tag_name}`);

const [, prefix, version] = match;
const [start, end] = ["<!-- nicole-downloads:start -->", "<!-- nicole-downloads:end -->"];
const testWarning = "测试版，勿用：此版本只用于自动更新渠道的联调，正式使用请安装最新正式版。";
const download = (name) => release.assets.find((a) => a.name === name)?.browser_download_url ?? (() => { throw new Error(`Missing download asset: ${name}`); })();

let body = release.body ?? "";
const sIdx = body.indexOf(start);
if (sIdx !== -1) {
  const eIdx = body.indexOf(end, sIdx);
  if (eIdx === -1) throw new Error("Unclosed Nicole downloads section");
  body = body.slice(0, sIdx) + body.slice(eIdx + end.length);
}
body = body.trim();
if (prefix === "test-v" && body.startsWith(testWarning)) body = body.slice(testWarning.length).trimStart();

const lines = [
  start,
  ...(prefix === "test-v" ? [testWarning, ""] : []),
  "## 下载安装\n\n| 系统 | 适用设备与系统要求 | 安装包 |\n| --- | --- | --- |",
  `| **macOS** | Apple Silicon / Intel 通用（macOS 13+） | **[下载 DMG](${download(`nicole-${version}.dmg`)})** |`,
  `| **Windows** | x64（Intel / AMD） | **[下载 EXE](${download(`nicole-setup-${version}-amd64.exe`)})** |`,
  `| **Linux** | Debian 13+ / Ubuntu 24.04+ · x64（GTK 4.14+ / WebKitGTK 6.0） | **[下载 DEB](${download(`nicole_${version}_amd64.deb`)})** |`,
  `\nLinux 也可使用 [tar.gz 安装版](${download(`nicole-${version}-linux-amd64.tar.gz`)})（x64，要求 GTK 4.14+ 与 WebKitGTK 6.0，支持应用内更新）；DEB 安装版需手动升级。Ubuntu 22.04、Debian 12 等旧 GTK 3 环境不支持 0.0.6 及后续版本。\n\n<details>\n<summary>安装提示与文件校验</summary>\n`,
  "- **macOS**：要求 macOS 13.0 及以上；安装包使用 ad-hoc 签名且未公证，首次打开可能出现系统安全提示。\n- **Windows**：安装包未签名，首次打开可能出现系统安全提示。\n- **Linux**：要求 `libgtk-4-1 (>= 4.14)` 与 `libwebkitgtk-6.0-4`（如 Ubuntu 24.04+、Debian 13+）。",
  `- **文件校验**：下载 [SHA256SUMS](${download("SHA256SUMS")})，核对下载文件的 SHA-256。\n\n下方 Assets 还包含自动更新清单、更新归档和安装脚本；直接安装请使用上面的链接。\n\n</details>\n\n## 更新内容`,
  end,
  "",
  body,
];
process.stdout.write(`${lines.join("\n").trimEnd()}\n`);
