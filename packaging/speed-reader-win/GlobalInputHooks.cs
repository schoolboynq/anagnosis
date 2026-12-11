using System;
using System.Diagnostics;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

internal enum OverlayInteractionMode
{
    Closed = 0,
    Engaged = 1,
    Locked = 2,
    Paused = 3,
}

internal sealed class GlobalInputHooks : IDisposable
{
    private const int WH_MOUSE_LL = 14;
    private const int WH_KEYBOARD_LL = 13;

    private const int WM_CANCELMODE = 0x001F;
    private const int WM_MOUSEMOVE = 0x0200;
    private const int WM_LBUTTONDOWN = 0x0201;
    private const int WM_LBUTTONUP = 0x0202;
    private const int WM_RBUTTONDOWN = 0x0204;
    private const int WM_RBUTTONUP = 0x0205;
    private const int WM_MBUTTONDOWN = 0x0207;
    private const int WM_MOUSEWHEEL = 0x020A;
    private const int WM_MOUSEHWHEEL = 0x020E;

    private const uint GA_ROOT = 2;

    private const int WM_KEYDOWN = 0x0100;
    private const int WM_SYSKEYDOWN = 0x0104;

    private const int VK_ESCAPE = 0x1B;
    private const int VK_SPACE = 0x20;
    private const int VK_LEFT = 0x25;
    private const int VK_UP = 0x26;
    private const int VK_RIGHT = 0x27;
    private const int VK_DOWN = 0x28;
    private const int VK_SHIFT = 0x10;
    private const int VK_CONTROL = 0x11;
    private const int VK_MENU = 0x12;

    private const int StillnessJitterPx = 4;

    private delegate IntPtr HookProc(int nCode, IntPtr wParam, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT { public int X; public int Y; }

    [StructLayout(LayoutKind.Sequential)]
    private struct MSLLHOOKSTRUCT
    {
        public POINT pt;
        public uint mouseData;
        public uint flags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct KBDLLHOOKSTRUCT
    {
        public uint vkCode;
        public uint scanCode;
        public uint flags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr SetWindowsHookEx(int idHook, HookProc lpfn, IntPtr hMod, uint dwThreadId);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool UnhookWindowsHookEx(IntPtr hhk);

    [DllImport("user32.dll")]
    private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr GetModuleHandle(string lpModuleName);

    [DllImport("user32.dll")]
    private static extern short GetAsyncKeyState(int vKey);

    [DllImport("user32.dll")]
    private static extern IntPtr WindowFromPoint(POINT pt);

    [DllImport("user32.dll")]
    private static extern IntPtr GetAncestor(IntPtr hwnd, uint gaFlags);

    [DllImport("user32.dll")]
    private static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

    private readonly Control _invoker;
    private readonly HookProc _mouseProc;
    private readonly HookProc _keyProc;
    private IntPtr _mouseHook = IntPtr.Zero;
    private IntPtr _keyHook = IntPtr.Zero;

    private bool _enabled = true;
    private OverlayInteractionMode _mode = OverlayInteractionMode.Closed;
    private Func<Point, bool> _isPointInPopup;
    private Func<Point, bool> _isPointInReaderWindow;

    private bool _armingDown;
    private int _armDownX;
    private int _armDownY;

    // Virtual drag tracking while Engaged: swallow WM_MOUSEMOVE so underlying apps never highlight text
    private int _engagedAnchorX;
    private int _engagedAnchorY;
    private int _engagedVirtualX;
    private int _engagedVirtualY;
    private IntPtr _engagedSourceHwnd = IntPtr.Zero;
    private bool _swallowNextLButtonUp;
    private bool _swallowNextRButtonUp;

    public event Action<int, int> StillPressStarted;
    public event Action StillPressCancelled;
    public event Action<int, int> EngagedPointerMove;
    public event Action<int, int, bool> EngagedPointerUp;
    public event Action EngagedRightClickLock;
    public event Action<int, int, bool> GlobalWheelDelta;
    public event Action LockedOutsideClick;
    public event Action PausedOutsideClick;
    public event Action<string, bool> GlobalKeyAction;

    public GlobalInputHooks(Control invoker, Func<Point, bool> isPointInPopup, Func<Point, bool> isPointInReaderWindow)
    {
        _invoker = invoker;
        _isPointInPopup = isPointInPopup;
        _isPointInReaderWindow = isPointInReaderWindow;
        _mouseProc = MouseHookCallback;
        _keyProc = KeyHookCallback;
    }

    public bool Enabled
    {
        get { return _enabled; }
        set
        {
            _enabled = value;
            if (!value && _armingDown)
            {
                _armingDown = false;
                PostAction(() => { if (StillPressCancelled != null) StillPressCancelled(); });
            }
        }
    }

    public OverlayInteractionMode Mode
    {
        get { return _mode; }
        set
        {
            OverlayInteractionMode prev = _mode;
            _mode = value;
            if (value == OverlayInteractionMode.Engaged && prev != OverlayInteractionMode.Engaged)
            {
                _engagedAnchorX = _armDownX;
                _engagedAnchorY = _armDownY;
                _engagedVirtualX = _armDownX;
                _engagedVirtualY = _armDownY;
                CancelUnderlyingCaptureAt(_armDownX, _armDownY);
            }
            if (value != OverlayInteractionMode.Closed)
            {
                _armingDown = false;
                EnsureKeyHookInstalled(true);
            }
            else
            {
                _swallowNextLButtonUp = false;
                _swallowNextRButtonUp = false;
                EnsureKeyHookInstalled(false);
            }
        }
    }

    private void CancelUnderlyingCaptureAt(int x, int y)
    {
        try
        {
            IntPtr hwnd = WindowFromPoint(new POINT { X = x, Y = y });
            _engagedSourceHwnd = hwnd;
            if (hwnd != IntPtr.Zero)
            {
                PostMessage(hwnd, WM_CANCELMODE, IntPtr.Zero, IntPtr.Zero);
                IntPtr root = GetAncestor(hwnd, GA_ROOT);
                if (root != IntPtr.Zero && root != hwnd)
                {
                    PostMessage(root, WM_CANCELMODE, IntPtr.Zero, IntPtr.Zero);
                }
            }
        }
        catch { }
    }

    private void CancelSourceCapture()
    {
        try
        {
            IntPtr hwnd = _engagedSourceHwnd;
            if (hwnd != IntPtr.Zero)
            {
                PostMessage(hwnd, WM_CANCELMODE, IntPtr.Zero, IntPtr.Zero);
                IntPtr root = GetAncestor(hwnd, GA_ROOT);
                if (root != IntPtr.Zero && root != hwnd)
                {
                    PostMessage(root, WM_CANCELMODE, IntPtr.Zero, IntPtr.Zero);
                }
            }
        }
        catch { }
    }

    public void InstallMouseHook()
    {
        if (_mouseHook != IntPtr.Zero) return;
        IntPtr mod = GetModuleHandle(null);
        _mouseHook = SetWindowsHookEx(WH_MOUSE_LL, _mouseProc, mod, 0);
    }

    private void EnsureKeyHookInstalled(bool install)
    {
        if (install)
        {
            if (_keyHook == IntPtr.Zero)
            {
                IntPtr mod = GetModuleHandle(null);
                _keyHook = SetWindowsHookEx(WH_KEYBOARD_LL, _keyProc, mod, 0);
            }
        }
        else if (_keyHook != IntPtr.Zero)
        {
            UnhookWindowsHookEx(_keyHook);
            _keyHook = IntPtr.Zero;
        }
    }

    private void PostAction(Action action)
    {
        try
        {
            if (_invoker != null && !_invoker.IsDisposed && _invoker.IsHandleCreated)
            {
                _invoker.BeginInvoke(action);
            }
        }
        catch { }
    }

    private static bool IsKeyDown(int vk)
    {
        return (GetAsyncKeyState(vk) & 0x8000) != 0;
    }

    private IntPtr MouseHookCallback(int nCode, IntPtr wParam, IntPtr lParam)
    {
        if (nCode < 0) return CallNextHookEx(_mouseHook, nCode, wParam, lParam);

        int msg = wParam.ToInt32();
        MSLLHOOKSTRUCT data = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT));
        int x = data.pt.X;
        int y = data.pt.Y;
        Point pt = new Point(x, y);

        // Swallow matching button-up events right after a right-click Lock-In so no context menu or stray click leaks
        if (msg == WM_RBUTTONUP && _swallowNextRButtonUp)
        {
            _swallowNextRButtonUp = false;
            return (IntPtr)1;
        }
        if (msg == WM_LBUTTONUP && _swallowNextLButtonUp)
        {
            _swallowNextLButtonUp = false;
            CancelSourceCapture();
            return (IntPtr)1;
        }

        // 1. ENGAGED (holding left mouse button after 2s arm)
        if (_mode == OverlayInteractionMode.Engaged)
        {
            if (msg == WM_MOUSEMOVE)
            {
                // Accumulate relative deltas while pinning the OS cursor so underlying apps NEVER highlight text
                int dx = x - _engagedAnchorX;
                int dy = y - _engagedAnchorY;
                _engagedVirtualX += dx;
                _engagedVirtualY += dy;
                int vx = _engagedVirtualX;
                int vy = _engagedVirtualY;
                PostAction(() => { if (EngagedPointerMove != null) EngagedPointerMove(vx, vy); });
                return (IntPtr)1;
            }
            if (msg == WM_LBUTTONUP)
            {
                int vx = _engagedVirtualX;
                int vy = _engagedVirtualY;
                CancelSourceCapture();
                PostAction(() => { if (EngagedPointerUp != null) EngagedPointerUp(vx, vy, false); });
                return (IntPtr)1;
            }
            if (msg == WM_RBUTTONDOWN)
            {
                // Right-click while holding locks hands-free immediately and suppresses context menu & LMB release
                _mode = OverlayInteractionMode.Locked;
                _swallowNextRButtonUp = true;
                _swallowNextLButtonUp = true;
                CancelSourceCapture();
                PostAction(() => { if (EngagedRightClickLock != null) EngagedRightClickLock(); });
                return (IntPtr)1;
            }
            if (msg == WM_MOUSEWHEEL || msg == WM_MOUSEHWHEEL)
            {
                int wheelDelta = (short)((data.mouseData >> 16) & 0xFFFF);
                bool shift = IsKeyDown(VK_SHIFT);
                int dy = msg == WM_MOUSEWHEEL ? -wheelDelta : 0;
                int dx = msg == WM_MOUSEHWHEEL ? wheelDelta : 0;
                PostAction(() => { if (GlobalWheelDelta != null) GlobalWheelDelta(dy, dx, shift); });
                return (IntPtr)1;
            }
            return CallNextHookEx(_mouseHook, nCode, wParam, lParam);
        }

        // 2. LOCKED (hands-free reading)
        if (_mode == OverlayInteractionMode.Locked)
        {
            if (msg == WM_MOUSEWHEEL || msg == WM_MOUSEHWHEEL)
            {
                int wheelDelta = (short)((data.mouseData >> 16) & 0xFFFF);
                bool shift = IsKeyDown(VK_SHIFT);
                int dy = msg == WM_MOUSEWHEEL ? -wheelDelta : 0;
                int dx = msg == WM_MOUSEHWHEEL ? wheelDelta : 0;
                PostAction(() => { if (GlobalWheelDelta != null) GlobalWheelDelta(dy, dx, shift); });
                return (IntPtr)1;
            }
            if (msg == WM_LBUTTONDOWN || msg == WM_MBUTTONDOWN || msg == WM_RBUTTONDOWN)
            {
                bool inPopup = _isPointInPopup != null && _isPointInPopup(pt);
                if (!inPopup)
                {
                    if (msg == WM_RBUTTONDOWN) _swallowNextRButtonUp = true;
                    PostAction(() => { if (LockedOutsideClick != null) LockedOutsideClick(); });
                    return (IntPtr)1;
                }
            }
            return CallNextHookEx(_mouseHook, nCode, wParam, lParam);
        }

        // 3. PAUSED (popup visible and paused)
        if (_mode == OverlayInteractionMode.Paused)
        {
            if (msg == WM_LBUTTONDOWN)
            {
                bool inPopup = _isPointInPopup != null && _isPointInPopup(pt);
                if (!inPopup)
                {
                    PostAction(() => { if (PausedOutsideClick != null) PausedOutsideClick(); });
                }
            }
            return CallNextHookEx(_mouseHook, nCode, wParam, lParam);
        }

        // 4. CLOSED (passive 2-second stillness press-point detection)
        if (!_enabled) return CallNextHookEx(_mouseHook, nCode, wParam, lParam);

        if (msg == WM_LBUTTONDOWN)
        {
            bool inOwnReader = _isPointInReaderWindow != null && _isPointInReaderWindow(pt);
            bool inPopup = _isPointInPopup != null && _isPointInPopup(pt);
            if (!inOwnReader && !inPopup && !IsKeyDown(VK_CONTROL) && !IsKeyDown(VK_MENU) && !IsKeyDown(VK_SHIFT))
            {
                _armingDown = true;
                _armDownX = x;
                _armDownY = y;
                PostAction(() => { if (StillPressStarted != null) StillPressStarted(x, y); });
            }
        }
        else if (_armingDown)
        {
            if (msg == WM_MOUSEMOVE)
            {
                int dx = x - _armDownX;
                int dy = y - _armDownY;
                if (dx * dx + dy * dy > StillnessJitterPx * StillnessJitterPx)
                {
                    _armingDown = false;
                    PostAction(() => { if (StillPressCancelled != null) StillPressCancelled(); });
                }
            }
            else if (msg == WM_LBUTTONUP || msg == WM_RBUTTONDOWN || msg == WM_MBUTTONDOWN || msg == WM_MOUSEWHEEL)
            {
                _armingDown = false;
                PostAction(() => { if (StillPressCancelled != null) StillPressCancelled(); });
            }
        }

        return CallNextHookEx(_mouseHook, nCode, wParam, lParam);
    }

    private IntPtr KeyHookCallback(int nCode, IntPtr wParam, IntPtr lParam)
    {
        if (nCode < 0 || _mode == OverlayInteractionMode.Closed)
        {
            return CallNextHookEx(_keyHook, nCode, wParam, lParam);
        }

        int msg = wParam.ToInt32();
        if (msg != WM_KEYDOWN && msg != WM_SYSKEYDOWN)
        {
            return CallNextHookEx(_keyHook, nCode, wParam, lParam);
        }

        KBDLLHOOKSTRUCT kb = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(KBDLLHOOKSTRUCT));
        int vk = (int)kb.vkCode;
        bool shift = IsKeyDown(VK_SHIFT);
        bool ctrl = IsKeyDown(VK_CONTROL);
        bool alt = IsKeyDown(VK_MENU);

        if (vk == VK_ESCAPE)
        {
            PostAction(() => { if (GlobalKeyAction != null) GlobalKeyAction("Escape", false); });
            return (IntPtr)1;
        }

        if (_mode == OverlayInteractionMode.Locked && !ctrl && !alt)
        {
            if (vk == VK_SPACE)
            {
                PostAction(() => { if (GlobalKeyAction != null) GlobalKeyAction(" ", false); });
                return (IntPtr)1;
            }
            if (vk == VK_LEFT)
            {
                PostAction(() => { if (GlobalKeyAction != null) GlobalKeyAction("ArrowLeft", shift); });
                return (IntPtr)1;
            }
            if (vk == VK_RIGHT)
            {
                PostAction(() => { if (GlobalKeyAction != null) GlobalKeyAction("ArrowRight", shift); });
                return (IntPtr)1;
            }
            if (vk == VK_UP)
            {
                PostAction(() => { if (GlobalKeyAction != null) GlobalKeyAction("ArrowUp", shift); });
                return (IntPtr)1;
            }
            if (vk == VK_DOWN)
            {
                PostAction(() => { if (GlobalKeyAction != null) GlobalKeyAction("ArrowDown", shift); });
                return (IntPtr)1;
            }
        }

        return CallNextHookEx(_keyHook, nCode, wParam, lParam);
    }

    public void Dispose()
    {
        EnsureKeyHookInstalled(false);
        if (_mouseHook != IntPtr.Zero)
        {
            UnhookWindowsHookEx(_mouseHook);
            _mouseHook = IntPtr.Zero;
        }
    }
}
