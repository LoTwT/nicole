#!/usr/bin/env python3
"""Measure Nicole's idle memory footprint on macOS.

The procedure, process attribution, and cleanup rules live here.
The call contract and baseline requirements are documented in
docs/specs/performance.md.
"""

from __future__ import annotations

import argparse
import ctypes
import ctypes.util
import os
import platform
import plistlib
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path

PROGRAM = Path(sys.argv[0]).name
DETECT_TIMEOUT_SECONDS = 30
FALLBACK_STABLE_SECONDS = 10
LAUNCH_TOKEN_VAR = "NICOLE_MEASURE_TOKEN"
PROC_PIDCOALITIONINFO = 20

WEBKIT_ROLES = {
    "com.apple.WebKit.GPU": "gpu",
    "com.apple.WebKit.WebContent": "web",
    "com.apple.WebKit.Networking": "net",
}
UNIT_SCALE_MB = {"GB": 1024.0, "MB": 1.0, "KB": 1.0 / 1024.0, "B": 1.0 / 1048576.0}
FOOTPRINT_RE = re.compile(r"^\s*phys_footprint:\s*([0-9]+(?:\.[0-9]+)?)\s*([A-Z]+)\b", re.MULTILINE)


class _CoalitionInfo(ctypes.Structure):
    _fields_ = [("ids", ctypes.c_uint64 * 4), ("reserved", ctypes.c_uint64 * 3)]


_LIBC_UNSET = object()
_LIBC: ctypes.CDLL | None | object = _LIBC_UNSET


def _load_libc() -> ctypes.CDLL | None:
    try:
        lib_path = ctypes.util.find_library("c")
        if not lib_path:
            return None
        libc = ctypes.CDLL(lib_path, use_errno=True)
        proc_pidinfo = libc.proc_pidinfo
        proc_pidinfo.argtypes = [
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_uint64,
            ctypes.c_void_p,
            ctypes.c_int,
        ]
        proc_pidinfo.restype = ctypes.c_int
        return libc
    except (OSError, AttributeError):
        return None


def fail(message: str) -> None:
    print(f"{PROGRAM}: error: {message}", file=sys.stderr)
    raise SystemExit(1)


def warn(message: str) -> None:
    print(f"{PROGRAM}: warning: {message}", file=sys.stderr)


def positive_int(flag: str, value: str) -> int:
    if not value.isdigit() or int(value) <= 0:
        fail(f"{flag} must be a positive integer, got: {value}")
    return int(value)


class _MeasureArgumentParser(argparse.ArgumentParser):
    def error(self, message: str) -> None:
        fail(f"{message} (try --help)")


def parse_args(argv: list[str]) -> argparse.Namespace:
    epilog = (
        "The measured instance always runs with NICOLE_USER_DATA_DIR set, so it never\n"
        "reads or writes the user's real Nicole data. A fresh directory also means the\n"
        "default window size (1100x780) is used.\n\n"
        "Output: a table with the main process, GPU, WebContent, Networking and other\n"
        "WebKit processes, followed by one machine-readable `SUMMARY key=value ...`\n"
        "line. Footprints use the value that `footprint` prints in MB, the same\n"
        "rounded-per-process convention as the recorded baselines. WebKit helpers are\n"
        "matched to the app by resource coalition via proc_pidinfo.\n\n"
        "Exit status: 0 success, 1 precondition or measurement failure, 2 over budget."
    )
    parser = _MeasureArgumentParser(
        prog=PROGRAM,
        usage=f"{PROGRAM} [--app PATH] [--wait SECONDS] [--budget MB] [--user-data-dir DIR]",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=epilog,
    )
    parser.add_argument(
        "--app",
        dest="app_flag",
        metavar="PATH",
        help=".app bundle to launch (default: build/<os>-<arch>/Nicole.app)",
    )
    parser.add_argument(
        "--wait",
        default="10",
        metavar="SECONDS",
        help="stabilization delay after the app process appears (default: 10)",
    )
    parser.add_argument(
        "--budget",
        default=None,
        metavar="MB",
        help="exit with status 2 when the total exceeds this threshold",
    )
    parser.add_argument(
        "--user-data-dir",
        default=None,
        metavar="DIR",
        help=(
            "data directory for this run (default: a fresh temporary directory, "
            "removed afterwards). Must be absolute; created when missing."
        ),
    )
    parser.add_argument("app_pos", nargs="?", help=argparse.SUPPRESS)
    args = parser.parse_args(argv)

    if args.app_flag and args.app_pos:
        fail(f"unexpected argument: {args.app_pos}")
    args.app = args.app_flag or args.app_pos
    args.wait = positive_int("--wait", args.wait)
    args.budget = positive_int("--budget", args.budget) if args.budget is not None else None
    return args


def default_app_path() -> Path:
    arch = platform.machine()
    if arch == "x86_64":
        arch = "amd64"
    return Path(f"build/{platform.system().lower()}-{arch}/Nicole.app")


def resolve_app(app_arg: str | None) -> tuple[Path, Path]:
    raw = Path(app_arg) if app_arg else default_app_path()
    if not raw.exists():
        fail(f"app bundle not found: {raw} (build it first, or pass --app)")
    if not raw.is_dir():
        fail(f"not an app bundle directory: {raw}")

    app_path = raw.resolve()
    info_plist = app_path / "Contents" / "Info.plist"
    if not info_plist.is_file():
        fail(f"not an app bundle (missing Contents/Info.plist): {app_path}")

    executable_name = ""
    try:
        with info_plist.open("rb") as fh:
            executable_name = str(plistlib.load(fh).get("CFBundleExecutable", "")).strip()
    except Exception:
        executable_name = ""
    if not executable_name:
        executable_name = app_path.stem

    app_exe = app_path / "Contents" / "MacOS" / executable_name
    if not (app_exe.is_file() and os.access(app_exe, os.X_OK)):
        fail(f"app executable not found or not executable: {app_exe}")
    return app_path, app_exe


def run_text(cmd: list[str]) -> str | None:
    proc = subprocess.run(cmd, capture_output=True, text=True)
    return proc.stdout if proc.returncode == 0 else None


def pid_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def list_processes() -> list[tuple[int, str]]:
    out = run_text(["ps", "-axo", "pid=,comm="]) or ""
    result: list[tuple[int, str]] = []
    for line in out.splitlines():
        parts = line.lstrip().split(None, 1)
        if len(parts) == 2 and parts[0].isdigit():
            result.append((int(parts[0]), parts[1]))
    return result


def list_main_pids(app_exe: str) -> list[int]:
    return [pid for pid, comm in list_processes() if comm == app_exe]


def list_webkit_processes() -> dict[int, str]:
    found: dict[int, str] = {}
    for pid, comm in list_processes():
        name = os.path.basename(comm)
        if name.startswith("com.apple.WebKit."):
            found[pid] = name
    return found


def ps_field(pid: int, field: str) -> str:
    out = run_text(["ps", "-o", f"{field}=", "-p", str(pid)])
    return out.strip("\r\n") if out is not None else ""


def process_token_state(pid: int, launch_token: str) -> str:
    out = run_text(["ps", "-Eww", "-p", str(pid)])
    if out is None:
        return "no-env"
    if f"{LAUNCH_TOKEN_VAR}={launch_token}" in out:
        return "token"
    if "HOME=" in out or "__CFBundleIdentifier=" in out:
        return "env-visible"
    return "no-env"


def coalition_id(pid: int) -> str | None:
    global _LIBC
    if _LIBC is _LIBC_UNSET:
        _LIBC = _load_libc()
    if _LIBC is None:
        return None
    info = _CoalitionInfo()
    res = _LIBC.proc_pidinfo(
        pid, PROC_PIDCOALITIONINFO, 0, ctypes.byref(info), ctypes.sizeof(info)
    )
    if res <= 0:
        return None
    return f"{info.ids[0]}.{info.ids[1]}"


def measure_pid(pid: int) -> int | None:
    out = run_text(["footprint", "-p", str(pid), "--noCategories"])
    if out is None:
        return None
    match = FOOTPRINT_RE.search(out)
    if not match:
        return None
    value = float(match.group(1))
    scale = UNIT_SCALE_MB.get(match.group(2), 1.0)
    return int(f"{value * scale:.0f}")


class LaunchedApp:
    def __init__(self, app_exe: str, launch_token: str, before_main: set[int]) -> None:
        self.app_exe = app_exe
        self.launch_token = launch_token
        self.before_main = before_main
        self.pid: int | None = None
        self.lstart: str = ""
        self.attempted = False

    def new_main_pids(self) -> list[int]:
        return [pid for pid in list_main_pids(self.app_exe) if pid not in self.before_main]

    def select(self, pid: int) -> bool:
        start = ps_field(pid, "lstart").strip()
        if not start:
            return False
        self.lstart = start
        self.pid = pid
        return True

    def stop(self) -> bool:
        if self.pid is None:
            return True
        pid = self.pid
        if not pid_alive(pid):
            self.pid = None
            return True

        # Refuse to signal a reused PID.
        if self.lstart:
            if ps_field(pid, "comm") != self.app_exe or ps_field(pid, "lstart").strip() != self.lstart:
                warn(f"refusing to stop pid {pid}: it is no longer the instance this script launched")
                self.pid = None
                return False
        elif process_token_state(pid, self.launch_token) != "token":
            warn(f"refusing to stop pid {pid}: it does not carry the launch token")
            self.pid = None
            return False

        for sig, polls, note in (
            (signal.SIGTERM, 50, None),
            (signal.SIGKILL, 25, f"pid {pid} ignored SIGTERM; sending SIGKILL"),
        ):
            if note:
                warn(note)
            try:
                os.kill(pid, sig)
            except ProcessLookupError:
                self.pid = None
                return True
            for _ in range(polls):
                if not pid_alive(pid):
                    self.pid = None
                    return True
                time.sleep(0.2)

        warn(f"pid {pid} is still running after SIGKILL")
        return False

    def cleanup(self) -> None:
        if self.pid is not None:
            self.stop()
            return
        if not self.attempted:
            return
        # Launch was attempted but no PID was claimed yet; stop only a token match.
        deadline = time.monotonic() + 5.0
        while time.monotonic() < deadline:
            for pid in self.new_main_pids():
                if process_token_state(pid, self.launch_token) == "token":
                    if self.select(pid):
                        self.stop()
                    return
            time.sleep(0.2)


def detect_instance(app: LaunchedApp) -> bool:
    """Wait for the launched app process and return whether token verification succeeded."""
    deadline = time.monotonic() + DETECT_TIMEOUT_SECONDS
    fallback_pid: int | None = None
    fallback_since: float | None = None

    while True:
        now = time.monotonic()
        token_pid: int | None = None
        noenv_pids: list[int] = []
        for pid in app.new_main_pids():
            state = process_token_state(pid, app.launch_token)
            if state == "token":
                token_pid = pid
            elif state == "no-env":
                noenv_pids.append(pid)

        if token_pid is not None:
            if app.select(token_pid):
                return True
            noenv_pids = []

        if len(noenv_pids) == 1:
            only_pid = noenv_pids[0]
            if only_pid != fallback_pid:
                fallback_pid = only_pid
                fallback_since = now
            if fallback_since is not None and (now - fallback_since) >= FALLBACK_STABLE_SECONDS:
                if app.select(only_pid):
                    return False
        else:
            fallback_pid = None
            fallback_since = None

        if now >= deadline:
            for pid in app.new_main_pids():
                if process_token_state(pid, app.launch_token) == "token":
                    if app.select(pid) and app.stop():
                        app.attempted = False
                    app.pid = None
                    app.lstart = ""
                    fail(
                        f"the app did not start within {DETECT_TIMEOUT_SECONDS}s; "
                        "the late instance was stopped"
                    )
            app.pid = None
            app.lstart = ""
            fail(
                f"the app did not start within {DETECT_TIMEOUT_SECONDS}s; "
                "no token instance was found"
            )
        time.sleep(0.2)


def print_row(role: str, pids: str, mb: int) -> None:
    print(f"{role:<12} {pids or '-':<28} {mb:>10}")


def main(argv: list[str]) -> int:
    args = parse_args(argv)

    for tool, msg in (
        ("footprint", "footprint not found; it is required and only available on macOS"),
        ("open", "open not found; this script only runs on macOS"),
        ("ps", "ps not found"),
    ):
        if shutil.which(tool) is None:
            fail(msg)

    app_path, app_exe_path = resolve_app(args.app)
    app_exe = str(app_exe_path)

    created_user_data = False
    if args.user_data_dir is None:
        user_data_dir = Path(tempfile.mkdtemp(prefix="nicole-measure-user-data-")).resolve()
        created_user_data = True
    else:
        raw_dir = Path(args.user_data_dir)
        if not raw_dir.is_absolute():
            fail(f"--user-data-dir must be an absolute path: {args.user_data_dir}")
        try:
            raw_dir.mkdir(parents=True, exist_ok=True)
            user_data_dir = raw_dir.resolve()
        except OSError as exc:
            fail(f"could not create user data directory: {args.user_data_dir} ({exc})")

    # Warn about other Nicole-family apps already running.
    for pid, comm in list_processes():
        if os.path.basename(comm) in ("Nicole", "Nicole Dev"):
            warn(f"another Nicole-family app is running (pid {pid}: {comm})")
            warn("its WebKit activity is ignored by the launch token and coalition checks")

    before_main = set(list_main_pids(app_exe))
    before_webkit = set(list_webkit_processes().keys())
    launch_token = uuid.uuid4().hex
    app = LaunchedApp(app_exe, launch_token, before_main)

    def _handle_signal(signum: int, _frame: object) -> None:
        raise SystemExit(128 + signum)

    signal.signal(signal.SIGINT, _handle_signal)
    signal.signal(signal.SIGTERM, _handle_signal)

    try:
        print(f"App: {app_path}")
        print(f"User data: {user_data_dir}")
        print(f"Waiting {args.wait} seconds after the app process appears.")

        app.attempted = True
        launch = subprocess.run(
            [
                "open",
                "-n",
                "--env",
                f"{LAUNCH_TOKEN_VAR}={launch_token}",
                "--env",
                f"NICOLE_USER_DATA_DIR={user_data_dir}",
                str(app_path),
            ]
        )
        if launch.returncode != 0:
            app.attempted = False
            fail(f"open -n failed for {app_path}")

        token_verified = detect_instance(app)
        assert app.pid is not None

        settle_deadline = time.monotonic() + args.wait
        while time.monotonic() < settle_deadline:
            time.sleep(min(0.5, max(0.0, settle_deadline - time.monotonic())))

        if not pid_alive(app.pid):
            fail(f"the launched app exited during the {args.wait}s stabilization window")

        extra_main = [pid for pid in app.new_main_pids() if pid != app.pid]
        if not token_verified:
            if any(process_token_state(pid, launch_token) == "no-env" for pid in extra_main):
                app.pid = None
                app.lstart = ""
                fail(
                    f"another instance of {app_path} appeared and the launch token is not "
                    "visible; refusing to guess (no signal sent; instances may remain running)"
                )
        else:
            for pid in extra_main:
                warn(f"another instance of {app_path} appeared during the measurement (pid {pid}); ignoring it")

        main_pid = app.pid
        main_coalition = coalition_id(main_pid)
        if main_coalition is None:
            warn(f"could not read the resource coalition of pid {main_pid}; using the PID diff only")

        main_mb = measure_pid(main_pid)
        if main_mb is None:
            fail(f"footprint failed for the main process (pid {main_pid})")

        candidates: list[tuple[int, str, int]] = []
        foreign_count = 0
        coalition_lookup_failed = 0
        foreign_pids: list[int] = []
        for pid, name in list_webkit_processes().items():
            if pid in before_webkit:
                continue
            if not pid_alive(pid):
                warn(f"WebKit process {pid} ({name}) exited before it could be measured; skipped")
                continue
            if main_coalition is not None:
                cand_coalition = coalition_id(pid)
                if cand_coalition is None:
                    warn(f"could not read the resource coalition of {name} (pid {pid}); attribution incomplete")
                    coalition_lookup_failed += 1
                    continue
                if cand_coalition != main_coalition:
                    foreign_count += 1
                    foreign_pids.append(pid)
                    continue
            mb = measure_pid(pid)
            if mb is None:
                fail(f"footprint failed for {name} (pid {pid})")
            role = WEBKIT_ROLES.get(name, "other")
            if role == "other":
                warn(f"unclassified WebKit process {pid} ({name}); counted under Other")
            candidates.append((pid, role, mb))

        if foreign_pids:
            joined = ", ".join(str(pid) for pid in foreign_pids)
            warn(f"WebKit processes from another application (different coalition) skipped: {joined}")

        if not app.stop():
            fail(f"the launched instance (pid {main_pid}) could not be stopped")
        app.attempted = False

        # Give WebKit a moment to reap helpers, then note any survivors.
        survivors: set[int] = set()
        for _ in range(15):
            survivors = {pid for pid, _, _ in candidates if pid_alive(pid)}
            if not survivors:
                break
            time.sleep(0.2)

        if survivors:
            action = "kept in the total" if main_coalition is not None else "excluded from the total"
            warn(f"{len(survivors)} WebKit process(es) were still running after the stop; {action}")

        totals = {"gpu": 0, "web": 0, "net": 0, "other": 0}
        role_pids: dict[str, list[str]] = {"gpu": [], "web": [], "net": [], "other": []}
        webkit_count = 0
        survivor_excluded_mb = 0
        for pid, role, mb in candidates:
            if main_coalition is None and pid in survivors:
                survivor_excluded_mb += mb
                continue
            webkit_count += 1
            totals[role] += mb
            role_pids[role].append(str(pid))

        if main_coalition is None:
            attribution = "pid-diff"
        elif coalition_lookup_failed > 0:
            attribution = "coalition-incomplete"
        else:
            attribution = "coalition"
        total_mb = main_mb + sum(totals.values())

        if not role_pids["web"]:
            fail(
                f"no WebContent process attributed to pid {main_pid} "
                f"(attribution={attribution}, coalition_lookup_failed={coalition_lookup_failed}); sample invalid"
            )

        print()
        print(f"{'Role':<12} {'PID(s)':<28} {'MB':>10}")
        print(f"{'-' * 12} {'-' * 28} {'-' * 10}")
        print_row("Main", str(main_pid), main_mb)
        print_row("GPU", ", ".join(role_pids["gpu"]), totals["gpu"])
        print_row("WebContent", ", ".join(role_pids["web"]), totals["web"])
        print_row("Networking", ", ".join(role_pids["net"]), totals["net"])
        if role_pids["other"]:
            print_row("Other", ", ".join(role_pids["other"]), totals["other"])
        print(f"{'-' * 12} {'-' * 28} {'-' * 10}")
        print_row("Total", "", total_mb)

        status = 0
        within_budget = "unknown"
        budget_display = "none"
        if args.budget is not None:
            budget_display = str(args.budget)
            if total_mb > args.budget:
                within_budget = "false"
                status = 2
                print(f"Total {total_mb} MB exceeds the {args.budget} MB budget.", file=sys.stderr)
            else:
                within_budget = "true"
        if attribution == "coalition-incomplete" and status == 0:
            status = 1

        print(
            f"\nSUMMARY total_mb={total_mb} main_mb={main_mb} gpu_mb={totals['gpu']} "
            f"webcontent_mb={totals['web']} networking_mb={totals['net']} other_mb={totals['other']} "
            f"webkit_processes={webkit_count} foreign_webkit_processes={foreign_count} "
            f"coalition_lookup_failed={coalition_lookup_failed} "
            f"survivor_webkit_processes={len(survivors)} survivor_excluded_mb={survivor_excluded_mb} "
            f"attribution={attribution} budget_mb={budget_display} within_budget={within_budget}"
        )
        return status
    finally:
        app.cleanup()
        if created_user_data:
            shutil.rmtree(user_data_dir, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
