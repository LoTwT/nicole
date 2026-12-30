#!/usr/bin/env python3

from __future__ import annotations
import argparse, importlib.util, json, os, shutil, struct, subprocess, sys, tempfile, time, zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MEASURE_PY = ROOT / "scripts" / "measure-memory.py"
BUDGET_IDLE_MB, BUDGET_TYPICAL_MB, BUDGET_IMAGE_DELTA_MB, BUDGET_RICH_MB = 120, 180, 30, 240
BUDGET_STRESS_PEAK_MB, BUDGET_STRESS_SETTLE_MB, BUDGET_CLOSE_ALL_MB = 320, 240, 230

spec = importlib.util.spec_from_file_location("measure_memory", str(MEASURE_PY))
assert spec and spec.loader
mm = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mm)

def make_png(width: int, height: int, r: int, g: int, b: int) -> bytes:
    raw = (b"\x00" + bytes([r, g, b]) * width) * height
    chunk = lambda tag, data: struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 1)) + chunk(b"IEND", b"")

def make_doc(idx: int, target_bytes: int, include_rich: bool = False) -> str:
    header = f"---\ntitle: 文档 {idx:02d}\ntags:\n  - 写作\n  - 性能\n---\n\n# 章节 {idx:02d}：固定基线样本\n\n"
    rich = "行内公式 $E = mc^2$ 与块级公式：\n\n$$\n\\int_0^\\infty e^{-x^2} dx = \\frac{\\sqrt{\\pi}}{2}\n$$\n\n```mermaid\nflowchart LR\n  A[编辑器] --> B[实时预览]\n  B --> C[导出]\n```\n\n" if include_rich else ""
    chunk = (
        "## 正文段落\n\n这是一段用于衡量 Markdown 编辑器实时渲染、滚动与多标签切换占用的固定中文测试正文，"
        "包含 **加粗**、*斜体*、`行内代码` 以及 [相对链接](./note-01.md)。\n\n- [x] 已完成任务条目\n- [ ] 待办任务条目\n\n"
        "| 指标 | 基线 | 说明 |\n| --- | ---: | --- |\n| 空载 | 110 MB | 初始启动 |\n| 正文 | 160 MB | 常规写作 |\n\n"
        "```ts\nexport function greet(name: string): string {\n  return `Hello, ${name}`;\n}\n```\n\n"
    )
    count = max(1, (target_bytes - len((header + rich).encode("utf-8")) + len(chunk.encode("utf-8")) - 1) // len(chunk.encode("utf-8")))
    return (header + rich + chunk * count).encode("utf-8")[:target_bytes].decode("utf-8", errors="ignore")

def parse_summary(stdout: str) -> dict[str, str]:
    if line := next((l for l in reversed(stdout.splitlines()) if l.startswith("SUMMARY ")), None):
        return dict(t.split("=", 1) for t in line.split()[1:] if "=" in t)
    raise RuntimeError(f"missing SUMMARY line:\n{stdout}")

def run_measure_py(app_path: Path, user_data: str | None = None, wait: int = 10) -> dict[str, str]:
    cmd = ["python3", str(MEASURE_PY), "--app", str(app_path), "--wait", str(wait), "--budget", "9999", *(["--user-data-dir", user_data] if user_data else [])]
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(f"measure-memory.py failed ({r.returncode}):\n{r.stdout}\n{r.stderr}")
    summary = parse_summary(r.stdout)
    if summary.get("attribution") != "coalition":
        raise RuntimeError(f"non-coalition attribution in measure-memory.py: {summary.get('attribution')}")
    return summary

def write_workspace_ud(ud: str, ws: str, tabs: list[str], active: str, extra_settings: dict | None = None) -> None:
    ws = os.path.realpath(ws)
    settings = {"theme": "light", "editorMode": "live", "outlineVisible": False, "formatToolbarVisible": False, "showAllFiles": True, "hideMarkdownExtension": False, "sidebarWidth": 240, "recentFolders": [ws], "expandedFolders": {}, **(extra_settings or {})}
    Path(ud, "settings.json").write_text(json.dumps(settings, ensure_ascii=False, indent=2), encoding="utf-8")
    Path(ud, "tabs.json").write_text(json.dumps({"roots": {ws: {"tabs": [{"kind": "markdown", "path": p} for p in tabs], "active": active, "recentFiles": tabs[:10]}}}, ensure_ascii=False, indent=2), encoding="utf-8")

def sample_live(pid: int) -> dict[str, int | str]:
    _, main_mb, candidates, _, lookup_failed = mm.collect_webkit_sample(pid, strict_live=True)
    if lookup_failed > 0:
        raise RuntimeError(f"coalition attribution incomplete for pid {pid} (failed_lookups={lookup_failed})")
    by_role, web_count = {"gpu": 0, "web": 0, "net": 0, "other": 0}, 0
    for _, role, mb in candidates:
        by_role[role], web_count = by_role[role] + mb, web_count + (role == "web")
    if web_count == 0:
        raise RuntimeError(f"no WebContent process attributed to pid {pid}")
    return {"total": main_mb + sum(by_role.values()), "main": main_mb, **by_role, "attribution": "coalition"}

def osa(script: str, delay: float = 0.25) -> str:
    r = subprocess.run(["osascript", "-e", script], capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(f"osascript failed ({r.returncode}): {(r.stderr or r.stdout).strip()}\nscript: {script}")
    time.sleep(delay)
    return r.stdout.strip()
def osa_key(pid: int, action: str, delay: float = 0.25) -> str:
    return osa(f'tell application "System Events"\nset frontmost of first process whose unix id is {pid} to true\n{action}\nend tell', delay)
def wait_for(fn, pred, timeout: float, interval: float = 0.05):
    deadline, val = time.monotonic() + timeout, fn()
    while not pred(val) and time.monotonic() < deadline:
        time.sleep(interval)
        val = fn()
    return val
def read_json_dict(path: Path) -> dict:
    try:
        v = json.loads(path.read_text(encoding="utf-8"))
        return v if isinstance(v, dict) else {}
    except Exception:
        return {}
def read_root_tabs_entry(ud: str, ws: str) -> dict | None:
    roots = read_json_dict(Path(ud, "tabs.json")).get("roots")
    entry = roots.get(os.path.realpath(ws)) if isinstance(roots, dict) else None
    return entry if isinstance(entry, dict) else None
def wait_tab_eof_snapshot(ud: str, ws: str, rel_path: str, timeout: float = 3.0) -> tuple[int, int]:
    best = [0, 0]
    def probe() -> tuple[int, int]:
        entry = read_root_tabs_entry(ud, ws)
        for item in (entry.get("tabs") if entry and isinstance(entry.get("tabs"), list) else ()):
            if isinstance(item, dict) and item.get("path") == rel_path:
                if isinstance(line := item.get("scrollTopLine"), int):
                    best[1] = max(best[1], line)
                sel = item.get("selection")
                for rng in (sel.get("ranges") if isinstance(sel, dict) and isinstance(sel.get("ranges"), list) else ()):
                    for key in (("head", "anchor") if isinstance(rng, dict) else ()):
                        if isinstance(pos := rng.get(key), int):
                            best[0] = max(best[0], pos)
        return best[0], best[1]
    return wait_for(probe, lambda v: v[0] > 0 and v[1] > 1, timeout)
def run_live_session(app_exe: Path, ws: str, tabs: list[str], active: str, extra_settings: dict, driver) -> None:
    ud, proc = os.path.realpath(tempfile.mkdtemp(prefix="nicole-proto-ud-")), None
    try:
        write_workspace_ud(ud, ws, tabs, active, extra_settings)
        proc = subprocess.Popen([str(app_exe)], env={**os.environ, "NICOLE_USER_DATA_DIR": ud}, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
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
    parser.add_argument("--app", default=str(ROOT / mm.default_app_path()), help="Path to Nicole.app bundle")
    parser.add_argument("--settle-seconds", type=int, default=60, help="Settle delay in seconds after stress and close-all-tabs (default: 60)")
    args = parser.parse_args()
    if args.settle_seconds <= 0:
        print(f"ERROR: --settle-seconds must be positive, got: {args.settle_seconds}", file=sys.stderr)
        return 1
    app_path, app_exe = mm.resolve_app(args.app)
    print(f"Protocol app: {app_path}\nSettle seconds: {args.settle_seconds}\n")

    budget_checks: list[tuple[str, int, int]] = []
    record_budget = lambda label, actual, limit: budget_checks.append((label, actual, limit))
    fmt_run = lambda r: f"(main={r['main_mb']} gpu={r['gpu_mb']} web={r['webcontent_mb']} net={r['networking_mb']} attr={r['attribution']})"

    idle_runs = [run_measure_py(app_path, wait=10) for _ in range(3)]
    median_run = sorted(idle_runs, key=lambda r: int(r["total_mb"]))[1]
    idle_median = int(median_run["total_mb"])
    record_budget("idle_median_mb", idle_median, BUDGET_IDLE_MB)
    print(f"[1. idle] runs={[int(r['total_mb']) for r in idle_runs]} median={idle_median} MB / budget={BUDGET_IDLE_MB} MB {fmt_run(median_run)}")

    ws_root = os.path.realpath(tempfile.mkdtemp(prefix="nicole-proto-ws-"))
    def run_static_case(subdir: str, filename: str, include_rich: bool, wait: int, metric: str, limit: int, title: str) -> None:
        ws_dir, ud = os.path.join(ws_root, subdir), os.path.realpath(tempfile.mkdtemp(prefix=f"nicole-proto-{subdir}-"))
        os.makedirs(ws_dir)
        Path(ws_dir, filename).write_text(make_doc(1, 15 * 1024, include_rich=include_rich), encoding="utf-8")
        try:
            write_workspace_ud(ud, ws_dir, [filename], filename)
            r = run_measure_py(app_path, user_data=ud, wait=wait)
            record_budget(metric, int(r["total_mb"]), limit)
            print(f"[{title}] total={int(r['total_mb'])} MB / budget={limit} MB {fmt_run(r)}")
        finally:
            shutil.rmtree(ud, ignore_errors=True)

    try:
        run_static_case("typical", "article.md", False, 12, "typical_15kb_mb", BUDGET_TYPICAL_MB, "2. typical-15KB")

        ws_img = os.path.join(ws_root, "images")
        os.makedirs(os.path.join(ws_img, "assets"))
        lines = ["# 30 图长文测试\n\n"]
        for i in range(30):
            fname = f"img-{i:02d}.png"
            Path(ws_img, "assets", fname).write_bytes(make_png(1024, 768, (120 + i * 4) % 256, (150 + i * 3) % 256, (180 + i * 5) % 256))
            lines.append(f"## 图片 {i + 1}\n\n这里是一段间隔说明文字。\n\n![图 {i + 1}](./assets/{fname})\n\n")
        Path(ws_img, "gallery.md").write_text("".join(lines), encoding="utf-8")

        def drive_images(pid: int, ud: str) -> None:
            s0 = sample_live(pid)
            print(f"[3. multi-image-30x t0-top] {s0}")
            osa_key(pid, "key code 125 using {command down}", 2.0)
            s1 = sample_live(pid)
            print(f"[3. multi-image-30x after-eof] {s1}")
            time.sleep(15)
            s2 = sample_live(pid)
            image_delta = max(int(s1["total"]), int(s2["total"])) - int(s0["total"])
            record_budget("multi_image_eof_delta_mb", image_delta, BUDGET_IMAGE_DELTA_MB)
            print(f"[3. multi-image-30x after-15s] {s2} delta={image_delta} MB / budget={BUDGET_IMAGE_DELTA_MB} MB")
            osa_key(pid, 'keystroke "," using {command down}', 0.6)
            eof_pos, eof_line = wait_tab_eof_snapshot(ud, ws_img, "gallery.md")
            if eof_pos <= 0 or eof_line <= 1:
                raise RuntimeError(f"Cmd+Down EOF progression verification failed: selection_pos={eof_pos}, scroll_top_line={eof_line}")

        run_live_session(app_exe, ws_img, ["gallery.md"], "gallery.md", {}, drive_images)
        run_static_case("rich", "rich.md", True, 15, "rich_katex_mermaid_mb", BUDGET_RICH_MB, "4. rich-KaTeX-Mermaid")

        ws10, names10 = os.path.join(ws_root, "stress10"), [f"note-{i:02d}.md" for i in range(1, 11)]
        os.makedirs(ws10)
        for i, name in enumerate(names10, 1):
            Path(ws10, name).write_text(make_doc(i, 102400), encoding="utf-8")

        read_editor_mode = lambda ud: m if isinstance(m := read_json_dict(Path(ud, "settings.json")).get("editorMode"), str) else None
        read_active_tab = lambda ud: e.get("active") if (e := read_root_tabs_entry(ud, ws10)) and isinstance(e.get("active"), str) else None
        read_open_tab_count = lambda ud: len(e["tabs"]) if (e := read_root_tabs_entry(ud, ws10)) and isinstance(e.get("tabs"), list) else None

        def expect_eq(fn, expected: str, observed: list[str], timeout: float, label: str) -> None:
            actual = wait_for(fn, lambda v: v == expected, timeout)
            if actual and (not observed or observed[-1] != actual):
                observed.append(actual)
            if actual != expected:
                raise RuntimeError(f"{label} failed: expected={expected} actual={actual}")

        def drive_stress(pid: int, ud: str) -> None:
            s0 = peak_sample = sample_live(pid)
            print(f"[5. stress-10x100KB t0-static] {s0}")
            mode_cycle, mode_idx, tab_idx = [("2", "immersive"), ("3", "source"), ("1", "live")], 0, 0
            observed_modes, observed_tabs = [m for m in (read_editor_mode(ud),) if m], [t for t in (read_active_tab(ud),) if t]
            def sample_peak():
                nonlocal peak_sample
                s = sample_live(pid)
                if int(s["total"]) > int(peak_sample["total"]):
                    peak_sample = s
                return s
            for rnd in range(1, 3):
                for step in range(10):
                    osa_key(pid, "key code 48 using {control down}", 0.35)
                    tab_idx = (tab_idx + 1) % len(names10)
                    if step % 3 == 0:
                        expect_eq(lambda: read_active_tab(ud), names10[tab_idx], observed_tabs, 2.5, f"tab switch verification at rnd={rnd} step={step}")
                        key, expected_mode = mode_cycle[mode_idx % len(mode_cycle)]
                        mode_idx += 1
                        osa_key(pid, f'keystroke "{key}" using {{control down, command down}}', 0.35)
                        expect_eq(lambda: read_editor_mode(ud), expected_mode, observed_modes, 2.0, f"mode switch verification at rnd={rnd} step={step}")
                    step in (3, 6) and sample_peak()
                print(f"[5. stress-10x100KB after-round-{rnd}] {sample_peak()}")
            if len(set(observed_tabs)) < 4:
                raise RuntimeError(f"insufficient distinct active tabs observed: {observed_tabs}")
            if read_editor_mode(ud) != "live":
                osa_key(pid, 'keystroke "1" using {control down, command down}', 0.35)
                expect_eq(lambda: read_editor_mode(ud), "live", observed_modes, 2.0, "restore live mode before settle")
            record_budget("stress_peak_mb", int(peak_sample["total"]), BUDGET_STRESS_PEAK_MB)
            print(f"[5. stress-10x100KB sampled-max] {peak_sample} / budget={BUDGET_STRESS_PEAK_MB} MB observed_modes={observed_modes} observed_tabs={observed_tabs}")
            time.sleep(args.settle_seconds)
            s_settle = sample_live(pid)
            record_budget("stress_settle_mb", int(s_settle["total"]), BUDGET_STRESS_SETTLE_MB)
            print(f"[5. stress-10x100KB after-{args.settle_seconds}s-settle] {s_settle} / budget={BUDGET_STRESS_SETTLE_MB} MB")
            for _ in range(10):
                osa_key(pid, 'keystroke "w" using {command down}', 0.25)
            if (rem := wait_for(lambda: read_open_tab_count(ud), lambda v: v == 0, 3.0, 0.1)) != 0:
                raise RuntimeError(f"close-all-tabs verification failed; remaining_tabs={rem}")
            time.sleep(args.settle_seconds)
            s_closed = sample_live(pid)
            record_budget("close_all_settle_mb", int(s_closed["total"]), BUDGET_CLOSE_ALL_MB)
            print(f"[5. stress-10x100KB close-all-after-{args.settle_seconds}s] {s_closed} / budget={BUDGET_CLOSE_ALL_MB} MB")

        run_live_session(app_exe, ws10, names10, "note-01.md", {"outlineVisible": True, "formatToolbarVisible": True}, drive_stress)
    finally:
        shutil.rmtree(ws_root, ignore_errors=True)

    print("\nProtocol budget summary:")
    for label, actual, limit in budget_checks:
        print(f"  {'PASS' if actual <= limit else 'FAIL':<4} {label}: {actual} MB <= {limit} MB")
    if violations := [f"{l}={a}MB > {lim}MB" for l, a, lim in budget_checks if a > lim]:
        print(f"ERROR: memory budget violation(s): {', '.join(violations)}", file=sys.stderr)
        return 2
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
