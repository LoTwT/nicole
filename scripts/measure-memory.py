#!/usr/bin/env python3

from __future__ import annotations
import argparse, ctypes, ctypes.util, functools, os, platform, plistlib, re, shutil, signal, subprocess, sys, tempfile, time, uuid
from pathlib import Path

PROGRAM, LAUNCH_TOKEN_VAR = Path(sys.argv[0]).name, "NICOLE_MEASURE_TOKEN"
DETECT_TIMEOUT_SECONDS, FALLBACK_STABLE_SECONDS, PROC_PIDCOALITIONINFO = 30, 10, 20
WEBKIT_ROLES = {"com.apple.WebKit.GPU": "gpu", "com.apple.WebKit.WebContent": "web", "com.apple.WebKit.Networking": "net"}
UNIT_SCALE_MB = {"GB": 1024.0, "MB": 1.0, "KB": 1.0 / 1024.0, "B": 1.0 / 1048576.0}
FOOTPRINT_RE = re.compile(r"^\s*phys_footprint:\s*([0-9]+(?:\.[0-9]+)?)\s*([A-Z]+)\b", re.MULTILINE)

class _CoalitionInfo(ctypes.Structure):
    _fields_ = [("ids", ctypes.c_uint64 * 4), ("reserved", ctypes.c_uint64 * 3)]

@functools.lru_cache(maxsize=1)
def _load_libc() -> ctypes.CDLL | None:
    try:
        if not (lib_path := ctypes.util.find_library("c")):
            return None
        libc = ctypes.CDLL(lib_path, use_errno=True)
        libc.proc_pidinfo.argtypes, libc.proc_pidinfo.restype = [ctypes.c_int, ctypes.c_int, ctypes.c_uint64, ctypes.c_void_p, ctypes.c_int], ctypes.c_int
        return libc
    except (OSError, AttributeError):
        return None

def fail(message: str):
    print(f"{PROGRAM}: error: {message}", file=sys.stderr)
    raise SystemExit(1)

def warn(message: str) -> None:
    print(f"{PROGRAM}: warning: {message}", file=sys.stderr)

def positive_int(flag: str, value: str) -> int:
    return int(value) if value.isdigit() and int(value) > 0 else fail(f"{flag} must be a positive integer, got: {value}")

class _MeasureArgumentParser(argparse.ArgumentParser):
    def error(self, message: str) -> None:
        fail(f"{message} (try --help)")

def parse_args(argv: list[str]) -> argparse.Namespace:
    epilog = (
        "The measured instance always runs with NICOLE_USER_DATA_DIR set, so it never\nreads or writes the user's real Nicole data. A fresh directory also means the\ndefault window size (1100x780) is used.\n\n"
        "Output: a table with the main process, GPU, WebContent, Networking and other\nWebKit processes, followed by one machine-readable `SUMMARY key=value ...`\nline. Footprints use the value that `footprint` prints in MB, the same\nrounded-per-process convention as the recorded baselines. WebKit helpers are\nmatched to the app by resource coalition via proc_pidinfo.\n\n"
        "Exit status: 0 success, 1 precondition or measurement failure, 2 over budget."
    )
    p = _MeasureArgumentParser(prog=PROGRAM, usage=f"{PROGRAM} [--app PATH] [--wait SECONDS] [--budget MB] [--user-data-dir DIR]", formatter_class=argparse.RawDescriptionHelpFormatter, epilog=epilog)
    for flag, kw in (("--app", dict(dest="app_flag", metavar="PATH", help=".app bundle to launch (default: build/<os>-<arch>/Nicole.app)")), ("--wait", dict(default="10", metavar="SECONDS", help="stabilization delay after the app process appears (default: 10)")), ("--budget", dict(default=None, metavar="MB", help="exit with status 2 when the total exceeds this threshold")), ("--user-data-dir", dict(default=None, metavar="DIR", help="data directory for this run (default: a fresh temporary directory, removed afterwards). Must be absolute; created when missing.")), ("app_pos", dict(nargs="?", help=argparse.SUPPRESS))):
        p.add_argument(flag, **kw)
    args = p.parse_args(argv)
    args.app_flag and args.app_pos and fail(f"unexpected argument: {args.app_pos}")
    args.app, args.wait = args.app_flag or args.app_pos, positive_int("--wait", args.wait)
    args.budget = positive_int("--budget", args.budget) if args.budget is not None else None
    return args
def default_app_path() -> Path:
    return Path(f"build/{platform.system().lower()}-{'amd64' if platform.machine() == 'x86_64' else platform.machine()}/Nicole.app")
def resolve_app(app_arg: str | None) -> tuple[Path, Path]:
    raw = Path(app_arg) if app_arg else default_app_path()
    not raw.exists() and fail(f"app bundle not found: {raw} (build it first, or pass --app)")
    not raw.is_dir() and fail(f"not an app bundle directory: {raw}")
    app_path = raw.resolve()
    info_plist = app_path / "Contents" / "Info.plist"
    not info_plist.is_file() and fail(f"not an app bundle (missing Contents/Info.plist): {app_path}")
    try:
        exe_name = str(plistlib.loads(info_plist.read_bytes()).get("CFBundleExecutable", "")).strip()
    except Exception:
        exe_name = ""
    app_exe = app_path / "Contents" / "MacOS" / (exe_name or app_path.stem)
    not (app_exe.is_file() and os.access(app_exe, os.X_OK)) and fail(f"app executable not found or not executable: {app_exe}")
    return app_path, app_exe
def run_text(cmd: list[str]) -> str | None:
    proc = subprocess.run(cmd, capture_output=True, text=True)
    return proc.stdout if proc.returncode == 0 else None
def pid_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
        return True
    except (ProcessLookupError, PermissionError) as exc:
        return isinstance(exc, PermissionError)
def poll_until(polls: int, fn, interval: float = 0.2):
    for i in range(polls):
        if res := fn():
            return res
        if i + 1 < polls:
            time.sleep(interval)
    return None
def list_processes() -> list[tuple[int, str]]:
    return [(int(p[0]), p[1]) for line in (run_text(["ps", "-axo", "pid=,comm="]) or "").splitlines() if len(p := line.lstrip().split(None, 1)) == 2 and p[0].isdigit()]
def list_main_pids(app_exe: str) -> list[int]:
    return [pid for pid, comm in list_processes() if comm == app_exe]
def list_webkit_processes() -> dict[int, str]:
    return {pid: name for pid, comm in list_processes() if (name := os.path.basename(comm)).startswith("com.apple.WebKit.")}
def ps_field(pid: int, field: str) -> str:
    return out.strip("\r\n") if (out := run_text(["ps", "-o", f"{field}=", "-p", str(pid)])) is not None else ""
def process_token_state(pid: int, launch_token: str) -> str:
    if (out := run_text(["ps", "-Eww", "-p", str(pid)])) is None:
        return "no-env"
    return "token" if f"{LAUNCH_TOKEN_VAR}={launch_token}" in out else ("env-visible" if ("HOME=" in out or "__CFBundleIdentifier=" in out) else "no-env")
def coalition_id(pid: int) -> str | None:
    if (libc := _load_libc()) is None:
        return None
    info = _CoalitionInfo()
    return f"{info.ids[0]}.{info.ids[1]}" if libc.proc_pidinfo(pid, PROC_PIDCOALITIONINFO, 0, ctypes.byref(info), ctypes.sizeof(info)) > 0 else None
def measure_pid(pid: int) -> int | None:
    out = run_text(["footprint", "-p", str(pid), "--noCategories"])
    m = FOOTPRINT_RE.search(out) if out else None
    return int(f"{float(m.group(1)) * UNIT_SCALE_MB.get(m.group(2), 1.0):.0f}") if m else None

def collect_webkit_sample(main_pid: int, ignore_pids: set[int] | None = None, *, strict_live: bool = False):
    def abort(msg: str):
        if strict_live:
            raise RuntimeError(msg)
        return fail(msg)

    main_coalition = coalition_id(main_pid)
    if strict_live and main_coalition is None:
        raise RuntimeError(f"failed to read coalition_id for pid {main_pid}")
    if (main_mb := measure_pid(main_pid)) is None:
        abort(f"footprint failed for the main process (pid {main_pid})")

    candidates, foreign_pids, lookup_failed = [], [], 0
    for pid, name in list_webkit_processes().items():
        if pid == main_pid or (ignore_pids and pid in ignore_pids):
            continue
        if not pid_alive(pid):
            not strict_live and warn(f"WebKit process {pid} ({name}) exited before it could be measured; skipped")
            continue
        if main_coalition is not None:
            if (cand_coalition := coalition_id(pid)) is None:
                if not (strict_live and not pid_alive(pid)):
                    not strict_live and warn(f"could not read the resource coalition of {name} (pid {pid}); attribution incomplete")
                    lookup_failed += 1
                continue
            if cand_coalition != main_coalition:
                foreign_pids.append(pid)
                continue
        if (mb := measure_pid(pid)) is None:
            if strict_live and not pid_alive(pid):
                continue
            abort(f"footprint failed for {name} (pid {pid})")
        role = WEBKIT_ROLES.get(name, "other")
        role == "other" and not strict_live and warn(f"unclassified WebKit process {pid} ({name}); counted under Other")
        candidates.append((pid, role, mb))
    return main_coalition, main_mb, candidates, foreign_pids, lookup_failed

class LaunchedApp:
    def __init__(self, app_exe: str, launch_token: str, before_main: set[int]) -> None:
        self.app_exe, self.launch_token, self.before_main = app_exe, launch_token, before_main
        self.pid, self.lstart, self.attempted = None, "", False

    def new_main_pids(self) -> list[int]:
        return [pid for pid in list_main_pids(self.app_exe) if pid not in self.before_main]

    def select(self, pid: int) -> bool:
        if start := ps_field(pid, "lstart").strip():
            self.lstart, self.pid = start, pid
            return True
        return False

    def stop(self) -> bool:
        if self.pid is None or not pid_alive(self.pid):
            self.pid = None
            return True
        pid = self.pid
        if (ps_field(pid, "comm") != self.app_exe or ps_field(pid, "lstart").strip() != self.lstart) if self.lstart else (process_token_state(pid, self.launch_token) != "token"):
            warn(f"refusing to stop pid {pid}: {'it is no longer the instance this script launched' if self.lstart else 'it does not carry the launch token'}")
            self.pid = None
            return False
        for sig, polls, note in ((signal.SIGTERM, 50, ""), (signal.SIGKILL, 25, f"pid {pid} ignored SIGTERM; sending SIGKILL")):
            note and warn(note)
            try:
                os.kill(pid, sig)
            except ProcessLookupError:
                self.pid = None
                return True
            if poll_until(polls, lambda: not pid_alive(pid)):
                self.pid = None
                return True
        warn(f"pid {pid} is still running after SIGKILL")
        return False

    def cleanup(self) -> None:
        if self.pid is not None:
            self.stop()
        elif self.attempted:
            poll_until(25, lambda: next((self.stop() or True for p in self.new_main_pids() if process_token_state(p, self.launch_token) == "token" and self.select(p)), False))

def detect_instance(app: LaunchedApp) -> bool:
    deadline, fallback_pid, fallback_since = time.monotonic() + DETECT_TIMEOUT_SECONDS, None, 0.0
    while True:
        now = time.monotonic()
        states = {pid: process_token_state(pid, app.launch_token) for pid in app.new_main_pids()}
        if (token_pids := [p for p, s in states.items() if s == "token"]) and app.select(token_pids[-1]):
            return True
        noenv_pids = [] if token_pids else [p for p, s in states.items() if s == "no-env"]
        if len(noenv_pids) == 1:
            if noenv_pids[0] != fallback_pid:
                fallback_pid, fallback_since = noenv_pids[0], now
            if (now - fallback_since) >= FALLBACK_STABLE_SECONDS and app.select(noenv_pids[0]):
                return False
        else:
            fallback_pid = None
        if now >= deadline:
            late = next((p for p in app.new_main_pids() if process_token_state(p, app.launch_token) == "token"), None)
            if late is not None and app.select(late) and app.stop():
                app.attempted = False
            app.pid, app.lstart = None, ""
            fail(f"the app did not start within {DETECT_TIMEOUT_SECONDS}s; {'the late instance was stopped' if late is not None else 'no token instance was found'}")
        time.sleep(0.2)

def main(argv: list[str]) -> int:
    args = parse_args(argv)
    for tool, msg in (("footprint", "footprint not found; it is required and only available on macOS"), ("open", "open not found; this script only runs on macOS"), ("ps", "ps not found")):
        shutil.which(tool) is None and fail(msg)

    app_path, app_exe_path = resolve_app(args.app)
    app_exe, created_user_data = str(app_exe_path), args.user_data_dir is None
    if created_user_data:
        user_data_dir = Path(tempfile.mkdtemp(prefix="nicole-measure-user-data-")).resolve()
    else:
        raw_dir = Path(args.user_data_dir)
        not raw_dir.is_absolute() and fail(f"--user-data-dir must be an absolute path: {args.user_data_dir}")
        try:
            raw_dir.mkdir(parents=True, exist_ok=True)
            user_data_dir = raw_dir.resolve()
        except OSError as exc:
            fail(f"could not create user data directory: {args.user_data_dir} ({exc})")

    for pid, comm in list_processes():
        if os.path.basename(comm) in ("Nicole", "Nicole Dev"):
            warn(f"another Nicole-family app is running (pid {pid}: {comm})")
            warn("its WebKit activity is ignored by the launch token and coalition checks")

    before_main, before_webkit, launch_token = set(list_main_pids(app_exe)), set(list_webkit_processes().keys()), uuid.uuid4().hex
    app = LaunchedApp(app_exe, launch_token, before_main)
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda signum, _frame: (_ for _ in ()).throw(SystemExit(128 + signum)))

    try:
        print(f"App: {app_path}\nUser data: {user_data_dir}\nWaiting {args.wait} seconds after the app process appears.")
        app.attempted = True
        if subprocess.run(["open", "-n", "--env", f"{LAUNCH_TOKEN_VAR}={launch_token}", "--env", f"NICOLE_USER_DATA_DIR={user_data_dir}", str(app_path)]).returncode != 0:
            app.attempted = False
            fail(f"open -n failed for {app_path}")

        token_verified = detect_instance(app)
        assert app.pid is not None
        settle_deadline = time.monotonic() + args.wait
        while (rem := settle_deadline - time.monotonic()) > 0:
            time.sleep(min(0.5, rem))
        not pid_alive(app.pid) and fail(f"the launched app exited during the {args.wait}s stabilization window")

        extra_main = [pid for pid in app.new_main_pids() if pid != app.pid]
        if not token_verified and any(process_token_state(pid, launch_token) == "no-env" for pid in extra_main):
            app.pid, app.lstart = None, ""
            fail(f"another instance of {app_path} appeared and the launch token is not visible; refusing to guess (no signal sent; instances may remain running)")
        for pid in (extra_main if token_verified else ()):
            warn(f"another instance of {app_path} appeared during the measurement (pid {pid}); ignoring it")

        main_pid = app.pid
        main_coalition, main_mb, candidates, foreign_pids, lookup_failed = collect_webkit_sample(main_pid, before_webkit)
        main_coalition is None and warn(f"could not read the resource coalition of pid {main_pid}; using the PID diff only")
        foreign_pids and warn(f"WebKit processes from another application (different coalition) skipped: {', '.join(map(str, foreign_pids))}")
        not app.stop() and fail(f"the launched instance (pid {main_pid}) could not be stopped")
        app.attempted = False

        survivors: set[int] = set()
        poll_until(15, lambda: not (survivors := {pid for pid, _, _ in candidates if pid_alive(pid)}))
        survivors and warn(f"{len(survivors)} WebKit process(es) were still running after the stop; {'kept in' if main_coalition is not None else 'excluded from'} the total")

        totals, role_pids, webkit_count, survivor_excluded_mb = {k: 0 for k in ("gpu", "web", "net", "other")}, {k: [] for k in ("gpu", "web", "net", "other")}, 0, 0
        for pid, role, mb in candidates:
            if main_coalition is None and pid in survivors:
                survivor_excluded_mb += mb
            else:
                webkit_count, totals[role] = webkit_count + 1, totals[role] + mb
                role_pids[role].append(str(pid))

        attribution = "pid-diff" if main_coalition is None else ("coalition-incomplete" if lookup_failed > 0 else "coalition")
        total_mb = main_mb + sum(totals.values())
        not role_pids["web"] and fail(f"no WebContent process attributed to pid {main_pid} (attribution={attribution}, coalition_lookup_failed={lookup_failed}); sample invalid")

        row = lambda role, pids, mb: print(f"{role:<12} {pids or '-':<28} {mb:>10}")
        sep = f"{'-' * 12} {'-' * 28} {'-' * 10}"
        print(f"\n{'Role':<12} {'PID(s)':<28} {'MB':>10}\n{sep}")
        row("Main", str(main_pid), main_mb)
        for label, key in (("GPU", "gpu"), ("WebContent", "web"), ("Networking", "net"), ("Other", "other")):
            (key != "other" or role_pids["other"]) and row(label, ", ".join(role_pids[key]), totals[key])
        print(sep)
        row("Total", "", total_mb)

        status, within_budget, budget_display = 0, "unknown", "none"
        if args.budget is not None:
            budget_display, within_budget = str(args.budget), ("false" if total_mb > args.budget else "true")
            if total_mb > args.budget:
                status = 2
                print(f"Total {total_mb} MB exceeds the {args.budget} MB budget.", file=sys.stderr)
        if attribution == "coalition-incomplete" and status == 0:
            status = 1

        print(
            f"\nSUMMARY total_mb={total_mb} main_mb={main_mb} gpu_mb={totals['gpu']} webcontent_mb={totals['web']} "
            f"networking_mb={totals['net']} other_mb={totals['other']} webkit_processes={webkit_count} "
            f"foreign_webkit_processes={len(foreign_pids)} coalition_lookup_failed={lookup_failed} "
            f"survivor_webkit_processes={len(survivors)} survivor_excluded_mb={survivor_excluded_mb} "
            f"attribution={attribution} budget_mb={budget_display} within_budget={within_budget}"
        )
        return status
    finally:
        app.cleanup()
        created_user_data and shutil.rmtree(user_data_dir, ignore_errors=True)

if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
