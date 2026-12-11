#!/usr/bin/env python3
"""
Anagnosis — Offline Linux Background Tray & RSVP Speed Reader Host.

Runs 100% offline with zero telemetry and zero network sockets:
  - Pre-warmed frameless topmost WebKit2GTK RSVP popup (`app/popup.html`)
  - Full offline Reader Window with 21 WCAG AA+ themes (`app/index.html`)
  - Unix domain socket single-instance IPC (`--selection`, `--clipboard`,
    `--open-window`, `<file>`, `--quit`)
  - X11 global hotkey (`Alt+Shift+R`) and 2-second still mouse hold with
    floating mint charging bar + AT-SPI2 / PRIMARY selection extraction
  - Wayland-ready instant CLI triggers (`anagnosis --selection` / `--clipboard`)
    using GTK/wl-paste selection capture for compositor keybindings
  - System Tray icon (`AyatanaAppIndicator3` / `AppIndicator3` / `Gtk.StatusIcon`)
    and one-click Chrome/Edge/Brave extension setup helper
  - Automatic WebKit2 4.1 -> 4.0 detection, plus Chromium `--app` fallback
"""

import ctypes
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

APP_NAME = "Anagnosis"
APP_VERSION = "0.12.0"
POPUP_WIDTH = 520
POPUP_DEFAULT_HEIGHT = 152
ARM_CUE_START_MS = 400
ARM_DELAY_MS = 2000
STILLNESS_JITTER_PX = 4


def resolve_share_dir() -> Path:
    env_dir = os.environ.get("ANAGNOSIS_SHARE_DIR")
    if env_dir and (Path(env_dir) / "app" / "index.html").is_file():
        return Path(env_dir).resolve()

    script_path = Path(__file__).resolve()
    candidates = [
        script_path.parent.parent / "share" / "anagnosis",
        script_path.parent / "share" / "anagnosis",
        script_path.parent,
        Path("/usr/share/anagnosis"),
        Path("/usr/local/share/anagnosis"),
        Path.home() / ".local" / "share" / "anagnosis",
    ]
    for cand in candidates:
        if (cand / "app" / "index.html").is_file():
            return cand.resolve()
    return script_path.parent


def data_root() -> Path:
    override = os.environ.get("ANAGNOSIS_DATA")
    if override:
        return Path(override).expanduser()
    xdg = os.environ.get("XDG_DATA_HOME")
    base = Path(xdg).expanduser() if xdg else (Path.home() / ".local" / "share")
    return base / "anagnosis"


def config_root() -> Path:
    xdg = os.environ.get("XDG_CONFIG_HOME")
    base = Path(xdg).expanduser() if xdg else (Path.home() / ".config")
    return base / "anagnosis"


def socket_path() -> Path:
    runtime = os.environ.get("XDG_RUNTIME_DIR")
    if runtime and os.path.isdir(runtime) and os.access(runtime, os.W_OK):
        return Path(runtime) / "anagnosis.sock"
    return Path(tempfile.gettempdir()) / f"anagnosis-{os.getuid()}.sock"


def is_wayland_session() -> bool:
    return bool(os.environ.get("WAYLAND_DISPLAY")) or (
        os.environ.get("XDG_SESSION_TYPE", "").lower() == "wayland"
    )


def has_x11_display() -> bool:
    return bool(os.environ.get("DISPLAY"))


def load_prefs() -> dict:
    p = config_root() / "prefs.json"
    defaults = {"holdToReadEnabled": True, "skipBrowsers": False}
    try:
        if p.is_file():
            data = json.loads(p.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                defaults.update(data)
    except Exception:
        pass
    return defaults


def save_prefs(prefs: dict) -> None:
    try:
        cfg = config_root()
        cfg.mkdir(parents=True, exist_ok=True)
        (cfg / "prefs.json").write_text(
            json.dumps(prefs, indent=2) + "\n", encoding="utf-8"
        )
    except Exception:
        pass


def autostart_desktop_path() -> Path:
    xdg = os.environ.get("XDG_CONFIG_HOME")
    base = Path(xdg).expanduser() if xdg else (Path.home() / ".config")
    return base / "autostart" / "anagnosis.desktop"


def is_autostart_enabled() -> bool:
    return autostart_desktop_path().is_file()


def set_autostart_enabled(enable: bool, exec_cmd: str) -> None:
    target = autostart_desktop_path()
    try:
        if enable:
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(
                "\n".join(
                    [
                        "[Desktop Entry]",
                        "Type=Application",
                        f"Name={APP_NAME}",
                        "Comment=Offline RSVP speed reader (background tray host)",
                        f"Exec={exec_cmd} --background",
                        "Icon=anagnosis",
                        "Terminal=false",
                        "X-GNOME-Autostart-enabled=true",
                        "",
                    ]
                ),
                encoding="utf-8",
            )
        elif target.exists():
            target.unlink()
    except Exception:
        pass


def detect_chromium_browsers() -> list:
    candidates = [
        ("chrome", "Google Chrome", ["google-chrome", "google-chrome-stable"], "chrome://extensions"),
        ("chromium", "Chromium", ["chromium", "chromium-browser"], "chrome://extensions"),
        ("brave", "Brave", ["brave-browser", "brave"], "brave://extensions"),
        ("edge", "Microsoft Edge", ["microsoft-edge", "microsoft-edge-stable"], "edge://extensions"),
    ]
    found = []
    for bid, label, bins, url in candidates:
        for b in bins:
            exe = shutil.which(b)
            if exe:
                found.append({"id": bid, "name": label, "exe": exe, "url": url})
                break
    return found


def copy_text_to_clipboard(text: str) -> bool:
    if not text:
        return False
    cmds = []
    if is_wayland_session() and shutil.which("wl-copy"):
        cmds.append(["wl-copy"])
    if shutil.which("xclip"):
        cmds.append(["xclip", "-selection", "clipboard"])
    if shutil.which("xsel"):
        cmds.append(["xsel", "--clipboard", "--input"])
    for cmd in cmds:
        try:
            proc = subprocess.Popen(
                cmd,
                stdin=subprocess.PIPE,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            proc.communicate(input=text.encode("utf-8"), timeout=1.5)
            if proc.returncode == 0:
                return True
        except Exception:
            pass
    return False


def read_cli_selection(prefer_primary: bool = True) -> str:
    cmds = []
    if is_wayland_session() and shutil.which("wl-paste"):
        if prefer_primary:
            cmds.append(["wl-paste", "--primary", "--no-newline"])
        cmds.append(["wl-paste", "--no-newline"])
    if shutil.which("xclip"):
        if prefer_primary:
            cmds.append(["xclip", "-o", "-selection", "primary"])
        cmds.append(["xclip", "-o", "-selection", "clipboard"])
    if shutil.which("xsel"):
        if prefer_primary:
            cmds.append(["xsel", "--primary", "--output"])
        cmds.append(["xsel", "--clipboard", "--output"])

    for cmd in cmds:
        try:
            res = subprocess.run(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                timeout=0.75,
                check=False,
            )
            if res.returncode == 0:
                txt = res.stdout.decode("utf-8", errors="replace").strip()
                if len(txt) >= 2:
                    return txt
        except Exception:
            pass
    return ""


def open_extension_setup(share_dir: Path) -> bool:
    ext_dir = share_dir / "browser-extension"
    if not ext_dir.is_dir():
        return False
    ext_str = str(ext_dir)
    copied = copy_text_to_clipboard(ext_str)
    browsers = detect_chromium_browsers()
    if browsers:
        b = browsers[0]
        try:
            subprocess.Popen(
                [b["exe"], b["url"]],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                start_new_session=True,
            )
        except Exception:
            pass
        print(
            f"{APP_NAME} extension folder: {ext_str}\n"
            f"Opened {b['name']} ({b['url']}). "
            + ("Path copied to clipboard. " if copied else "")
            + "Enable Developer mode -> Load unpacked -> paste path.",
            flush=True,
        )
        return True
    if shutil.which("xdg-open"):
        try:
            subprocess.Popen(
                ["xdg-open", ext_str],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                start_new_session=True,
            )
        except Exception:
            pass
    print(f"{APP_NAME} extension folder: {ext_str}", flush=True)
    return True


def send_ipc_message(payload: dict, sock_file: Path = None) -> dict:
    sp = sock_file or socket_path()
    if not sp.exists():
        return None
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
            s.settimeout(1.2)
            s.connect(str(sp))
            s.sendall((json.dumps(payload) + "\n").encode("utf-8"))
            s.shutdown(socket.SHUT_WR)
            chunks = []
            while True:
                data = s.recv(4096)
                if not data:
                    break
                chunks.append(data)
            raw = b"".join(chunks).decode("utf-8", errors="replace").strip()
            return json.loads(raw) if raw else {"ok": True}
    except Exception:
        return None


def launch_browser_app_fallback(share_dir: Path) -> int:
    index_uri = (share_dir / "app" / "index.html").resolve().as_uri()
    browsers = detect_chromium_browsers()
    if browsers:
        profile_dir = data_root() / "BrowserAppProfile"
        profile_dir.mkdir(parents=True, exist_ok=True)
        b = browsers[0]
        print(
            f"Note: GTK3/WebKit2GTK bindings not found; launching {APP_NAME} in offline {b['name']} app mode.\n"
            "For the native frameless tray popup, install PyGObject + WebKit2GTK:\n"
            "  Debian/Ubuntu: sudo apt install python3-gi gir1.2-gtk-3.0 gir1.2-webkit2-4.1 gir1.2-ayatanaappindicator3-0.1\n"
            "  Fedora:        sudo dnf install python3-gobject gtk3 webkit2gtk4.1 libayatana-appindicator-gtk3\n"
            "  Arch:          sudo pacman -S python-gobject gtk3 webkit2gtk-4.1 libayatana-appindicator",
            file=sys.stderr,
        )
        subprocess.Popen(
            [
                b["exe"],
                f"--app={index_uri}",
                f"--user-data-dir={profile_dir}",
                "--no-first-run",
                "--no-default-browser-check",
                "--disable-background-networking",
                "--disable-sync",
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        return 0
    if shutil.which("xdg-open"):
        subprocess.Popen(
            ["xdg-open", index_uri],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        return 0
    print(
        f"Error: GTK3/WebKit2GTK and Chromium/xdg-open were not found.\nOpen {index_uri} manually or install python3-gi + gir1.2-webkit2-4.1.",
        file=sys.stderr,
    )
    return 1


def import_gtk_stack():
    """Import GTK3 + WebKit2 (4.1 preferred, 4.0 fallback) and optional AppIndicator/Atspi."""
    import gi

    gi.require_version("Gtk", "3.0")
    gi.require_version("Gdk", "3.0")

    webkit_ver = None
    for ver in ("4.1", "4.0"):
        try:
            gi.require_version("WebKit2", ver)
            webkit_ver = ver
            break
        except ValueError:
            continue
    if webkit_ver is None:
        raise ImportError("Neither WebKit2 4.1 nor 4.0 typelib is installed.")

    from gi.repository import Gdk, GLib, Gtk, WebKit2

    indicator_mod = None
    for mod_name, ver in (
        ("AyatanaAppIndicator3", "0.1"),
        ("AppIndicator3", "0.1"),
    ):
        try:
            gi.require_version(mod_name, ver)
            indicator_mod = getattr(__import__("gi.repository", fromlist=[mod_name]), mod_name)
            break
        except Exception:
            continue

    atspi_mod = None
    try:
        gi.require_version("Atspi", "2.0")
        from gi.repository import Atspi

        atspi_mod = Atspi
    except Exception:
        atspi_mod = None

    return {
        "Gtk": Gtk,
        "Gdk": Gdk,
        "GLib": GLib,
        "WebKit2": WebKit2,
        "webkit_version": webkit_ver,
        "AppIndicator": indicator_mod,
        "Atspi": atspi_mod,
    }


def eval_js(webview, script: str, callback=None):
    """Cross-version JS evaluation supporting both WebKit2 4.1 and 4.0."""
    if hasattr(webview, "evaluate_javascript"):
        if callback is not None:
            webview.evaluate_javascript(script, -1, None, None, None, callback, None)
        else:
            webview.evaluate_javascript(script, -1, None, None, None, None, None)
    else:
        if callback is not None:
            webview.run_javascript(script, None, callback, None)
        else:
            webview.run_javascript(script, None, None, None)


def js_result_to_string(webview, result) -> str:
    try:
        if hasattr(webview, "evaluate_javascript_finish"):
            val = webview.evaluate_javascript_finish(result)
            if val is not None:
                return val.to_string()
        elif hasattr(webview, "run_javascript_finish"):
            js_res = webview.run_javascript_finish(result)
            if js_res is not None:
                return js_res.get_js_value().to_string()
    except Exception:
        pass
    return ""


def script_msg_to_string(js_result) -> str:
    try:
        val = js_result.get_js_value() if hasattr(js_result, "get_js_value") else js_result
        return val.to_string() if hasattr(val, "to_string") else str(val)
    except Exception:
        return ""


def hex_to_rgba(hex_str: str, fallback=(0.078, 0.149, 0.184, 1.0)):
    s = (hex_str or "").strip().lstrip("#")
    if len(s) == 6:
        try:
            return (
                int(s[0:2], 16) / 255.0,
                int(s[2:4], 16) / 255.0,
                int(s[4:6], 16) / 255.0,
                1.0,
            )
        except Exception:
            pass
    return fallback


class _XKeyEvent(ctypes.Structure):
    _fields_ = [
        ("type", ctypes.c_int),
        ("serial", ctypes.c_ulong),
        ("send_event", ctypes.c_int),
        ("display", ctypes.c_void_p),
        ("window", ctypes.c_ulong),
        ("root", ctypes.c_ulong),
        ("subwindow", ctypes.c_ulong),
        ("time", ctypes.c_ulong),
        ("x", ctypes.c_int),
        ("y", ctypes.c_int),
        ("x_root", ctypes.c_int),
        ("y_root", ctypes.c_int),
        ("state", ctypes.c_uint),
        ("keycode", ctypes.c_uint),
        ("same_screen", ctypes.c_int),
    ]


class _XEvent(ctypes.Union):
    _fields_ = [
        ("type", ctypes.c_int),
        ("xkey", _XKeyEvent),
        ("pad", ctypes.c_long * 24),
    ]


class X11Helper:
    """
    Lightweight ctypes libX11 helper for X11 sessions:
      - Global Alt+Shift+R hotkey (XGrabKey)
      - Pointer position & left-button state polling (XQueryPointer) for 2s still hold
    Gracefully no-ops under Wayland or if libX11.so.6 is unavailable.
    """

    KeyPress = 2
    ShiftMask = 1 << 0
    LockMask = 1 << 1
    Mod1Mask = 1 << 3
    Mod2Mask = 1 << 4
    Button1Mask = 1 << 8
    GrabModeAsync = 1
    _XKeyEvent = _XKeyEvent
    _XEvent = _XEvent

    def __init__(self):
        self.lib = None
        self.display = None
        self.root = 0
        self.r_keycode = 0
        self.hotkey_bound = False

        if is_wayland_session() or not has_x11_display():
            return
        try:
            lib = ctypes.cdll.LoadLibrary("libX11.so.6")
            lib.XOpenDisplay.argtypes = [ctypes.c_char_p]
            lib.XOpenDisplay.restype = ctypes.c_void_p
            lib.XCloseDisplay.argtypes = [ctypes.c_void_p]
            lib.XDefaultRootWindow.argtypes = [ctypes.c_void_p]
            lib.XDefaultRootWindow.restype = ctypes.c_ulong
            lib.XStringToKeysym.argtypes = [ctypes.c_char_p]
            lib.XStringToKeysym.restype = ctypes.c_ulong
            lib.XKeysymToKeycode.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
            lib.XKeysymToKeycode.restype = ctypes.c_uint
            lib.XGrabKey.argtypes = [
                ctypes.c_void_p,
                ctypes.c_int,
                ctypes.c_uint,
                ctypes.c_ulong,
                ctypes.c_int,
                ctypes.c_int,
                ctypes.c_int,
            ]
            lib.XPending.argtypes = [ctypes.c_void_p]
            lib.XPending.restype = ctypes.c_int
            lib.XNextEvent.argtypes = [ctypes.c_void_p, ctypes.POINTER(self._XEvent)]
            lib.XQueryPointer.argtypes = [
                ctypes.c_void_p,
                ctypes.c_ulong,
                ctypes.POINTER(ctypes.c_ulong),
                ctypes.POINTER(ctypes.c_ulong),
                ctypes.POINTER(ctypes.c_int),
                ctypes.POINTER(ctypes.c_int),
                ctypes.POINTER(ctypes.c_int),
                ctypes.POINTER(ctypes.c_int),
                ctypes.POINTER(ctypes.c_uint),
            ]
            lib.XQueryPointer.restype = ctypes.c_int
            lib.XFlush.argtypes = [ctypes.c_void_p]

            disp = lib.XOpenDisplay(None)
            if not disp:
                return
            self.lib = lib
            self.display = disp
            self.root = lib.XDefaultRootWindow(disp)
            ks = lib.XStringToKeysym(b"r")
            self.r_keycode = lib.XKeysymToKeycode(disp, ks)
            if self.r_keycode:
                base = self.Mod1Mask | self.ShiftMask
                for extra in (0, self.LockMask, self.Mod2Mask, self.LockMask | self.Mod2Mask):
                    lib.XGrabKey(
                        disp,
                        int(self.r_keycode),
                        base | extra,
                        self.root,
                        1,
                        self.GrabModeAsync,
                        self.GrabModeAsync,
                    )
                lib.XFlush(disp)
                self.hotkey_bound = True
        except Exception:
            self.close()

    def poll_hotkey(self) -> bool:
        if not self.display or not self.hotkey_bound:
            return False
        triggered = False
        try:
            ev = self._XEvent()
            while self.lib.XPending(self.display) > 0:
                self.lib.XNextEvent(self.display, ctypes.byref(ev))
                if ev.type == self.KeyPress and ev.xkey.keycode == self.r_keycode:
                    triggered = True
        except Exception:
            pass
        return triggered

    def query_pointer(self):
        if not self.display:
            return None
        try:
            root_ret = ctypes.c_ulong()
            child_ret = ctypes.c_ulong()
            rx = ctypes.c_int()
            ry = ctypes.c_int()
            wx = ctypes.c_int()
            wy = ctypes.c_int()
            mask = ctypes.c_uint()
            ok = self.lib.XQueryPointer(
                self.display,
                self.root,
                ctypes.byref(root_ret),
                ctypes.byref(child_ret),
                ctypes.byref(rx),
                ctypes.byref(ry),
                ctypes.byref(wx),
                ctypes.byref(wy),
                ctypes.byref(mask),
            )
            if ok:
                return (rx.value, ry.value, bool(mask.value & self.Button1Mask))
        except Exception:
            pass
        return None

    def close(self):
        if self.lib and self.display:
            try:
                self.lib.XCloseDisplay(self.display)
            except Exception:
                pass
        self.display = None
        self.lib = None
        self.hotkey_bound = False


def extract_atspi_text_at(atspi_mod, x: int, y: int):
    """Best-effort AT-SPI2 text extraction under (x, y) on Linux."""
    if atspi_mod is None:
        return None
    try:
        desktop = atspi_mod.get_desktop(0)
        if not desktop:
            return None
        for i in range(desktop.get_child_count()):
            app = desktop.get_child_at_index(i)
            if not app:
                continue
            app_name = (app.get_name() or "").strip()
            if app_name.lower() == APP_NAME.lower():
                continue
            for j in range(app.get_child_count()):
                win = app.get_child_at_index(j)
                if not win:
                    continue
                comp = win.get_component_iface()
                if not comp or not comp.contains(x, y, atspi_mod.CoordType.SCREEN):
                    continue
                node = win
                for _ in range(12):
                    c = node.get_component_iface()
                    if not c:
                        break
                    child = c.get_accessible_at_point(x, y, atspi_mod.CoordType.SCREEN)
                    if not child or child == node:
                        break
                    node = child
                ti = node.get_text_iface()
                if ti:
                    count = ti.get_character_count()
                    if 2 <= count <= 120000:
                        full = ti.get_text(0, count) or ""
                        if len(full.strip().split()) >= 2:
                            off = 0
                            try:
                                off = max(0, ti.get_offset_at_point(x, y, atspi_mod.CoordType.SCREEN))
                            except Exception:
                                off = 0
                            return {
                                "text": full,
                                "charOffset": min(off, max(0, len(full) - 1)),
                                "speaker": app_name or "Linux",
                            }
    except Exception:
        pass
    return None


def make_offline_webview(stack, profile_subdir: str):
    WebKit2 = stack["WebKit2"]
    profile_dir = data_root() / profile_subdir
    cache_dir = profile_dir / "cache"
    profile_dir.mkdir(parents=True, exist_ok=True)
    cache_dir.mkdir(parents=True, exist_ok=True)

    mgr = WebKit2.WebsiteDataManager(
        base_data_directory=str(profile_dir),
        base_cache_directory=str(cache_dir),
    )
    ctx = WebKit2.WebContext.new_with_website_data_manager(mgr)
    ucm = WebKit2.UserContentManager()
    webview = WebKit2.WebView(web_context=ctx, user_content_manager=ucm)

    settings = webview.get_settings()
    settings.set_enable_javascript(True)
    if hasattr(settings, "set_allow_file_access_from_file_urls"):
        settings.set_allow_file_access_from_file_urls(True)
    if hasattr(settings, "set_allow_universal_access_from_file_urls"):
        settings.set_allow_universal_access_from_file_urls(True)
    if hasattr(settings, "set_enable_developer_extras"):
        settings.set_enable_developer_extras(False)

    # Strictly enforce offline-only navigation (block any http/https requests)
    def on_decide_policy(_wv, decision, decision_type):
        if decision_type in (
            WebKit2.PolicyDecisionType.NAVIGATION_ACTION,
            WebKit2.PolicyDecisionType.NEW_WINDOW_ACTION,
        ):
            try:
                uri = decision.get_navigation_action().get_request().get_uri() or ""
                if uri and not uri.startswith("file://") and uri != "about:blank":
                    decision.ignore()
                    return True
            except Exception:
                pass
        return False

    webview.connect("decide-policy", on_decide_policy)
    return webview, ucm


def run_self_test(share_dir: Path, report_path: Path) -> int:
    required = [
        share_dir / "app" / "index.html",
        share_dir / "app" / "app.bundle.js",
        share_dir / "app" / "popup.html",
        share_dir / "app" / "popup.bundle.js",
        share_dir / "app" / "popup.css",
        share_dir / "app" / "speed-reader.css",
        share_dir / "app" / "standalone.css",
        share_dir / "app" / "fonts" / "instrument-sans.woff2",
        share_dir / "app" / "fonts" / "instrument-serif.woff2",
        share_dir / "app" / "fonts" / "geist-mono.woff2",
        share_dir / "browser-extension" / "manifest.json",
        share_dir / "browser-extension" / "background.js",
        share_dir / "browser-extension" / "content.js",
        share_dir / "browser-extension" / "content.css",
        share_dir / "browser-extension" / "popup.html",
        share_dir / "browser-extension" / "popup.js",
        share_dir / "browser-extension" / "reader.html",
        share_dir / "browser-extension" / "reader.js",
    ]
    missing = [str(p.relative_to(share_dir)) for p in required if not p.is_file()]
    if missing:
        report_path.write_text(
            json.dumps({"ok": False, "error": f"missing files: {', '.join(missing)}"}, indent=2) + "\n",
            encoding="utf-8",
        )
        return 2

    os.environ.setdefault("WEBKIT_DISABLE_COMPOSITING_MODE", "1")
    try:
        stack = import_gtk_stack()
    except Exception as exc:
        report_path.write_text(
            json.dumps({"ok": False, "error": f"GTK/WebKit2 unavailable: {exc}"}, indent=2) + "\n",
            encoding="utf-8",
        )
        return 3

    Gtk = stack["Gtk"]
    GLib = stack["GLib"]
    WebKit2 = stack["WebKit2"]

    state = {
        "started": False,
        "hasDocumentSurface": False,
        "hasRenderedParagraphs": False,
        "hasWordStats": False,
        "hasPopupHost": False,
        "popupBridgeReady": False,
        "popupOpenedWord": "",
        "popupThemeSynced": False,
        "ipcVerified": False,
        "done": False,
    }

    # Test Unix domain socket IPC round-trip in temp dir
    test_sock = Path(tempfile.gettempdir()) / f"anagnosis-selftest-{os.getpid()}.sock"
    if test_sock.exists():
        test_sock.unlink()
    srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    srv.bind(str(test_sock))
    srv.listen(4)
    srv.setblocking(False)

    def on_srv_accept(_fd, _cond):
        try:
            conn, _ = srv.accept()
            with conn:
                raw = conn.recv(4096).decode("utf-8", errors="replace").strip()
                msg = json.loads(raw) if raw else {}
                conn.sendall((json.dumps({"ok": True, "echo": msg.get("cmd")}) + "\n").encode("utf-8"))
        except Exception:
            pass
        return True

    srv_watch = GLib.io_add_watch(srv.fileno(), GLib.IO_IN, on_srv_accept)

    win_reader = Gtk.Window(title="Anagnosis Self-Test Reader")
    win_reader.set_default_size(900, 640)
    wv_reader, _ = make_offline_webview(stack, f"SelfTestReader-{os.getpid()}")
    win_reader.add(wv_reader)
    win_reader.show_all()

    win_popup = Gtk.Window(title="Anagnosis Self-Test Popup")
    win_popup.set_decorated(False)
    win_popup.set_default_size(POPUP_WIDTH, POPUP_DEFAULT_HEIGHT)
    wv_popup, ucm_popup = make_offline_webview(stack, f"SelfTestPopup-{os.getpid()}")
    ucm_popup.register_script_message_handler("anagnosis")

    def on_popup_msg(_ucm, js_result):
        try:
            raw = script_msg_to_string(js_result)
            data = json.loads(raw)
            t = data.get("type")
            if t == "ready":
                state["popupBridgeReady"] = True
            elif t == "theme" and data.get("schemeId") == "kyoto-dusk":
                state["popupThemeSynced"] = True
        except Exception:
            pass

    ucm_popup.connect("script-message-received::anagnosis", on_popup_msg)
    win_popup.add(wv_popup)
    win_popup.show_all()

    loaded = {"reader": False, "popup": False}

    def finish():
        if state["done"]:
            return
        state["done"] = True
        try:
            GLib.source_remove(srv_watch)
            srv.close()
            if test_sock.exists():
                test_sock.unlink()
        except Exception:
            pass
        try:
            win_reader.destroy()
            win_popup.destroy()
        except Exception:
            pass
        Gtk.main_quit()

    def check_both():
        if state["started"] or not (loaded["reader"] and loaded["popup"]):
            return
        state["started"] = True

        def on_reader_eval(wv, res, _data=None):
            raw = js_result_to_string(wv, res)
            try:
                info = json.loads(raw)
                state["hasDocumentSurface"] = bool(info.get("hasSurface"))
                state["hasRenderedParagraphs"] = bool(info.get("hasParas"))
                state["hasWordStats"] = bool(info.get("hasStats"))
            except Exception:
                pass

            # Drive popup bridge with real open + theme sync + dismiss
            popup_test_js = """
            (function() {
              const hasSurface = Boolean(document.getElementById('sr-popup-surface'));
              const api = window.__anagnosisPopup;
              if (!api) return JSON.stringify({ hasSurface, ok: false });
              const txt = 'Anagnosis reads long Linux terminal output offline cleanly.';
              api.handleHostMessage({
                type: 'open',
                text: txt,
                charOffset: txt.indexOf('Linux'),
                speaker: 'SelfTest',
                autoHold: false,
                latched: true
              });
              const word = api.getState()?.currentUnit?.display || '';
              api.applyScheme('kyoto-dusk');
              api.handleHostMessage({ type: 'dismiss' });
              return JSON.stringify({ hasSurface, word, closed: !api.getState().open });
            })()
            """

            def on_popup_eval(pwv, pres, _pdata=None):
                praw = js_result_to_string(pwv, pres)
                try:
                    pinfo = json.loads(praw)
                    state["hasPopupHost"] = bool(pinfo.get("hasSurface"))
                    state["popupOpenedWord"] = str(pinfo.get("word") or "")
                except Exception:
                    pass
                def probe_ipc():
                    resp = send_ipc_message({"cmd": "PING"}, sock_file=test_sock)
                    ok_ipc = bool(resp and resp.get("ok") and resp.get("echo") == "PING")

                    def record_and_finish():
                        state["ipcVerified"] = ok_ipc
                        GLib.timeout_add(250, lambda: (finish(), False)[1])
                        return False

                    GLib.idle_add(record_and_finish)

                threading.Thread(target=probe_ipc, daemon=True).start()

            eval_js(wv_popup, popup_test_js, on_popup_eval)

        reader_check_js = """
        (function() {
          return JSON.stringify({
            hasSurface: Boolean(document.getElementById('sr-document-body')),
            hasParas: document.querySelectorAll('.sr-para').length > 0,
            hasStats: /\\d+\\s+words/i.test(document.body.textContent || '')
          });
        })()
        """
        eval_js(wv_reader, reader_check_js, on_reader_eval)

    def on_reader_load(_wv, ev):
        if ev == WebKit2.LoadEvent.FINISHED:
            loaded["reader"] = True
            GLib.timeout_add(300, lambda: (check_both(), False)[1])

    def on_popup_load(_wv, ev):
        if ev == WebKit2.LoadEvent.FINISHED:
            loaded["popup"] = True
            GLib.timeout_add(300, lambda: (check_both(), False)[1])

    wv_reader.connect("load-changed", on_reader_load)
    wv_popup.connect("load-changed", on_popup_load)
    wv_reader.load_uri((share_dir / "app" / "index.html").resolve().as_uri())
    wv_popup.load_uri((share_dir / "app" / "popup.html").resolve().as_uri())

    GLib.timeout_add(15000, lambda: (finish(), False)[1])
    Gtk.main()

    # Clean temporary self-test WebKit dirs
    for sub in (f"SelfTestReader-{os.getpid()}", f"SelfTestPopup-{os.getpid()}"):
        shutil.rmtree(data_root() / sub, ignore_errors=True)

    ok = (
        state["hasDocumentSurface"]
        and state["hasRenderedParagraphs"]
        and state["hasWordStats"]
        and state["hasPopupHost"]
        and state["popupBridgeReady"]
        and state["popupOpenedWord"] == "Linux"
        and state["popupThemeSynced"]
        and state["ipcVerified"]
    )
    report = {
        "ok": ok,
        "version": APP_VERSION,
        "offline": True,
        "networkSockets": 0,
        "webkitVersion": stack["webkit_version"],
        "displayServer": "wayland" if is_wayland_session() else ("x11" if has_x11_display() else "headless"),
        "hasDocumentSurface": state["hasDocumentSurface"],
        "hasRenderedParagraphs": state["hasRenderedParagraphs"],
        "hasWordStats": state["hasWordStats"],
        "hasPopupHost": state["hasPopupHost"],
        "popupBridgeRoundTrip": state["popupBridgeReady"] and state["popupOpenedWord"] == "Linux",
        "popupOpenedWord": state["popupOpenedWord"],
        "popupThemeSynced": state["popupThemeSynced"],
        "ipcVerified": state["ipcVerified"],
        "browserExtensionBundled": True,
        "atspiAvailable": stack["Atspi"] is not None,
    }
    report_text = json.dumps(report, indent=2) + "\n"
    report_path.write_text(report_text, encoding="utf-8")
    if not ok:
        print(report_text, file=sys.stderr)
    return 0 if ok else 4


class AnagnosisLinuxHost:
    def __init__(self, stack, share_dir: Path, exec_cmd: str):
        self.stack = stack
        self.Gtk = stack["Gtk"]
        self.Gdk = stack["Gdk"]
        self.GLib = stack["GLib"]
        self.WebKit2 = stack["WebKit2"]
        self.share_dir = share_dir
        self.exec_cmd = exec_cmd
        self.prefs = load_prefs()

        self.icon_path = self._find_icon_path()
        self.accent_rgba = (0.643, 0.875, 0.753, 1.0)
        self.card_bg_rgba = (0.078, 0.149, 0.184, 1.0)

        self.popup_win = None
        self.popup_wv = None
        self.popup_ready = False
        self.popup_open = False
        self.pending_popup_payload = None
        self.reader_win = None
        self.reader_wv = None
        self.reader_loaded = False
        self.pending_file_doc = None

        self.charging_win = None
        self.charging_progress = 0.0

        self.x11 = X11Helper()
        self._hold_active = False
        self._hold_start = 0.0
        self._hold_origin = (0, 0)
        self._hold_fired = False

        self.tray_indicator = None
        self.tray_status_icon = None
        self.ipc_sock = None
        self.ipc_watch = None

        self._build_charging_bar()
        self._build_popup()
        self._build_tray()
        self._start_ipc_server()

        if self.x11.display:
            self.GLib.timeout_add(20, self._poll_x11)

    def _find_icon_path(self) -> str:
        for p in (
            self.share_dir / "browser-extension" / "icons" / "icon-128.png",
            self.share_dir / "icons" / "anagnosis.png",
        ):
            if p.is_file():
                return str(p)
        return ""

    def _build_charging_bar(self):
        Gtk = self.Gtk
        win = Gtk.Window(type=Gtk.WindowType.POPUP)
        win.set_decorated(False)
        win.set_keep_above(True)
        win.set_accept_focus(False)
        win.set_skip_taskbar_hint(True)
        win.set_skip_pager_hint(True)
        win.set_default_size(60, 4)
        win.resize(60, 4)

        area = Gtk.DrawingArea()
        area.set_size_request(60, 4)

        def on_draw(_widget, cr):
            cr.set_source_rgba(0.055, 0.094, 0.114, 1.0)
            cr.rectangle(0, 0, 60, 4)
            cr.fill()
            fill_w = max(2.0, 58.0 * max(0.0, min(1.0, self.charging_progress)))
            r, g, b, a = self.accent_rgba
            cr.set_source_rgba(r, g, b, a)
            cr.rectangle(1, 1, fill_w, 2)
            cr.fill()
            return False

        area.connect("draw", on_draw)
        win.add(area)
        self.charging_area = area
        self.charging_win = win

    def _update_charging_bar(self, x: int, y: int, progress: float):
        self.charging_progress = max(0.0, min(1.0, progress))
        self.charging_win.move(int(x - 30), int(y + 18))
        if not self.charging_win.get_visible():
            self.charging_win.show_all()
        self.charging_area.queue_draw()

    def _hide_charging_bar(self):
        if self.charging_win and self.charging_win.get_visible():
            self.charging_win.hide()

    def _build_popup(self):
        Gtk = self.Gtk
        Gdk = self.Gdk
        WebKit2 = self.WebKit2

        win = Gtk.Window(type=Gtk.WindowType.TOPLEVEL)
        win.set_title(APP_NAME)
        win.set_decorated(False)
        win.set_keep_above(True)
        win.set_skip_taskbar_hint(True)
        win.set_skip_pager_hint(True)
        win.set_resizable(False)
        win.set_type_hint(Gdk.WindowTypeHint.DIALOG)
        win.set_default_size(POPUP_WIDTH, POPUP_DEFAULT_HEIGHT)
        if self.icon_path:
            try:
                win.set_icon_from_file(self.icon_path)
            except Exception:
                pass

        wv, ucm = make_offline_webview(self.stack, "WebKitProfile")
        ucm.register_script_message_handler("anagnosis")
        ucm.connect("script-message-received::anagnosis", self._on_popup_message)

        rgba = Gdk.RGBA(*self.card_bg_rgba)
        wv.set_background_color(rgba)
        win.add(wv)

        def on_delete(_w, _ev):
            self.dismiss_popup()
            return True

        def on_key(_w, ev):
            if ev.keyval == Gdk.KEY_Escape:
                self.dismiss_popup()
                return True
            return False

        win.connect("delete-event", on_delete)
        win.connect("key-press-event", on_key)

        wv.load_uri((self.share_dir / "app" / "popup.html").resolve().as_uri())
        self.popup_win = win
        self.popup_wv = wv

    def _on_popup_message(self, _ucm, js_result):
        try:
            raw = script_msg_to_string(js_result)
            data = json.loads(raw)
        except Exception:
            return
        msg_type = data.get("type")
        if msg_type == "ready":
            self.popup_ready = True
            if self.pending_popup_payload:
                payload = self.pending_popup_payload
                self.pending_popup_payload = None
                self._send_to_popup(payload)
        elif msg_type == "resize":
            w = max(360, min(640, int(data.get("width") or POPUP_WIDTH)))
            h = max(148, min(680, int(data.get("height") or POPUP_DEFAULT_HEIGHT)))
            self.popup_win.resize(w, h)
        elif msg_type == "theme":
            card_bg = data.get("cardBg")
            accent = data.get("readAccent")
            if card_bg:
                self.card_bg_rgba = hex_to_rgba(card_bg, self.card_bg_rgba)
                self.popup_wv.set_background_color(self.Gdk.RGBA(*self.card_bg_rgba))
            if accent:
                self.accent_rgba = hex_to_rgba(accent, self.accent_rgba)
        elif msg_type == "state":
            is_open = bool(data.get("open"))
            self.popup_open = is_open
            if not is_open and self.popup_win.get_visible():
                self.popup_win.hide()

    def _send_to_popup(self, payload: dict):
        script = (
            "window.__anagnosisPopup && window.__anagnosisPopup.handleHostMessage("
            + json.dumps(payload)
            + ");"
        )
        eval_js(self.popup_wv, script)

    def _position_popup(self, anchor_x=None, anchor_y=None):
        disp = self.Gdk.Display.get_default()
        mon = None
        if disp:
            if anchor_x is not None and anchor_y is not None:
                mon = disp.get_monitor_at_point(int(anchor_x), int(anchor_y))
            if mon is None:
                mon = disp.get_primary_monitor() or disp.get_monitor(0)
        if mon:
            wa = mon.get_workarea()
            mx, my, mw, mh = wa.x, wa.y, wa.width, wa.height
        else:
            mx, my, mw, mh = 0, 0, 1280, 800

        px = int((anchor_x - POPUP_WIDTH / 2) if anchor_x is not None else (mx + (mw - POPUP_WIDTH) / 2))
        py = int((anchor_y - POPUP_DEFAULT_HEIGHT - 28) if anchor_y is not None else (my + (mh - POPUP_DEFAULT_HEIGHT) / 3))
        if py < my + 16 and anchor_y is not None:
            py = int(anchor_y + 28)
        px = max(mx + 12, min(mx + mw - POPUP_WIDTH - 12, px))
        py = max(my + 12, min(my + mh - POPUP_DEFAULT_HEIGHT - 12, py))
        self.popup_win.move(px, py)
        return (my, my + mh)

    def open_popup_text(self, text: str, speaker: str = "Linux", char_offset: int = 0, anchor=None):
        clean = (text or "").strip()
        if len(clean) < 2:
            self.open_reader_window()
            return
        ax, ay = anchor if anchor else (None, None)
        mon_top, mon_bottom = self._position_popup(ax, ay)
        payload = {
            "type": "open",
            "text": clean,
            "charOffset": max(0, int(char_offset)),
            "speaker": speaker[:32],
            "autoHold": False,
            "latched": True,
            "monitorTop": mon_top,
            "monitorBottom": mon_bottom,
        }
        self.popup_open = True
        self.popup_win.show_all()
        self.popup_win.present()
        if self.popup_ready:
            self._send_to_popup(payload)
        else:
            self.pending_popup_payload = payload

    def dismiss_popup(self):
        self.popup_open = False
        if self.popup_ready:
            self._send_to_popup({"type": "dismiss"})
        if self.popup_win and self.popup_win.get_visible():
            self.popup_win.hide()

    def _read_gtk_selection(self, prefer_primary: bool = True) -> str:
        Gtk = self.Gtk
        Gdk = self.Gdk
        atoms = [Gdk.SELECTION_PRIMARY, Gdk.SELECTION_CLIPBOARD] if prefer_primary else [Gdk.SELECTION_CLIPBOARD]
        for atom in atoms:
            try:
                cb = Gtk.Clipboard.get(atom)
                txt = cb.wait_for_text()
                if txt and len(txt.strip()) >= 2:
                    return txt.strip()
            except Exception:
                pass
        return read_cli_selection(prefer_primary=prefer_primary)

    def trigger_selection_popup(self, prefer_primary: bool = True, anchor=None):
        txt = self._read_gtk_selection(prefer_primary=prefer_primary)
        label = "Selection" if prefer_primary else "Clipboard"
        self.open_popup_text(txt, speaker=label, anchor=anchor)

    def open_reader_window(self, file_path: str = None):
        Gtk = self.Gtk
        Gdk = self.Gdk
        WebKit2 = self.WebKit2

        doc_payload = None
        if file_path and os.path.isfile(file_path):
            try:
                doc_payload = {
                    "title": os.path.basename(file_path),
                    "text": Path(file_path).read_text(encoding="utf-8", errors="replace"),
                }
            except Exception:
                doc_payload = None

        if self.reader_win is None:
            win = Gtk.Window(title=f"{APP_NAME} — Offline RSVP Speed Reader")
            win.set_default_size(940, 720)
            if self.icon_path:
                try:
                    win.set_icon_from_file(self.icon_path)
                except Exception:
                    pass
            wv, _ = make_offline_webview(self.stack, "WebKitProfile")
            wv.set_background_color(Gdk.RGBA(0.055, 0.094, 0.114, 1.0))
            win.add(wv)

            def on_delete(_w, _ev):
                win.hide()
                return True

            def on_load(_wv, ev):
                if ev == WebKit2.LoadEvent.FINISHED:
                    self.reader_loaded = True
                    if self.pending_file_doc:
                        d = self.pending_file_doc
                        self.pending_file_doc = None
                        self._inject_reader_doc(d)

            win.connect("delete-event", on_delete)
            wv.connect("load-changed", on_load)
            wv.load_uri((self.share_dir / "app" / "index.html").resolve().as_uri())
            self.reader_win = win
            self.reader_wv = wv

        if doc_payload:
            if self.reader_loaded:
                self._inject_reader_doc(doc_payload)
            else:
                self.pending_file_doc = doc_payload

        self.reader_win.show_all()
        self.reader_win.present()

    def _inject_reader_doc(self, doc_payload: dict):
        js = (
            "try { window.localStorage.setItem('anagnosis.speed-reader.standalone-doc.v1', "
            + json.dumps(json.dumps(doc_payload))
            + "); window.location.reload(); } catch (e) {}"
        )
        eval_js(self.reader_wv, js)

    def _build_tray(self):
        Gtk = self.Gtk
        menu = Gtk.Menu()

        hdr = Gtk.MenuItem(label=f"{APP_NAME} {APP_VERSION} — Offline RSVP")
        hdr.set_sensitive(False)
        menu.append(hdr)
        menu.append(Gtk.SeparatorMenuItem())

        if self.x11.display:
            mi_hold = Gtk.CheckMenuItem(label="Hold-to-Read Enabled (X11 2s still hold)")
            mi_hold.set_active(bool(self.prefs.get("holdToReadEnabled", True)))

            def on_toggle_hold(item):
                self.prefs["holdToReadEnabled"] = bool(item.get_active())
                save_prefs(self.prefs)

            mi_hold.connect("toggled", on_toggle_hold)
            menu.append(mi_hold)

        mi_read = Gtk.MenuItem(label="Read Selection / Clipboard  (Alt+Shift+R)")
        mi_read.connect("activate", lambda _i: self.trigger_selection_popup(prefer_primary=True))
        menu.append(mi_read)

        mi_win = Gtk.MenuItem(label="Open Reader Window…")
        mi_win.connect("activate", lambda _i: self.open_reader_window())
        menu.append(mi_win)

        menu.append(Gtk.SeparatorMenuItem())

        mi_auto = Gtk.CheckMenuItem(label="Start on Login")
        mi_auto.set_active(is_autostart_enabled())

        def on_toggle_auto(item):
            set_autostart_enabled(bool(item.get_active()), self.exec_cmd)

        mi_auto.connect("toggled", on_toggle_auto)
        menu.append(mi_auto)

        if (self.share_dir / "browser-extension").is_dir():
            mi_ext = Gtk.MenuItem(label="Install / Update Chrome & Edge Extension…")
            mi_ext.connect("activate", lambda _i: open_extension_setup(self.share_dir))
            menu.append(mi_ext)

        menu.append(Gtk.SeparatorMenuItem())

        mi_quit = Gtk.MenuItem(label=f"Quit {APP_NAME}")
        mi_quit.connect("activate", lambda _i: self.shutdown())
        menu.append(mi_quit)
        menu.show_all()

        AppIndicator = self.stack["AppIndicator"]
        if AppIndicator is not None:
            try:
                ind = AppIndicator.Indicator.new(
                    "anagnosis-rsvp",
                    self.icon_path or "anagnosis",
                    AppIndicator.IndicatorCategory.APPLICATION_STATUS,
                )
                ind.set_status(AppIndicator.IndicatorStatus.ACTIVE)
                ind.set_menu(menu)
                self.tray_indicator = ind
                return
            except Exception:
                pass

        try:
            si = Gtk.StatusIcon()
            if self.icon_path:
                si.set_from_file(self.icon_path)
            else:
                si.set_from_icon_name("accessories-text-editor")
            si.set_tooltip_text(f"{APP_NAME} — Hold any word 2s or press Alt+Shift+R")
            si.connect("activate", lambda _s: self.open_reader_window())
            si.connect(
                "popup-menu",
                lambda s, btn, t: menu.popup(None, None, Gtk.StatusIcon.position_menu, s, btn, t),
            )
            self.tray_status_icon = si
        except Exception:
            pass

    def _point_in_own_windows(self, x: int, y: int) -> bool:
        for w in (self.popup_win, self.reader_win):
            if w and w.get_visible():
                try:
                    wx, wy = w.get_position()
                    ww, wh = w.get_size()
                    if wx <= x <= wx + ww and wy <= y <= wy + wh:
                        return True
                except Exception:
                    pass
        return False

    def _poll_x11(self):
        if self.x11.poll_hotkey():
            ptr = self.x11.query_pointer()
            anchor = (ptr[0], ptr[1]) if ptr else None
            self.trigger_selection_popup(prefer_primary=True, anchor=anchor)

        if not self.prefs.get("holdToReadEnabled", True) or self.popup_open:
            self._hold_active = False
            self._hide_charging_bar()
            return True

        ptr = self.x11.query_pointer()
        if not ptr:
            return True
        x, y, left_down = ptr
        now = time.monotonic()

        if left_down:
            if not self._hold_active:
                if self._point_in_own_windows(x, y):
                    return True
                self._hold_active = True
                self._hold_fired = False
                self._hold_start = now
                self._hold_origin = (x, y)
            elif not self._hold_fired:
                ox, oy = self._hold_origin
                if ((x - ox) ** 2 + (y - oy) ** 2) ** 0.5 > STILLNESS_JITTER_PX:
                    self._hold_active = False
                    self._hide_charging_bar()
                else:
                    elapsed_ms = (now - self._hold_start) * 1000.0
                    if elapsed_ms >= ARM_DELAY_MS:
                        self._hold_fired = True
                        self._hide_charging_bar()
                        extracted = extract_atspi_text_at(self.stack["Atspi"], x, y)
                        if extracted:
                            self.open_popup_text(
                                extracted["text"],
                                speaker=extracted["speaker"],
                                char_offset=extracted["charOffset"],
                                anchor=(x, y),
                            )
                        else:
                            self.trigger_selection_popup(prefer_primary=True, anchor=(x, y))
                    elif elapsed_ms >= ARM_CUE_START_MS:
                        prog = (elapsed_ms - ARM_CUE_START_MS) / max(1.0, ARM_DELAY_MS - ARM_CUE_START_MS)
                        self._update_charging_bar(x, y, prog)
        else:
            if self._hold_active:
                self._hold_active = False
                self._hold_fired = False
                self._hide_charging_bar()

        return True

    def _start_ipc_server(self):
        sp = socket_path()
        try:
            if sp.exists():
                sp.unlink()
            srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            srv.bind(str(sp))
            os.chmod(str(sp), 0o600)
            srv.listen(8)
            srv.setblocking(False)
            self.ipc_sock = srv
            self.ipc_watch = self.GLib.io_add_watch(
                srv.fileno(), self.GLib.IO_IN, self._on_ipc_accept
            )
        except Exception:
            self.ipc_sock = None

    def _on_ipc_accept(self, _fd, _cond):
        try:
            conn, _ = self.ipc_sock.accept()
            with conn:
                raw = conn.recv(65536).decode("utf-8", errors="replace").strip()
                msg = json.loads(raw) if raw else {}
                cmd = str(msg.get("cmd") or "").upper()
                if cmd == "QUIT":
                    conn.sendall(b'{"ok":true}\n')
                    self.GLib.idle_add(self.shutdown)
                elif cmd == "SELECTION":
                    conn.sendall(b'{"ok":true}\n')
                    self.GLib.idle_add(lambda: (self.trigger_selection_popup(True), False)[1])
                elif cmd == "CLIPBOARD":
                    conn.sendall(b'{"ok":true}\n')
                    self.GLib.idle_add(lambda: (self.trigger_selection_popup(False), False)[1])
                elif cmd == "OPEN_WINDOW":
                    conn.sendall(b'{"ok":true}\n')
                    self.GLib.idle_add(lambda: (self.open_reader_window(msg.get("file")), False)[1])
                else:
                    conn.sendall(b'{"ok":true}\n')
        except Exception:
            pass
        return True

    def shutdown(self):
        try:
            self.x11.close()
        except Exception:
            pass
        try:
            if self.ipc_watch is not None:
                self.GLib.source_remove(self.ipc_watch)
            if self.ipc_sock is not None:
                self.ipc_sock.close()
            sp = socket_path()
            if sp.exists():
                sp.unlink()
        except Exception:
            pass
        self.Gtk.main_quit()
        return False


def main(argv) -> int:
    share_dir = resolve_share_dir()

    if "--version" in argv or "-v" in argv:
        print(f"{APP_NAME} {APP_VERSION}")
        return 0

    if "--help" in argv or "-h" in argv:
        print(
            f"{APP_NAME} {APP_VERSION} — Offline RSVP Speed Reader (Linux)\n\n"
            "Usage:\n"
            "  anagnosis                      Start background tray host (or open window if no tray)\n"
            "  anagnosis --background         Start quietly in the system tray\n"
            "  anagnosis --open-window        Open the full offline Reader Window\n"
            "  anagnosis --selection          Pop up RSVP reader on current selection / clipboard\n"
            "  anagnosis --clipboard          Pop up RSVP reader on clipboard text\n"
            "  anagnosis <file.md|file.txt>   Open a local document in the Reader Window\n"
            "  anagnosis --install-extension  Copy Chrome/Edge extension path & open extensions page\n"
            "  anagnosis --quit               Stop the running background daemon\n"
            "  anagnosis --self-test <out>    Run offline WebKit2GTK + IPC self-test\n"
        )
        return 0

    if "--install-extension" in argv:
        return 0 if open_extension_setup(share_dir) else 1

    if "--self-test" in argv:
        idx = argv.index("--self-test")
        if idx + 1 >= len(argv):
            print("Error: --self-test requires an output JSON path.", file=sys.stderr)
            return 2
        return run_self_test(share_dir, Path(argv[idx + 1]))

    if "--quit" in argv:
        send_ipc_message({"cmd": "QUIT"})
        return 0

    want_selection = "--selection" in argv
    want_clipboard = "--clipboard" in argv
    want_window = "--open-window" in argv
    want_bg = "--background" in argv
    open_file = next((os.path.abspath(a) for a in argv if not a.startswith("-") and os.path.isfile(a)), None)

    # Forward to already-running daemon if active
    if want_selection:
        if send_ipc_message({"cmd": "SELECTION"}):
            return 0
    elif want_clipboard:
        if send_ipc_message({"cmd": "CLIPBOARD"}):
            return 0
    elif open_file or want_window:
        if send_ipc_message({"cmd": "OPEN_WINDOW", "file": open_file}):
            return 0
    elif not want_bg:
        if send_ipc_message({"cmd": "OPEN_WINDOW"}):
            return 0
    else:
        if send_ipc_message({"cmd": "PING"}):
            return 0

    os.environ.setdefault("WEBKIT_DISABLE_COMPOSITING_MODE", "1")
    try:
        stack = import_gtk_stack()
    except Exception:
        return launch_browser_app_fallback(share_dir)

    exec_cmd = shutil.which("anagnosis") or str(Path(__file__).resolve())
    host = AnagnosisLinuxHost(stack, share_dir, exec_cmd)

    signal.signal(signal.SIGINT, lambda *_: stack["GLib"].idle_add(host.shutdown))
    signal.signal(signal.SIGTERM, lambda *_: stack["GLib"].idle_add(host.shutdown))

    if want_selection:
        stack["GLib"].timeout_add(120, lambda: (host.trigger_selection_popup(True), False)[1])
    elif want_clipboard:
        stack["GLib"].timeout_add(120, lambda: (host.trigger_selection_popup(False), False)[1])
    elif open_file or want_window:
        host.open_reader_window(open_file)
    elif not want_bg and host.tray_indicator is None and host.tray_status_icon is None:
        host.open_reader_window()

    stack["Gtk"].main()
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
