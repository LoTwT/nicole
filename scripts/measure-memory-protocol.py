#!/usr/bin/env python3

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

BUDGET_IDLE_MB = 120
BUDGET_TYPICAL_MB = 180
BUDGET_IMAGE_DELTA_MB = 30
BUDGET_RICH_MB = 240
BUDGET_STRESS_PEAK_MB = 320
BUDGET_STRESS_SETTLE_MB = 240
BUDGET_CLOSE_ALL_MB = 230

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
    summary = parse_summary(r.stdout)
    if summary.get("attribution") != "coalition":
        raise RuntimeError(f"non-coalition attribution in measure-memory.py: {summary.get('attribution')}")
    return summary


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
    for hpid, bname in mm.list_webkit_processes().items():
        if hpid == pid or not mm.pid_alive(hpid):
            continue
        hcid = mm.coalition_id(hpid)
        if hcid is None:
            if not mm.pid_alive(hpid):
                continue
            failed_lookups += 1
            continue
        if hcid != cid:
            continue
        mb = mm.measure_pid(hpid)
        if mb is None:
            if not mm.pid_alive(hpid):
                continue
            raise RuntimeError(f"footprint failed for helper pid {hpid} ({bname})")
        role = mm.WEBKIT_ROLES.get(bname, "other")
        by_role[role] += mb
        if role == "web":
            web_count += 1
    if failed_lookups > 0:
        raise RuntimeError(
            f"coalition attribution incomplete for pid {pid} (failed_lookups={failed_lookups})"
        )
    if web_count == 0:
        raise RuntimeError(f"no WebContent process attributed to pid {pid}")
    total = main_mb + sum(by_role.values())
    return {
        "total": total,
        "main": main_mb,
        "gpu": by_role["gpu"],
        "web": by_role["web"],
        "net": by_role["net"],
        "other": by_role["other"],
        "attribution": "coalition",
    }


def osa(script: str, delay: float = 0.25) -> str:
    r = subprocess.run(["osascript", "-e", script], capture_output=True, text=True)
    if r.returncode != 0:
        detail = (r.stderr or r.stdout).strip()
        raise RuntimeError(f"osascript failed ({r.returncode}): {detail}\nscript: {script}")
    time.sleep(delay)
    return r.stdout.strip()


def read_root_tabs_entry(ud: str, ws: str) -> dict | None:
    try:
        with open(os.path.join(ud, "tabs.json"), "r", encoding="utf-8") as f:
            roots = json.load(f).get("roots", {})
        entry = roots.get(os.path.realpath(ws))
        return entry if isinstance(entry, dict) else None
    except Exception:
        return None


def wait_tab_eof_snapshot(ud: str, ws: str, rel_path: str, timeout: float = 3.0) -> tuple[int, int]:
    deadline = time.monotonic() + timeout
    best_pos = 0
    best_line = 0
    while time.monotonic() < deadline:
        entry = read_root_tabs_entry(ud, ws)
        if entry is not None:
            tabs_list = entry.get("tabs")
            if isinstance(tabs_list, list):
                for item in tabs_list:
                    if not isinstance(item, dict) or item.get("path") != rel_path:
                        continue
                    line = item.get("scrollTopLine")
                    if isinstance(line, int):
                        best_line = max(best_line, line)
                    sel = item.get("selection")
                    if isinstance(sel, dict):
                        ranges = sel.get("ranges")
                        if isinstance(ranges, list):
                            for rng in ranges:
                                if isinstance(rng, dict):
                                    for key in ("head", "anchor"):
                                        pos = rng.get(key)
                                        if isinstance(pos, int):
                                            best_pos = max(best_pos, pos)
                    if best_pos > 0 and best_line > 1:
                        return best_pos, best_line
        time.sleep(0.05)
    return best_pos, best_line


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
    default_bundle = ROOT / mm.default_app_path()
    parser = argparse.ArgumentParser(description="Run Nicole's fixed macOS memory verification protocol.")
    parser.add_argument(
        "--app",
        default=str(default_bundle),
        help="Path to Nicole.app bundle",
    )
    parser.add_argument(
        "--settle-seconds",
        type=int,
        default=60,
        help="Settle delay in seconds after stress and close-all-tabs (default: 60)",
    )
    args = parser.parse_args()
    if args.settle_seconds <= 0:
        print(f"ERROR: --settle-seconds must be positive, got: {args.settle_seconds}", file=sys.stderr)
        return 1
    app_path, app_exe = mm.resolve_app(args.app)

    print(f"Protocol app: {app_path}")
    print(f"Settle seconds: {args.settle_seconds}\n")

    budget_checks: list[tuple[str, int, int]] = []

    def record_budget(label: str, actual: int, limit: int) -> None:
        budget_checks.append((label, actual, limit))

    idle_runs = [run_measure_py(app_path, wait=10) for _ in range(3)]
    idle_totals = [int(r["total_mb"]) for r in idle_runs]
    median_run = sorted(idle_runs, key=lambda r: int(r["total_mb"]))[len(idle_runs) // 2]
    idle_median = int(median_run["total_mb"])
    record_budget("idle_median_mb", idle_median, BUDGET_IDLE_MB)
    print(
        f"[1. idle] runs={idle_totals} median={idle_median} MB / budget={BUDGET_IDLE_MB} MB "
        f"(main={median_run['main_mb']} gpu={median_run['gpu_mb']} "
        f"web={median_run['webcontent_mb']} net={median_run['networking_mb']} "
        f"attr={median_run['attribution']})"
    )

    ws_root = os.path.realpath(tempfile.mkdtemp(prefix="nicole-proto-ws-"))
    try:
        ws_typ = os.path.join(ws_root, "typical")
        os.makedirs(ws_typ)
        with open(os.path.join(ws_typ, "article.md"), "w", encoding="utf-8") as f:
            f.write(make_doc(1, 15 * 1024))
        ud_typ = os.path.realpath(tempfile.mkdtemp(prefix="nicole-proto-typ-"))
        try:
            write_workspace_ud(ud_typ, ws_typ, ["article.md"], "article.md")
            r = run_measure_py(app_path, user_data=ud_typ, wait=12)
            typical_mb = int(r["total_mb"])
            record_budget("typical_15kb_mb", typical_mb, BUDGET_TYPICAL_MB)
            print(
                f"[2. typical-15KB] total={typical_mb} MB / budget={BUDGET_TYPICAL_MB} MB "
                f"(main={r['main_mb']} gpu={r['gpu_mb']} web={r['webcontent_mb']} net={r['networking_mb']} attr={r['attribution']})"
            )
        finally:
            shutil.rmtree(ud_typ, ignore_errors=True)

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

        def drive_images(pid: int, ud: str) -> None:
            s0 = sample_live(pid)
            print(f"[3. multi-image-30x t0-top] {s0}")
            osa('tell application "System Events" to key code 125 using {command down}', 2.0)
            s1 = sample_live(pid)
            print(f"[3. multi-image-30x after-eof] {s1}")
            time.sleep(15)
            s2 = sample_live(pid)
            image_delta = max(int(s1["total"]), int(s2["total"])) - int(s0["total"])
            record_budget("multi_image_eof_delta_mb", image_delta, BUDGET_IMAGE_DELTA_MB)
            print(
                f"[3. multi-image-30x after-15s] {s2} "
                f"delta={image_delta} MB / budget={BUDGET_IMAGE_DELTA_MB} MB"
            )
            osa('tell application "System Events" to keystroke "," using {command down}', 0.6)
            eof_pos, eof_line = wait_tab_eof_snapshot(ud, ws_img, "gallery.md")
            if eof_pos <= 0 or eof_line <= 1:
                raise RuntimeError(
                    f"Cmd+Down EOF progression verification failed: selection_pos={eof_pos}, scroll_top_line={eof_line}"
                )

        run_live_session(app_exe, ws_img, ["gallery.md"], "gallery.md", {}, drive_images)

        ws_rich = os.path.join(ws_root, "rich")
        os.makedirs(ws_rich)
        with open(os.path.join(ws_rich, "rich.md"), "w", encoding="utf-8") as f:
            f.write(make_doc(1, 15 * 1024, include_rich=True))
        ud_rich = os.path.realpath(tempfile.mkdtemp(prefix="nicole-proto-rich-"))
        try:
            write_workspace_ud(ud_rich, ws_rich, ["rich.md"], "rich.md")
            r = run_measure_py(app_path, user_data=ud_rich, wait=15)
            rich_mb = int(r["total_mb"])
            record_budget("rich_katex_mermaid_mb", rich_mb, BUDGET_RICH_MB)
            print(
                f"[4. rich-KaTeX-Mermaid] total={rich_mb} MB / budget={BUDGET_RICH_MB} MB "
                f"(main={r['main_mb']} gpu={r['gpu_mb']} web={r['webcontent_mb']} net={r['networking_mb']} attr={r['attribution']})"
            )
        finally:
            shutil.rmtree(ud_rich, ignore_errors=True)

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

        def read_active_tab(ud: str) -> str | None:
            entry = read_root_tabs_entry(ud, ws10)
            if entry is None:
                return None
            active_name = entry.get("active")
            return active_name if isinstance(active_name, str) else None

        def wait_active_tab(ud: str, expected: str, timeout: float = 2.5) -> str | None:
            deadline = time.monotonic() + timeout
            last = read_active_tab(ud)
            while last != expected and time.monotonic() < deadline:
                time.sleep(0.05)
                last = read_active_tab(ud)
            return last

        def read_open_tab_count(ud: str) -> int | None:
            entry = read_root_tabs_entry(ud, ws10)
            if entry is None:
                return None
            tabs_list = entry.get("tabs")
            return len(tabs_list) if isinstance(tabs_list, list) else None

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
            tab_idx = 0
            observed_modes: list[str] = []
            observed_tabs: list[str] = []
            initial_mode = read_editor_mode(ud)
            if initial_mode:
                observed_modes.append(initial_mode)
            initial_tab = read_active_tab(ud)
            if initial_tab:
                observed_tabs.append(initial_tab)
            peak_sample = s0
            for rnd in range(1, 3):
                for step in range(10):
                    osa('tell application "System Events" to key code 48 using {control down}', 0.35)
                    tab_idx = (tab_idx + 1) % len(names10)
                    if step % 3 == 0:
                        expected_tab = names10[tab_idx]
                        actual_tab = wait_active_tab(ud, expected_tab)
                        if actual_tab and (not observed_tabs or observed_tabs[-1] != actual_tab):
                            observed_tabs.append(actual_tab)
                        if actual_tab != expected_tab:
                            raise RuntimeError(
                                f"tab switch verification failed at rnd={rnd} step={step}: "
                                f"expected={expected_tab} actual={actual_tab}"
                            )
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
            if len(set(observed_tabs)) < 4:
                raise RuntimeError(f"insufficient distinct active tabs observed: {observed_tabs}")
            if read_editor_mode(ud) != "live":
                osa('tell application "System Events" to keystroke "1" using {control down, command down}', 0.35)
                actual_mode = wait_editor_mode(ud, "live")
                if actual_mode and (not observed_modes or observed_modes[-1] != actual_mode):
                    observed_modes.append(actual_mode)
                if actual_mode != "live":
                    raise RuntimeError(f"failed to restore live mode before settle; actual={actual_mode}")
            peak_mb = int(peak_sample["total"])
            record_budget("stress_peak_mb", peak_mb, BUDGET_STRESS_PEAK_MB)
            print(
                f"[5. stress-10x100KB sampled-max] {peak_sample} / budget={BUDGET_STRESS_PEAK_MB} MB "
                f"observed_modes={observed_modes} observed_tabs={observed_tabs}"
            )
            time.sleep(args.settle_seconds)
            s_settle = sample_live(pid)
            settle_mb = int(s_settle["total"])
            record_budget("stress_settle_mb", settle_mb, BUDGET_STRESS_SETTLE_MB)
            print(
                f"[5. stress-10x100KB after-{args.settle_seconds}s-settle] {s_settle} "
                f"/ budget={BUDGET_STRESS_SETTLE_MB} MB"
            )
            for _ in range(10):
                osa('tell application "System Events" to keystroke "w" using {command down}', 0.25)
            remaining_tabs = wait_open_tab_count(ud, 0)
            if remaining_tabs != 0:
                raise RuntimeError(f"close-all-tabs verification failed; remaining_tabs={remaining_tabs}")
            time.sleep(args.settle_seconds)
            s_closed = sample_live(pid)
            closed_mb = int(s_closed["total"])
            record_budget("close_all_settle_mb", closed_mb, BUDGET_CLOSE_ALL_MB)
            print(
                f"[5. stress-10x100KB close-all-after-{args.settle_seconds}s] {s_closed} "
                f"/ budget={BUDGET_CLOSE_ALL_MB} MB"
            )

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

    violations = [
        f"{label}={actual}MB > {limit}MB"
        for label, actual, limit in budget_checks
        if actual > limit
    ]
    print("\nProtocol budget summary:")
    for label, actual, limit in budget_checks:
        verdict = "PASS" if actual <= limit else "FAIL"
        print(f"  {verdict:<4} {label}: {actual} MB <= {limit} MB")
    if violations:
        print(f"ERROR: memory budget violation(s): {', '.join(violations)}", file=sys.stderr)
        return 2

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
