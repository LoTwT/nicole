import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

function runGenerator(payload) {
  const dir = mkdtempSync(join(tmpdir(), "nicole-rel-dl-"));
  try {
    const file = join(dir, "release.json");
    writeFileSync(file, JSON.stringify(payload), "utf8");
    return execFileSync("node", ["scripts/generate-release-downloads.mjs", file], { encoding: "utf8" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function makeAssets(tag, version) {
  const base = `https://github.com/LoTwT/nicole/releases/download/${tag}`;
  return [
    `nicole-${version}.dmg`,
    `nicole-setup-${version}-amd64.exe`,
    `nicole_${version}_amd64.deb`,
    `nicole-${version}-linux-amd64.tar.gz`,
    "SHA256SUMS",
  ].map((name) => ({ name, browser_download_url: `${base}/${name}` }));
}

describe("generate-release-downloads.mjs", () => {
  it("renders v0.0.6 download table with macOS 13+ and Linux GTK 4.14+ / WebKitGTK 6.0 requirements and replaces existing block idempotently", () => {
    const first = runGenerator({
      tag_name: "v0.0.6",
      body: "What's Changed\n- PR #122",
      assets: makeAssets("v0.0.6", "0.0.6"),
    });
    expect(first).toContain("<!-- nicole-downloads:start -->");
    expect(first).toContain("Apple Silicon / Intel 通用（macOS 13+）");
    expect(first).toContain("Debian 13+ / Ubuntu 24.04+ · x64（GTK 4.14+ / WebKitGTK 6.0）");
    expect(first).toContain("Ubuntu 22.04、Debian 12 等旧 GTK 3 环境不支持 0.0.6 及后续版本。");
    expect(first).toContain("https://github.com/LoTwT/nicole/releases/download/v0.0.6/nicole-0.0.6.dmg");
    expect(first).toContain("What's Changed\n- PR #122\n");

    const rerun = runGenerator({
      tag_name: "v0.0.6",
      body: first,
      assets: makeAssets("v0.0.6", "0.0.6"),
    });
    expect(rerun).toBe(first);
  });

  it("prepends and deduplicates the test-channel warning for test-v* tags", () => {
    const warning = "测试版，勿用：此版本只用于自动更新渠道的联调，正式使用请安装最新正式版。";
    const out = runGenerator({
      tag_name: "test-v0.0.6",
      body: `${warning}\n\nTesting notes`,
      assets: makeAssets("test-v0.0.6", "0.0.6"),
    });
    expect(out.split(warning)).toHaveLength(2);
    expect(out).toContain("Testing notes\n");
  });
});
