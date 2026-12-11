using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using System;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;

internal sealed class PopupForm : Form
{
    private const int WS_EX_TOOLWINDOW = 0x00000080;
    private const int WS_EX_TOPMOST = 0x00000008;
    private const int SW_SHOWNOACTIVATE = 4;
    private const int DWMWA_WINDOW_CORNER_PREFERENCE = 33;
    private const int DWMWCP_ROUND = 2;

    private const int DefaultWidth = 520;
    private const int DefaultHeight = 150;

    private readonly string _appDir;
    private readonly string _userDataDir;
    private readonly WebView2 _webView;
    private bool _ready;
    private bool _engagedFromGlobalHold;
    private string _pendingOpenJson;
    private bool _pendingActivate;

    public event Action<OverlayInteractionMode> InteractionModeChanged;
    public event Action PopupClosed;
    public event Action<Color> AccentColorChanged;

    [DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    private static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

    private static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
    private const uint SWP_NOACTIVATE = 0x0010;
    private const uint SWP_SHOWWINDOW = 0x0040;

    public PopupForm(string appDir, string userDataDir)
    {
        _appDir = appDir;
        _userDataDir = userDataDir;

        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        ShowInTaskbar = false;
        TopMost = true;
        Size = new Size(DefaultWidth, DefaultHeight);
        BackColor = Color.FromArgb(20, 38, 47);

        _webView = new WebView2
        {
            Dock = DockStyle.Fill,
            DefaultBackgroundColor = Color.FromArgb(20, 38, 47),
        };
        Controls.Add(_webView);
    }

    protected override bool ShowWithoutActivation
    {
        get { return true; }
    }

    protected override CreateParams CreateParams
    {
        get
        {
            CreateParams cp = base.CreateParams;
            cp.ExStyle |= WS_EX_TOOLWINDOW | WS_EX_TOPMOST;
            return cp;
        }
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        try
        {
            int pref = DWMWCP_ROUND;
            DwmSetWindowAttribute(Handle, DWMWA_WINDOW_CORNER_PREFERENCE, ref pref, sizeof(int));
        }
        catch { }
    }

    public bool IsReady
    {
        get { return _ready; }
    }

    public async Task WarmUpAsync()
    {
        try
        {
            // Force handle creation offscreen so WebView2 initializes cleanly while hidden
            if (!IsHandleCreated) CreateHandle();

            Directory.CreateDirectory(_userDataDir);
            CoreWebView2Environment env = await CoreWebView2Environment.CreateAsync(null, _userDataDir, null);
            await _webView.EnsureCoreWebView2Async(env);

            CoreWebView2 core = _webView.CoreWebView2;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsZoomControlEnabled = false;
            core.Settings.AreBrowserAcceleratorKeysEnabled = false;

            core.SetVirtualHostNameToFolderMapping(
                "anagnosis.local",
                _appDir,
                CoreWebView2HostResourceAccessKind.Allow);

            core.WebMessageReceived += OnWebMessageReceived;
            core.Navigate("https://anagnosis.local/popup.html");
        }
        catch { }
    }

    public void OpenReader(
        string text,
        int charOffset,
        string speaker,
        int anchorScreenX,
        int anchorScreenY,
        bool autoHold,
        bool latched)
    {
        if (string.IsNullOrWhiteSpace(text)) return;

        Screen scr = Screen.FromPoint(new Point(anchorScreenX, anchorScreenY));
        Rectangle wa = scr.WorkingArea;

        int w = Math.Min(DefaultWidth, Math.Max(360, wa.Width - 24));
        int h = DefaultHeight;
        int left = Math.Max(wa.Left + 12, Math.Min(wa.Right - w - 12, anchorScreenX - w / 3));
        int top = anchorScreenY - h - 22;
        if (top < wa.Top + 12)
        {
            top = Math.Min(wa.Bottom - h - 12, anchorScreenY + 24);
        }
        top = Math.Max(wa.Top + 12, Math.Min(wa.Bottom - h - 12, top));

        SetBounds(left, top, w, h);
        _engagedFromGlobalHold = autoHold;

        string json = "{"
            + "\"type\":\"open\","
            + "\"text\":\"" + EscapeJson(text) + "\","
            + "\"charOffset\":" + Math.Max(0, charOffset) + ","
            + "\"speaker\":\"" + EscapeJson(speaker ?? "Anagnosis") + "\","
            + "\"autoHold\":" + (autoHold ? "true" : "false") + ","
            + "\"latched\":" + (latched ? "true" : "false") + ","
            + "\"holdScreenX\":" + anchorScreenX + ","
            + "\"holdScreenY\":" + anchorScreenY + ","
            + "\"monitorTop\":" + wa.Top + ","
            + "\"monitorBottom\":" + wa.Bottom
            + "}";

        if (!_ready)
        {
            _pendingOpenJson = json;
            _pendingActivate = true;
            return;
        }

        // Activating the popup cancels mouse capture in the underlying window so moving never highlights text
        ShowPositioned(true);
        PostJson(json);
    }

    private void ShowPositioned(bool activate)
    {
        if (activate)
        {
            Show();
            Activate();
            _webView.Focus();
        }
        else
        {
            SetWindowPos(Handle, HWND_TOPMOST, Left, Top, Width, Height, SWP_NOACTIVATE | SWP_SHOWWINDOW);
            ShowWindow(Handle, SW_SHOWNOACTIVATE);
            Visible = true;
        }
    }

    public void SendGlobalPointerMove(int screenX, int screenY)
    {
        if (!_ready || !Visible) return;
        PostJson("{\"type\":\"globalPointerMove\",\"screenX\":" + screenX + ",\"screenY\":" + screenY + "}");
    }

    public void SendGlobalRightClickLock()
    {
        if (!_ready || !Visible) return;
        PostJson("{\"type\":\"globalRightClickLock\"}");
    }

    public void SendGlobalPointerUp(int screenX, int screenY, bool canceled)
    {
        _engagedFromGlobalHold = false;
        if (!_ready || !Visible) return;
        PostJson("{\"type\":\"globalPointerUp\",\"screenX\":" + screenX + ",\"screenY\":" + screenY + ",\"canceled\":" + (canceled ? "true" : "false") + "}");
    }

    public void SendGlobalWheel(int deltaY, int deltaX, bool shiftKey)
    {
        if (!_ready || !Visible) return;
        PostJson("{\"type\":\"globalWheel\",\"deltaY\":" + deltaY + ",\"deltaX\":" + deltaX + ",\"shiftKey\":" + (shiftKey ? "true" : "false") + "}");
    }

    public void SendGlobalKey(string key, bool shiftKey)
    {
        if (!_ready || !Visible) return;
        PostJson("{\"type\":\"globalKey\",\"key\":\"" + EscapeJson(key) + "\",\"shiftKey\":" + (shiftKey ? "true" : "false") + "}");
    }

    public void SendPause()
    {
        if (!_ready || !Visible) return;
        PostJson("{\"type\":\"pause\"}");
    }

    public void DismissPopup()
    {
        if (_ready)
        {
            PostJson("{\"type\":\"dismiss\"}");
        }
        HidePopupInternal();
    }

    private void HidePopupInternal()
    {
        _engagedFromGlobalHold = false;
        if (Visible) Hide();
        if (InteractionModeChanged != null) InteractionModeChanged(OverlayInteractionMode.Closed);
        if (PopupClosed != null) PopupClosed();
    }

    private void PostJson(string json)
    {
        try
        {
            if (_webView.CoreWebView2 != null)
            {
                _webView.CoreWebView2.PostWebMessageAsJson(json);
            }
        }
        catch { }
    }

    private void OnWebMessageReceived(object sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        try
        {
            string raw = e.WebMessageAsJson ?? "";
            string type = ExtractJsonString(raw, "type");

            if (type == "ready")
            {
                _ready = true;
                if (!string.IsNullOrEmpty(_pendingOpenJson))
                {
                    string queued = _pendingOpenJson;
                    bool act = _pendingActivate;
                    _pendingOpenJson = null;
                    ShowPositioned(act);
                    PostJson(queued);
                }
                return;
            }

            if (type == "theme")
            {
                Color bg = ParseHexColor(ExtractJsonString(raw, "cardBg"), Color.FromArgb(20, 38, 47));
                Color accent = ParseHexColor(ExtractJsonString(raw, "readAccent"), Color.FromArgb(164, 223, 192));
                BackColor = bg;
                try { _webView.DefaultBackgroundColor = bg; } catch { }
                if (AccentColorChanged != null) AccentColorChanged(accent);
                return;
            }

            if (type == "resize")
            {
                int nextH = ExtractJsonInt(raw, "height", DefaultHeight);
                Screen scr = Screen.FromControl(this);
                int maxH = Math.Max(DefaultHeight, scr.WorkingArea.Bottom - Top - 12);
                int clampedH = Math.Max(148, Math.Min(maxH, nextH));
                if (Height != clampedH)
                {
                    Height = clampedH;
                }
                return;
            }

            if (type == "closed")
            {
                HidePopupInternal();
                return;
            }

            if (type == "state")
            {
                bool open = ExtractJsonBool(raw, "open");
                if (!open)
                {
                    HidePopupInternal();
                    return;
                }

                string state = ExtractJsonString(raw, "state");
                bool latched = ExtractJsonBool(raw, "latched");
                OverlayInteractionMode nextMode;
                if (state == "reading" && latched)
                {
                    _engagedFromGlobalHold = false;
                    nextMode = OverlayInteractionMode.Locked;
                }
                else if (_engagedFromGlobalHold && (state == "reading" || state == "scrubbing"))
                {
                    nextMode = OverlayInteractionMode.Engaged;
                }
                else
                {
                    _engagedFromGlobalHold = false;
                    nextMode = OverlayInteractionMode.Paused;
                }

                if (nextMode == OverlayInteractionMode.Paused && Visible)
                {
                    // Activate once paused so keyboard shortcuts, sliders, and controls work immediately
                    try { Activate(); _webView.Focus(); } catch { }
                }

                if (InteractionModeChanged != null) InteractionModeChanged(nextMode);
            }
        }
        catch { }
    }

    private static Color ParseHexColor(string hex, Color fallback)
    {
        if (string.IsNullOrWhiteSpace(hex)) return fallback;
        string s = hex.Trim().TrimStart('#');
        if (s.Length != 6) return fallback;
        try
        {
            int r = Convert.ToInt32(s.Substring(0, 2), 16);
            int g = Convert.ToInt32(s.Substring(2, 2), 16);
            int b = Convert.ToInt32(s.Substring(4, 2), 16);
            return Color.FromArgb(r, g, b);
        }
        catch
        {
            return fallback;
        }
    }

    private static string EscapeJson(string value)
    {
        if (value == null) return "";
        StringBuilder sb = new StringBuilder(value.Length + 16);
        foreach (char c in value)
        {
            switch (c)
            {
                case '\\': sb.Append("\\\\"); break;
                case '"': sb.Append("\\\""); break;
                case '\r': break;
                case '\n': sb.Append("\\n"); break;
                case '\t': sb.Append("\\t"); break;
                default:
                    if (c < 32) sb.AppendFormat("\\u{0:x4}", (int)c);
                    else sb.Append(c);
                    break;
            }
        }
        return sb.ToString();
    }

    private static string ExtractJsonString(string json, string key)
    {
        Match m = Regex.Match(json, "\"" + Regex.Escape(key) + "\"\\s*:\\s*\"((?:\\\\.|[^\"])*)\"");
        return m.Success ? Regex.Unescape(m.Groups[1].Value) : "";
    }

    private static int ExtractJsonInt(string json, string key, int fallback)
    {
        Match m = Regex.Match(json, "\"" + Regex.Escape(key) + "\"\\s*:\\s*(-?\\d+)");
        int v;
        return m.Success && int.TryParse(m.Groups[1].Value, out v) ? v : fallback;
    }

    private static bool ExtractJsonBool(string json, string key)
    {
        Match m = Regex.Match(json, "\"" + Regex.Escape(key) + "\"\\s*:\\s*(true|false)");
        return m.Success && m.Groups[1].Value == "true";
    }
}
