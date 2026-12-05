#!/usr/bin/env python3
"""Reproducible macOS memory verification protocol for Nicole releases.

Runs a fixed, isolated suite against build/<os>-<arch>/Nicole.app (never reads
or writes ~/Library/Application Support/Nicole/) using the same resource
coalition and `footprint` accounting as scripts/measure-memory.py:

  1. idle (3 runs, median total_mb)
  2. typical-writing (single 15 KB doc with frontmatter, table, code block)
  3. multi-image (single doc with 30 local 1024x768 PNGs: top, scrolled, settled)
  4. rich-media (single 15 KB doc with KaTeX + Mermaid)
  5. long-doc-stress (10 x 100 KB = 1 MB: static, 20 tab/mode switches, 60s settle,
     close-all-tabs 60s settle)

macOS only; not intended for CI runners.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import time
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MEASURE_PY = ROOT / "scripts" / "measure-memory.py"

spec = importlib.util.spec_from_file_location("measure_memory", str(MEASURE_PY))
assert spec and spec.loader
mm = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mm)


def make_png(width: int, height: int, r: int, g: int, b: int) -> bytes:
    row = b"\x00" + bytes([r, g, b]) * width
    raw = row * height

    def chunk(tag: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data))
            + tag
            + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(raw, 1))
        + chunk(b"IEND", b"")
    )


def make_doc(idx: int, target_bytes: int, include_rich: bool = False) -> str:
    header = (
        f"---\ntitle: 文档 {idx:02d}\ntags:\n  - 写作\n  - 性能\n---\n\n"
        f"# 章节 {idx:02d}：固定基线样本\n\n"
    )
    rich = ""
    if include_rich:
        rich = (
            "行内公式 $E = mc^2$ 与块级公式：\n\n"
            "$$\n\\int_0^\\infty e^{-x^2} dx = \\frac{\\sqrt{\\pi}}{2}\n$$\n\n"
            "```mermaid\nflowchart LR\n  A[编辑器] --> B[实时预览]\n  B --> C[导出]\n```\n\n"
        )
    chunk = (
        "## 正文段落\n\n"
        "这是一段用于衡量 Markdown 编辑器实时渲染、滚动与多标签切换占用的固定中文测试正文，"
        "包含 **加粗**、*斜体*、`行内代码` 以及 [相对链接](./note-01.md)。\n\n"
        "- [x] 已完成任务条目\n- [ ] 待办任务条目\n\n"
        "| 指标 | 基线 | 说明 |\n| --- | ---: | --- |\n| 空载 | 110 MB | 初始启动 |\n| 正文 | 160 MB | 常规写作 |\n\n"
        "```ts\nexport function greet(name: string): string {\n  return `Hello, ${name}`;\n}\n```\n\n"
    )
    parts = [header, rich]
    total = len((header + rich).encode("utf-8"))
    while total < target_bytes:
        parts.append(chunk)
        total += len(chunk.encode("utf-8"))
    raw = "".join(parts).encode("utf-8")[:target_bytes]
    return raw.decode("utf-8", errors="ignore")


def parse_summary(stdout: str) -> dict[str, str]:
    for line in reversed(stdout.splitlines()):
        if line.startswith("SUMMARY "):
            out: dict[str, str] = {}
            for token in line.split()[1:]:
                if "=" in token:
                    k, v = token.split("=", 1)
                    out[k] = v
            return out
    raise RuntimeError(f"missing SUMMARY line:\n{stdout}")


def run_measure_py(app_path: Path, user_data: str | None = None, wait: int = 10) -> dict[str, str]:
    cmd = ["python3", str(MEASURE_PY), "--app", str(app_path), "--wait", str(wait), "--budget", "9999"]
    if user_data is not None:
        cmd.extend(["--user-data-dir", user_data])
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(f"measure-memory.py failed ({r.returncode}):\n{r.stdout}\n{r.stderr}")
    return parse_summary(r.stdout)


def write_workspace_ud(ud: str, ws: str, tabs: list[str], active: str, extra_settings: dict | None = None) -> None:
    ws = os.path.realpath(ws)
    settings = {
        "theme": "light",
        "editorMode": "live",
        "outlineVisible": False,
        "formatToolbarVisible": False,
        "showAllFiles": True,
        "hideMarkdownExtension": False,
        "sidebarWidth": 252,
        "recentFolders": [ws],
        "expandedFolders": {},
    }
    if extra_settings:
        settings.update(extra_settings)
    with open(os.path.join(ud, "settings.json"), "w", encoding="utf-8") as f:
        json.dump(settings, f, ensure_ascii=False, indent=2)
    with open(os.path.join(ud, "tabs.json"), "w", encoding="utf-8") as f:
        json.dump(
            {
                "roots": {
                    ws: {
                        "tabs": [{"kind": "markdown", "path": p} for p in tabs],
                        "active": active,
                        "recentFiles": tabs[:10],
                    }
                }
            },
            f,
            ensure_ascii=False,
            indent=2,
        )


def sample_live(pid: int) -> dict[str, int | str]:
    cid = mm.coalition_id(pid)
    if cid is None:
        raise RuntimeError(f"failed to read coalition_id for pid {pid}")
    main_mb = mm.measure_pid(pid)
    if main_mb is None:
        raise RuntimeError(f"footprint failed for main pid {pid}")
    by_role = {"gpu": 0, "web": 0, "net": 0, "other": 0}
    web_count = 0
    failed_lookups = 0
    for hpid, comm in mm.list_processes():
        if hpid == pid:
            continue
        bname = os.path.basename(comm)
        if not bname.startswith("com.apple.WebKit."):
            continue
        hcid = mm.coalition_id(hpid)
        if hcid is None:
            failed_lookups += 1
            continue
        if hcid != cid:
            continue
        mb = mm.measure_pid(hpid)
        if mb is None:
            raise RuntimeError(f"footprint failed for helper pid {hpid}")
        role = mm.WEBKIT_ROLES.get(bname, "other")
        by_role[role] += mb
        if role == "web":
            web_count += 1
    if web_count == 0:
        raise RuntimeError(f"no WebContent process attributed to pid {pid}")
    total = main_mb + sum(by_role.values())
    return {
        "total": total,
        "main": main_mb,
        "gpu": by_role["gpu"],
        "web": by_role["web"],
        "net": by_role["net"],
        "attribution": "coalition" if failed_lookups == 0 else "coalition-incomplete",
    }


def osa(script: str, delay: float = 0.25) -> None:
    subprocess.run(["osascript", "-e", script], check=False)
    time.sleep(delay)


def run_live_session(app_exe: Path, ws: str, tabs: list[str], active: str, extra_settings: dict, driver) -> None:
    ud = os.path.realpath(tempfile.mkdtemp(prefix="nicole-proto-ud-"))
    proc = None
    try:
        write_workspace_ud(ud, ws, tabs, active, extra_settings)
        env = os.environ.copy()
        env["NICOLE_USER_DATA_DIR"] = ud
        proc = subprocess.Popen([str(app_exe)], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        time.sleep(8)
        osa(f'tell application "System Events" to set frontmost of first process whose unix id is {proc.pid} to true', 2.0)
        driver(proc.pid, ud)
    finally:
        if proc is not None:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
            time.sleep(0.5)
        shutil.rmtree(ud, ignore_errors=True)


def main() -> int:
    parser = argparse.ArgumentParser(description="Run Nicole's fixed macOS memory verification protocol.")
    parser.add_argument(
        "--app",
        default=str(ROOT / "build" / "darwin-arm64" / "Nicole.app"),
        help="Path to Nicole.app bundle",
    )
    parser.add_argument(
        "--settle-seconds",
        type=int,
        default=60,
        help="Settle delay in seconds after stress and close-all-tabs (default: 60)",
    )
    args = parser.parse_args()
    app_path = Path(args.app).resolve()
    app_exe = app_path / "Contents" / "MacOS" / "Nicole"
    if not app_exe.is_file():
        print(f"ERROR: app binary not found: {app_exe}", file=sys.stderr)
        return 1

    print(f"Protocol app: {app_path}")
    print(f"Settle seconds: {args.settle_seconds}\n")

    # 1. Idle (3 independent runs)
    idle_runs = [run_measure_py(app_path, wait=10) for _ in range(3)]
    idle_totals = [int(r["total_mb"]) for r in idle_runs]
    median_run = sorted(idle_runs, key=lambda r: int(r["total_mb"]))[len(idle_runs) // 2]
    idle_median = int(median_run["total_mb"])
    print(
        f"[1. idle] runs={idle_totals} median={idle_median} MB "
        f"(main={median_run['main_mb']} gpu={median_run['gpu_mb']} "
        f"web={median_run['webcontent_mb']} net={median_run['networking_mb']} "
        f"attr={median_run['attribution']})"
    )

    ws_root = os.path.realpath(tempfile.mkdtemp(prefix="nicole-proto-ws-"))
    try:
        # 2. Typical writing (15 KB doc)
        ws_typ = os.path.join(ws_root, "typical")
        os.makedirs(ws_typ)
        with open(os.path.join(ws_typ, "article.md"), "w", encoding="utf-8") as f:
            f.write(make_doc(1, 15 * 1024))
        ud_typ = os.path.realpath(tempfile.mkdtemp(prefix="nicole-proto-typ-"))
        try:
            write_workspace_ud(ud_typ, ws_typ, ["article.md"], "article.md")
            r = run_measure_py(app_path, user_data=ud_typ, wait=12)
            print(
                f"[2. typical-15KB] total={r['total_mb']} MB "
                f"(main={r['main_mb']} gpu={r['gpu_mb']} web={r['webcontent_mb']} net={r['networking_mb']} attr={r['attribution']})"
            )
        finally:
            shutil.rmtree(ud_typ, ignore_errors=True)

        # 3. Multi-image doc (30 x 1024x768 PNGs)
        ws_img = os.path.join(ws_root, "images")
        os.makedirs(os.path.join(ws_img, "assets"))
        lines = ["# 30 图长文测试\n\n"]
        for i in range(30):
            fname = f"img-{i:02d}.png"
            with open(os.path.join(ws_img, "assets", fname), "wb") as f:
                f.write(make_png(1024, 768, (120 + i * 4) % 256, (150 + i * 3) % 256, (180 + i * 5) % 256))
            lines.append(f"## 图片 {i + 1}\n\n这里是一段间隔说明文字。\n\n![图 {i + 1}](./assets/{fname})\n\n")
        with open(os.path.join(ws_img, "gallery.md"), "w", encoding="utf-8") as f:
            f.write("".join(lines))

        def drive_images(pid: int, _ud: str) -> None:
            s0 = sample_live(pid)
            print(f"[3. multi-image-30x t0-top] {s0}")
            osa('tell application "System Events" to key code 125 using {command down}', 2.0)  # Cmd+Down to EOF
            s1 = sample_live(pid)
            print(f"[3. multi-image-30x after-eof] {s1}")
            time.sleep(15)
            s2 = sample_live(pid)
            print(f"[3. multi-image-30x after-15s] {s2}")

        run_live_session(app_exe, ws_img, ["gallery.md"], "gallery.md", {}, drive_images)

        # 4. Rich media (KaTeX + Mermaid)
        ws_rich = os.path.join(ws_root, "rich")
        os.makedirs(ws_rich)
        with open(os.path.join(ws_rich, "rich.md"), "w", encoding="utf-8") as f:
            f.write(make_doc(1, 15 * 1024, include_rich=True))
        ud_rich = os.path.realpath(tempfile.mkdtemp(prefix="nicole-proto-rich-"))
        try:
            write_workspace_ud(ud_rich, ws_rich, ["rich.md"], "rich.md")
            r = run_measure_py(app_path, user_data=ud_rich, wait=15)
            print(
                f"[4. rich-KaTeX-Mermaid] total={r['total_mb']} MB "
                f"(main={r['main_mb']} gpu={r['gpu_mb']} web={r['webcontent_mb']} net={r['networking_mb']} attr={r['attribution']})"
            )
        finally:
            shutil.rmtree(ud_rich, ignore_errors=True)

        # 5. Long-doc stress (10 x 100 KB = 1 MB) + settle + close-all-tabs settle
        ws10 = os.path.join(ws_root, "stress10")
        os.makedirs(ws10)
        names10 = [f"note-{i:02d}.md" for i in range(1, 11)]
        for i, name in enumerate(names10, 1):
            with open(os.path.join(ws10, name), "w", encoding="utf-8") as f:
                f.write(make_doc(i, 102400))

        def read_editor_mode(ud: str) -> str | None:
            try:
                with open(os.path.join(ud, "settings.json"), "r", encoding="utf-8") as f:
                    return json.load(f).get("editorMode")
            except Exception:
                return None

        def wait_editor_mode(ud: str, expected: str, timeout: float = 2.0) -> str | None:
            deadline = time.monotonic() + timeout
            last = read_editor_mode(ud)
            while last != expected and time.monotonic() < deadline:
                time.sleep(0.05)
                last = read_editor_mode(ud)
            return last

        def read_open_tab_count(ud: str) -> int | None:
            try:
                with open(os.path.join(ud, "tabs.json"), "r", encoding="utf-8") as f:
                    roots = json.load(f).get("roots", {})
                entry = roots.get(ws10)
                if not isinstance(entry, dict):
                    return None
                tabs_list = entry.get("tabs")
                return len(tabs_list) if isinstance(tabs_list, list) else None
            except Exception:
                return None

        def wait_open_tab_count(ud: str, expected: int, timeout: float = 3.0) -> int | None:
            deadline = time.monotonic() + timeout
            last = read_open_tab_count(ud)
            while last != expected and time.monotonic() < deadline:
                time.sleep(0.1)
                last = read_open_tab_count(ud)
            return last

        def drive_stress(pid: int, ud: str) -> None:
            s0 = sample_live(pid)
            print(f"[5. stress-10x100KB t0-static] {s0}")
            mode_cycle = [
                ("2", "immersive"),
                ("3", "source"),
                ("1", "live"),
            ]
            mode_idx = 0
            observed_modes: list[str] = []
            initial_mode = read_editor_mode(ud)
            if initial_mode:
                observed_modes.append(initial_mode)
            peak_sample = s0
            for rnd in range(1, 3):
                for step in range(10):
                    osa('tell application "System Events" to key code 48 using {control down}', 0.35)
                    if step % 3 == 0:
                        key, expected_mode = mode_cycle[mode_idx % len(mode_cycle)]
                        mode_idx += 1
                        osa(
                            f'tell application "System Events" to keystroke "{key}" using {{control down, command down}}',
                            0.35,
                        )
                        actual_mode = wait_editor_mode(ud, expected_mode)
                        if actual_mode and (not observed_modes or observed_modes[-1] != actual_mode):
                            observed_modes.append(actual_mode)
                        if actual_mode != expected_mode:
                            raise RuntimeError(
                                f"mode switch verification failed at rnd={rnd} step={step}: "
                                f"expected={expected_mode} actual={actual_mode}"
                            )
                    if step in (3, 6):
                        sm = sample_live(pid)
                        if int(sm["total"]) > int(peak_sample["total"]):
                            peak_sample = sm
                sr = sample_live(pid)
                if int(sr["total"]) > int(peak_sample["total"]):
                    peak_sample = sr
                print(f"[5. stress-10x100KB after-round-{rnd}] {sr}")
            # Return to live mode before settle so settle compares against live static baseline.
            if read_editor_mode(ud) != "live":
                osa('tell application "System Events" to keystroke "1" using {control down, command down}', 0.35)
                actual_mode = wait_editor_mode(ud, "live")
                if actual_mode and (not observed_modes or observed_modes[-1] != actual_mode):
                    observed_modes.append(actual_mode)
                if actual_mode != "live":
                    raise RuntimeError(f"failed to restore live mode before settle; actual={actual_mode}")
            print(f"[5. stress-10x100KB sampled-max] {peak_sample} observed_modes={observed_modes}")
            time.sleep(args.settle_seconds)
            s_settle = sample_live(pid)
            print(f"[5. stress-10x100KB after-{args.settle_seconds}s-settle] {s_settle}")
            # Close all 10 tabs with Cmd+W and verify tabs.json reports 0 open tabs.
            for _ in range(10):
                osa('tell application "System Events" to keystroke "w" using {command down}', 0.25)
            remaining_tabs = wait_open_tab_count(ud, 0)
            if remaining_tabs != 0:
                raise RuntimeError(f"close-all-tabs verification failed; remaining_tabs={remaining_tabs}")
            time.sleep(args.settle_seconds)
            s_closed = sample_live(pid)
            print(f"[5. stress-10x100KB close-all-after-{args.settle_seconds}s] {s_closed}")

        run_live_session(
            app_exe,
            ws10,
            names10,
            "note-01.md",
            {"outlineVisible": True, "formatToolbarVisible": True},
            drive_stress,
        )
    finally:
        shutil.rmtree(ws_root, ignore_errors=True)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
