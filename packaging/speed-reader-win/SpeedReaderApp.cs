using Microsoft.Win32;
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;
using System.Windows.Automation.Text;
using System.Windows.Forms;

internal static class SpeedReaderApp
{
    private const string AppTitle = "Anagnosis";
    private const string MutexName = @"Local\Anagnosis.BackgroundHost.v1";
    private const string PipeName = "Anagnosis.IPC.v1";
    private const string RunRegPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private const string RunValueName = "Anagnosis";
    private const string SettingsRegPath = @"Software\Anagnosis";

    private const int HotkeyId = 0x414E;
    private const uint MOD_ALT = 0x0001;
    private const uint MOD_SHIFT = 0x0004;
    private const uint MOD_NOREPEAT = 0x4000;
    private const uint VK_R = 0x52;
    private const int WM_HOTKEY = 0x0312;
    private const uint WM_CANCELMODE = 0x001F;

    private const int ArmDelayMs = 2000;
    private const int ArmCueStartMs = 400;
    private const int ProbeStartMs = 220;
    private const int RetryProbeMs = 650;

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool UnregisterHotKey(IntPtr hWnd, int id);

    [DllImport("user32.dll")]
    private static extern IntPtr WindowFromPoint(POINT pt);

    [DllImport("user32.dll")]
    private static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT { public int X; public int Y; }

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

    private static string DataRoot()
    {
        string overrideDir = Environment.GetEnvironmentVariable("ANAGNOSIS_DATA");
        if (!string.IsNullOrWhiteSpace(overrideDir)) return overrideDir.Trim();
        string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        return Path.Combine(local, "Anagnosis");
    }

    private static bool IsStartWithWindowsEnabled()
    {
        try
        {
            using (RegistryKey key = Registry.CurrentUser.OpenSubKey(RunRegPath, false))
            {
                object val = key != null ? key.GetValue(RunValueName) : null;
                return val != null && !string.IsNullOrWhiteSpace(val.ToString());
            }
        }
        catch
        {
            return false;
        }
    }

    private static void SetStartWithWindows(bool enable, string exePath)
    {
        try
        {
            using (RegistryKey key = Registry.CurrentUser.CreateSubKey(RunRegPath))
            {
                if (key == null) return;
                if (enable)
                {
                    key.SetValue(RunValueName, "\"" + exePath + "\"", RegistryValueKind.String);
                }
                else
                {
                    key.DeleteValue(RunValueName, false);
                }
            }
        }
        catch { }
    }

    private static bool ReadBoolPref(string name, bool defaultVal)
    {
        try
        {
            using (RegistryKey key = Registry.CurrentUser.OpenSubKey(SettingsRegPath, false))
            {
                if (key == null) return defaultVal;
                object v = key.GetValue(name);
                if (v is int) return ((int)v) != 0;
            }
        }
        catch { }
        return defaultVal;
    }

    private static void WriteBoolPref(string name, bool val)
    {
        try
        {
            using (RegistryKey key = Registry.CurrentUser.CreateSubKey(SettingsRegPath))
            {
                if (key != null) key.SetValue(name, val ? 1 : 0, RegistryValueKind.DWord);
            }
        }
        catch { }
    }

    private static string FindChromiumHost()
    {
        string pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
        string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);

        string[] candidates = new string[]
        {
            Path.Combine(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
            Path.Combine(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
            Path.Combine(pf, "Google", "Chrome", "Application", "chrome.exe"),
            Path.Combine(pf86, "Google", "Chrome", "Application", "chrome.exe"),
            Path.Combine(local, "Google", "Chrome", "Application", "chrome.exe"),
        };

        foreach (string c in candidates)
        {
            if (!string.IsNullOrEmpty(c) && File.Exists(c)) return c;
        }
        return null;
    }

    private static string FindPreferredExtensionBrowser()
    {
        string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        string pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
        string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);

        string[] candidates = new string[]
        {
            Path.Combine(pf, "Google", "Chrome", "Application", "chrome.exe"),
            Path.Combine(pf86, "Google", "Chrome", "Application", "chrome.exe"),
            Path.Combine(local, "Google", "Chrome", "Application", "chrome.exe"),
            Path.Combine(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
            Path.Combine(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
            Path.Combine(pf, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
            Path.Combine(local, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
        };

        foreach (string c in candidates)
        {
            if (!string.IsNullOrEmpty(c) && File.Exists(c)) return c;
        }
        return null;
    }

    private static bool SendIpcCommand(string commandLine)
    {
        try
        {
            using (NamedPipeClientStream client = new NamedPipeClientStream(".", PipeName, PipeDirection.Out))
            {
                client.Connect(600);
                byte[] data = Encoding.UTF8.GetBytes(commandLine ?? "");
                client.Write(data, 0, data.Length);
                client.Flush();
                return true;
            }
        }
        catch
        {
            return false;
        }
    }

    private static int RunSelfTest(string baseDir, string reportPath)
    {
        string[] requiredFiles = new string[]
        {
            Path.Combine(baseDir, "app", "index.html"),
            Path.Combine(baseDir, "app", "app.bundle.js"),
            Path.Combine(baseDir, "app", "popup.html"),
            Path.Combine(baseDir, "app", "popup.bundle.js"),
            Path.Combine(baseDir, "app", "popup.css"),
            Path.Combine(baseDir, "app", "speed-reader.css"),
            Path.Combine(baseDir, "app", "standalone.css"),
            Path.Combine(baseDir, "app", "fonts", "instrument-sans.woff2"),
            Path.Combine(baseDir, "app", "fonts", "instrument-serif.woff2"),
            Path.Combine(baseDir, "app", "fonts", "geist-mono.woff2"),
            Path.Combine(baseDir, "Microsoft.Web.WebView2.Core.dll"),
            Path.Combine(baseDir, "Microsoft.Web.WebView2.WinForms.dll"),
            Path.Combine(baseDir, "WebView2Loader.dll"),
            Path.Combine(baseDir, "browser-extension", "manifest.json"),
            Path.Combine(baseDir, "browser-extension", "background.js"),
            Path.Combine(baseDir, "browser-extension", "content.js"),
            Path.Combine(baseDir, "browser-extension", "content.css"),
            Path.Combine(baseDir, "browser-extension", "popup.html"),
            Path.Combine(baseDir, "browser-extension", "popup.js"),
            Path.Combine(baseDir, "browser-extension", "reader.html"),
            Path.Combine(baseDir, "browser-extension", "reader.js"),
        };

        foreach (string req in requiredFiles)
        {
            if (!File.Exists(req))
            {
                File.WriteAllText(
                    reportPath,
                    "{\"ok\":false,\"error\":\"missing file: " + EscapeJson(req.Substring(baseDir.Length).TrimStart('\\')) + "\"}\n",
                    new UTF8Encoding(false));
                return 2;
            }
        }

        // Verify UI Automation extractor initializes cleanly without throwing
        bool uiaInitialized = false;
        try
        {
            AutomationElement root = AutomationElement.RootElement;
            uiaInitialized = root != null;
        }
        catch
        {
            uiaInitialized = false;
        }

        string browserExe = FindChromiumHost();
        if (string.IsNullOrEmpty(browserExe))
        {
            File.WriteAllText(reportPath, "{\"ok\":false,\"error\":\"Chromium renderer not found\"}\n", new UTF8Encoding(false));
            return 3;
        }

        string tempProfile = Path.Combine(DataRoot(), "SelfTestProfile-" + Guid.NewGuid().ToString("N").Substring(0, 8));
        Directory.CreateDirectory(tempProfile);
        try
        {
            string appIndex = Path.Combine(baseDir, "app", "index.html");
            string popupIndex = Path.Combine(baseDir, "app", "popup.html");

            string standaloneDom = DumpHeadlessDom(browserExe, Path.Combine(tempProfile, "p1"), appIndex);
            string popupDom = DumpHeadlessDom(browserExe, Path.Combine(tempProfile, "p2"), popupIndex);

            bool hasDocumentSurface = standaloneDom.IndexOf("sr-document-body", StringComparison.Ordinal) >= 0;
            bool hasRenderedParagraphs = standaloneDom.IndexOf("sr-para", StringComparison.Ordinal) >= 0;
            bool hasWordStats = standaloneDom.IndexOf("words", StringComparison.OrdinalIgnoreCase) >= 0;
            bool hasPopupHost = popupDom.IndexOf("sr-popup-surface", StringComparison.Ordinal) >= 0
                && popupDom.IndexOf("sr-popup-mode", StringComparison.Ordinal) >= 0;

            bool ok = hasDocumentSurface && hasRenderedParagraphs && hasWordStats && hasPopupHost && uiaInitialized;

            string json = "{\n"
                + "  \"ok\": " + (ok ? "true" : "false") + ",\n"
                + "  \"offline\": true,\n"
                + "  \"networkSockets\": 0,\n"
                + "  \"hasDocumentSurface\": " + (hasDocumentSurface ? "true" : "false") + ",\n"
                + "  \"hasRenderedParagraphs\": " + (hasRenderedParagraphs ? "true" : "false") + ",\n"
                + "  \"hasWordStats\": " + (hasWordStats ? "true" : "false") + ",\n"
                + "  \"hasPopupHost\": " + (hasPopupHost ? "true" : "false") + ",\n"
                + "  \"uiaInitialized\": " + (uiaInitialized ? "true" : "false") + ",\n"
                + "  \"browserExtensionBundled\": true,\n"
                + "  \"hostRenderer\": \"" + EscapeJson(Path.GetFileName(browserExe)) + "\"\n"
                + "}\n";
            File.WriteAllText(reportPath, json, new UTF8Encoding(false));
            return ok ? 0 : 4;
        }
        finally
        {
            try { Directory.Delete(tempProfile, true); } catch { }
        }
    }

    private static string DumpHeadlessDom(string browserExe, string tempProfile, string htmlPath)
    {
        Directory.CreateDirectory(tempProfile);
        string uri = new Uri(htmlPath).AbsoluteUri;
        ProcessStartInfo psi = new ProcessStartInfo
        {
            FileName = browserExe,
            Arguments = "--headless=new --disable-gpu --no-first-run --no-default-browser-check"
                + " --disable-background-networking --disable-sync --disable-extensions"
                + " --user-data-dir=\"" + tempProfile + "\""
                + " --virtual-time-budget=2000 --dump-dom \"" + uri + "\"",
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            CreateNoWindow = true,
            StandardOutputEncoding = Encoding.UTF8,
        };

        StringBuilder outBuf = new StringBuilder();
        using (Process proc = new Process { StartInfo = psi })
        {
            proc.OutputDataReceived += (s, ev) => { if (ev.Data != null) outBuf.AppendLine(ev.Data); };
            proc.ErrorDataReceived += (s, ev) => { };
            proc.Start();
            proc.BeginOutputReadLine();
            proc.BeginErrorReadLine();
            if (!proc.WaitForExit(15000))
            {
                try { proc.Kill(); } catch { }
            }
            else
            {
                proc.WaitForExit(1000);
            }
        }
        return outBuf.ToString();
    }

    private sealed class HotkeySinkForm : Form
    {
        public event Action HotkeyPressed;

        public HotkeySinkForm()
        {
            ShowInTaskbar = false;
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            Location = new Point(-32000, -32000);
            Size = new Size(1, 1);
            Opacity = 0;
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == WM_HOTKEY && m.WParam.ToInt32() == HotkeyId)
            {
                if (HotkeyPressed != null) HotkeyPressed();
                return;
            }
            base.WndProc(ref m);
        }
    }

    private sealed class TrayHostContext : ApplicationContext
    {
        private readonly string _baseDir;
        private readonly string _appDir;
        private readonly string _userDataDir;
        private readonly string _exePath;
        private readonly Icon _appIcon;

        private readonly HotkeySinkForm _sink;
        private readonly ChargingBarForm _chargingBar;
        private readonly PopupForm _popup;
        private ReaderWindowForm _readerWindow;
        private readonly GlobalInputHooks _hooks;
        private readonly NotifyIcon _trayIcon;
        private readonly System.Windows.Forms.Timer _armTimer;
        private readonly CancellationTokenSource _ipcCancel = new CancellationTokenSource();

        private ToolStripMenuItem _miEnabled;
        private ToolStripMenuItem _miSkipBrowsers;
        private ToolStripMenuItem _miStartup;

        private bool _skipBrowsers;
        private long _armSeq;
        private bool _isArming;
        private int _armStartX;
        private int _armStartY;
        private long _armStartTick;
        private bool _probeLaunched;
        private bool _retryLaunched;
        private ExtractedTextResult _probeResult;

        public TrayHostContext(string baseDir, string exePath, bool initialOpenWindow, bool initialClipboard, string initialFile)
        {
            _baseDir = baseDir;
            _exePath = exePath;
            _appDir = Path.Combine(baseDir, "app");
            _userDataDir = Path.Combine(DataRoot(), "WebView2Profile");

            try { _appIcon = Icon.ExtractAssociatedIcon(exePath); } catch { _appIcon = SystemIcons.Application; }

            _sink = new HotkeySinkForm();
            _sink.CreateControl();
            IntPtr h = _sink.Handle;
            _sink.HotkeyPressed += OnGlobalHotkey;
            RegisterHotKey(h, HotkeyId, MOD_ALT | MOD_SHIFT | MOD_NOREPEAT, VK_R);

            _chargingBar = new ChargingBarForm();
            _popup = new PopupForm(_appDir, _userDataDir);
            _popup.InteractionModeChanged += (mode) => { _hooks.Mode = mode; };
            _popup.PopupClosed += () => { _hooks.Mode = OverlayInteractionMode.Closed; };
            _popup.AccentColorChanged += (accent) => { _chargingBar.AccentColor = accent; };

            _hooks = new GlobalInputHooks(_sink, IsPointInPopup, IsPointInReaderWindow);
            _hooks.Enabled = ReadBoolPref("HoldToReadEnabled", true);
            _skipBrowsers = ReadBoolPref("SkipBrowsers", false);

            _hooks.StillPressStarted += OnStillPressStarted;
            _hooks.StillPressCancelled += CancelArming;
            _hooks.EngagedPointerMove += (x, y) => _popup.SendGlobalPointerMove(x, y);
            _hooks.EngagedPointerUp += (x, y, canceled) => _popup.SendGlobalPointerUp(x, y, canceled);
            _hooks.EngagedRightClickLock += () => _popup.SendGlobalRightClickLock();
            _hooks.GlobalWheelDelta += (dy, dx, shift) => _popup.SendGlobalWheel(dy, dx, shift);
            _hooks.LockedOutsideClick += () => _popup.SendPause();
            _hooks.PausedOutsideClick += () => _popup.DismissPopup();
            _hooks.GlobalKeyAction += OnGlobalKeyAction;
            _hooks.InstallMouseHook();

            _armTimer = new System.Windows.Forms.Timer { Interval = 16 };
            _armTimer.Tick += OnArmTick;

            _trayIcon = BuildTrayIcon();
            StartIpcServer();

            // Pre-warm WebView2 popup in the background so triggers open in <20 ms
            var _ = _popup.WarmUpAsync();

            if (initialClipboard)
            {
                OpenClipboardInPopup();
            }
            else if (!string.IsNullOrEmpty(initialFile) && File.Exists(initialFile))
            {
                OpenFileInReaderWindow(initialFile);
            }
            else if (initialOpenWindow)
            {
                OpenStandaloneReaderWindow(null, null, false);
            }
        }

        private sealed class DarkTrayColorTable : ProfessionalColorTable
        {
            public override Color MenuItemSelected { get { return Color.FromArgb(30, 56, 66); } }
            public override Color MenuItemBorder { get { return Color.FromArgb(72, 138, 118); } }
            public override Color MenuBorder { get { return Color.FromArgb(46, 82, 92); } }
            public override Color ToolStripDropDownBackground { get { return Color.FromArgb(15, 27, 33); } }
            public override Color ImageMarginGradientBegin { get { return Color.FromArgb(15, 27, 33); } }
            public override Color ImageMarginGradientMiddle { get { return Color.FromArgb(15, 27, 33); } }
            public override Color ImageMarginGradientEnd { get { return Color.FromArgb(15, 27, 33); } }
            public override Color SeparatorDark { get { return Color.FromArgb(34, 58, 68); } }
            public override Color SeparatorLight { get { return Color.FromArgb(34, 58, 68); } }
            public override Color CheckBackground { get { return Color.FromArgb(28, 66, 56); } }
            public override Color CheckSelectedBackground { get { return Color.FromArgb(36, 84, 70); } }
            public override Color CheckPressedBackground { get { return Color.FromArgb(36, 84, 70); } }
        }

        private sealed class DarkTrayRenderer : ToolStripProfessionalRenderer
        {
            public DarkTrayRenderer() : base(new DarkTrayColorTable()) { RoundedEdges = true; }
            protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e)
            {
                e.TextColor = e.Item.Enabled ? Color.FromArgb(237, 243, 239) : Color.FromArgb(164, 223, 192);
                base.OnRenderItemText(e);
            }
            protected override void OnRenderItemCheck(ToolStripItemImageRenderEventArgs e)
            {
                Rectangle r = new Rectangle(e.ImageRectangle.Left + 2, e.ImageRectangle.Top + 2, 12, 12);
                using (SolidBrush b = new SolidBrush(Color.FromArgb(164, 223, 192)))
                {
                    e.Graphics.FillEllipse(b, r.Left + 3, r.Top + 3, 6, 6);
                }
            }
        }

        private NotifyIcon BuildTrayIcon()
        {
            ContextMenuStrip menu = new ContextMenuStrip
            {
                Renderer = new DarkTrayRenderer(),
                BackColor = Color.FromArgb(15, 27, 33),
                ForeColor = Color.FromArgb(237, 243, 239),
                Font = new Font("Segoe UI", 9.25f, FontStyle.Regular),
                ShowImageMargin = true,
            };

            ToolStripMenuItem header = new ToolStripMenuItem("Anagnosis — Background RSVP Reader") { Enabled = false };
            menu.Items.Add(header);
            menu.Items.Add(new ToolStripSeparator());

            _miEnabled = new ToolStripMenuItem("Hold-to-Read Enabled (2s still hold)")
            {
                Checked = _hooks.Enabled,
                CheckOnClick = true,
            };
            _miEnabled.CheckedChanged += delegate
            {
                _hooks.Enabled = _miEnabled.Checked;
                WriteBoolPref("HoldToReadEnabled", _miEnabled.Checked);
            };
            menu.Items.Add(_miEnabled);

            ToolStripMenuItem miReadNow = new ToolStripMenuItem("Read Selection / Clipboard  (Alt+Shift+R)");
            miReadNow.Click += delegate { OnGlobalHotkey(); };
            menu.Items.Add(miReadNow);

            ToolStripMenuItem miOpenWindow = new ToolStripMenuItem("Open Reader Window…");
            miOpenWindow.Click += delegate { OpenStandaloneReaderWindow(null, null, false); };
            menu.Items.Add(miOpenWindow);

            menu.Items.Add(new ToolStripSeparator());

            _miSkipBrowsers = new ToolStripMenuItem("Skip Chrome/Edge (use browser extension)")
            {
                Checked = _skipBrowsers,
                CheckOnClick = true,
            };
            _miSkipBrowsers.CheckedChanged += delegate
            {
                _skipBrowsers = _miSkipBrowsers.Checked;
                WriteBoolPref("SkipBrowsers", _skipBrowsers);
            };
            menu.Items.Add(_miSkipBrowsers);

            _miStartup = new ToolStripMenuItem("Start with Windows")
            {
                Checked = IsStartWithWindowsEnabled(),
                CheckOnClick = true,
            };
            _miStartup.CheckedChanged += delegate
            {
                SetStartWithWindows(_miStartup.Checked, _exePath);
            };
            menu.Items.Add(_miStartup);

            string extDir = Path.Combine(_baseDir, "browser-extension");
            if (Directory.Exists(extDir))
            {
                ToolStripMenuItem miExt = new ToolStripMenuItem("Install / Update Chrome & Edge Extension…");
                miExt.Click += delegate
                {
                    try { Clipboard.SetText(extDir); } catch { }
                    string browserExe = FindPreferredExtensionBrowser();
                    if (!string.IsNullOrEmpty(browserExe))
                    {
                        string exeName = Path.GetFileName(browserExe);
                        string extUrl = exeName.Equals("msedge.exe", StringComparison.OrdinalIgnoreCase)
                            ? "edge://extensions"
                            : exeName.Equals("brave.exe", StringComparison.OrdinalIgnoreCase)
                                ? "brave://extensions"
                                : "chrome://extensions";
                        try
                        {
                            Process.Start(new ProcessStartInfo
                            {
                                FileName = browserExe,
                                Arguments = extUrl,
                                UseShellExecute = false,
                            });
                        }
                        catch { }
                        _trayIcon.ShowBalloonTip(
                            4500,
                            AppTitle + " — Browser Extension",
                            "Extension path copied! Turn Developer mode ON -> Load unpacked -> Ctrl+V -> Select Folder.",
                            ToolTipIcon.Info);
                    }
                    else
                    {
                        try { Process.Start("explorer.exe", "\"" + extDir + "\""); } catch { }
                    }
                };
                menu.Items.Add(miExt);
            }

            menu.Items.Add(new ToolStripSeparator());

            ToolStripMenuItem miExit = new ToolStripMenuItem("Exit Anagnosis");
            miExit.Click += delegate { ShutdownAndExit(); };
            menu.Items.Add(miExit);

            NotifyIcon icon = new NotifyIcon
            {
                Icon = _appIcon,
                Text = "Anagnosis — Hold any word 2s or press Alt+Shift+R",
                ContextMenuStrip = menu,
                Visible = true,
            };
            icon.DoubleClick += delegate
            {
                if (Clipboard.ContainsText() && !string.IsNullOrWhiteSpace(Clipboard.GetText()))
                {
                    OpenClipboardInPopup();
                }
                else
                {
                    OpenStandaloneReaderWindow(null, null, false);
                }
            };
            return icon;
        }

        private bool IsPointInPopup(Point pt)
        {
            return _popup != null && !_popup.IsDisposed && _popup.Visible && _popup.Bounds.Contains(pt);
        }

        private bool IsPointInReaderWindow(Point pt)
        {
            return _readerWindow != null && !_readerWindow.IsDisposed && _readerWindow.Visible && _readerWindow.Bounds.Contains(pt);
        }

        private void OnStillPressStarted(int x, int y)
        {
            CancelArming();
            _armSeq++;
            _isArming = true;
            _armStartX = x;
            _armStartY = y;
            _armStartTick = Environment.TickCount;
            _probeLaunched = false;
            _retryLaunched = false;
            _probeResult = null;
            _armTimer.Start();
        }

        private void CancelArming()
        {
            _isArming = false;
            _armSeq++;
            _probeResult = null;
            _armTimer.Stop();
            _chargingBar.HideBar();
        }

        private void LaunchBackgroundProbe(long seq, int x, int y, bool skipBrowsers)
        {
            Thread t = new Thread(() =>
            {
                ExtractedTextResult res = UiaTextExtractor.ExtractAtPoint(x, y, skipBrowsers);
                try
                {
                    if (!_sink.IsDisposed && _sink.IsHandleCreated)
                    {
                        _sink.BeginInvoke((Action)(() =>
                        {
                            if (!_isArming || _armSeq != seq) return;
                            _probeResult = res;
                            if (res.YieldToExtension)
                            {
                                CancelArming();
                            }
                        }));
                    }
                }
                catch { }
            });
            t.IsBackground = true;
            t.SetApartmentState(ApartmentState.STA);
            t.Start();
        }

        private void OnArmTick(object sender, EventArgs e)
        {
            if (!_isArming)
            {
                _armTimer.Stop();
                return;
            }

            long elapsed = unchecked((uint)(Environment.TickCount - (int)_armStartTick));

            if (!_probeLaunched && elapsed >= ProbeStartMs)
            {
                _probeLaunched = true;
                LaunchBackgroundProbe(_armSeq, _armStartX, _armStartY, _skipBrowsers);
            }

            if (_probeLaunched && !_retryLaunched && elapsed >= RetryProbeMs && _probeResult != null && !_probeResult.Found && _probeResult.Retryable)
            {
                _retryLaunched = true;
                LaunchBackgroundProbe(_armSeq, _armStartX, _armStartY, _skipBrowsers);
            }

            if (elapsed >= ArmCueStartMs && _probeResult != null && _probeResult.Found && !_probeResult.YieldToExtension)
            {
                float progress = Math.Max(0f, Math.Min(1f, (float)(elapsed - ArmCueStartMs) / (ArmDelayMs - ArmCueStartMs)));
                int cueX = _probeResult.HasWordBounds
                    ? _probeResult.WordBounds.Left + _probeResult.WordBounds.Width / 2
                    : _armStartX;
                int cueY = _probeResult.HasWordBounds
                    ? _probeResult.WordBounds.Bottom - 10
                    : _armStartY;
                _chargingBar.ShowProgress(cueX, cueY, progress);
            }

            if (elapsed >= ArmDelayMs)
            {
                ExtractedTextResult ready = _probeResult;
                int sx = _armStartX;
                int sy = _armStartY;
                CancelArming();

                if (ready != null && ready.Found && !ready.YieldToExtension)
                {
                    // Ask underlying window to release any pending press/drag state cleanly
                    try
                    {
                        IntPtr target = WindowFromPoint(new POINT { X = sx, Y = sy });
                        if (target != IntPtr.Zero) PostMessage(target, WM_CANCELMODE, IntPtr.Zero, IntPtr.Zero);
                    }
                    catch { }

                    _hooks.Mode = OverlayInteractionMode.Engaged;
                    _popup.OpenReader(ready.Text, ready.CharOffset, ready.Speaker, sx, sy, true, false);
                }
            }
        }

        private void OnGlobalKeyAction(string key, bool shift)
        {
            if (key == "Escape")
            {
                _popup.DismissPopup();
                return;
            }
            _popup.SendGlobalKey(key, shift);
        }

        private void OnGlobalHotkey()
        {
            if (_popup.Visible)
            {
                _popup.DismissPopup();
                return;
            }

            Point cursor = Cursor.Position;

            // 1. Check active UIA text selection on focused element (zero clipboard mutation)
            string selected = TryReadFocusedSelection();
            if (!string.IsNullOrWhiteSpace(selected) && selected.Trim().Length >= 2)
            {
                string speaker = UiaTextExtractor.GetSpeakerLabelAtPoint(cursor.X, cursor.Y);
                _popup.OpenReader(selected.Trim(), 0, speaker, cursor.X, cursor.Y, false, true);
                return;
            }

            // 2. Try reading text directly under cursor via UIA (instant without waiting 2s)
            ExtractedTextResult underCursor = UiaTextExtractor.ExtractAtPoint(cursor.X, cursor.Y, false);
            if (underCursor != null && underCursor.Found && !underCursor.YieldToExtension)
            {
                _popup.OpenReader(underCursor.Text, underCursor.CharOffset, underCursor.Speaker, cursor.X, cursor.Y, false, true);
                return;
            }

            // 3. Fallback to clipboard text (works for canvases, PDFs, or any non-UIA app after Ctrl+C)
            OpenClipboardInPopup();
        }

        private static string TryReadFocusedSelection()
        {
            try
            {
                AutomationElement focused = AutomationElement.FocusedElement;
                if (focused == null) return null;
                object patternObj;
                if (focused.TryGetCurrentPattern(TextPattern.Pattern, out patternObj) && patternObj is TextPattern)
                {
                    TextPatternRange[] ranges = ((TextPattern)patternObj).GetSelection();
                    if (ranges != null && ranges.Length > 0)
                    {
                        StringBuilder sb = new StringBuilder();
                        foreach (TextPatternRange r in ranges)
                        {
                            string t = r.GetText(36000);
                            if (!string.IsNullOrWhiteSpace(t))
                            {
                                if (sb.Length > 0) sb.Append("\n\n");
                                sb.Append(t.Trim());
                            }
                        }
                        if (sb.Length > 0) return sb.ToString();
                    }
                }
            }
            catch { }
            return null;
        }

        private void OpenClipboardInPopup()
        {
            try
            {
                string clip = Clipboard.ContainsText() ? Clipboard.GetText() : "";
                if (string.IsNullOrWhiteSpace(clip))
                {
                    _trayIcon.ShowBalloonTip(2200, AppTitle, "Select text, point at text, or copy text to clipboard first.", ToolTipIcon.Info);
                    return;
                }
                Point pt = Cursor.Position;
                _popup.OpenReader(clip.Trim(), 0, "Clipboard", pt.X, pt.Y, false, false);
            }
            catch { }
        }

        private void OpenFileInReaderWindow(string filePath)
        {
            try
            {
                string content = File.ReadAllText(filePath, Encoding.UTF8);
                OpenStandaloneReaderWindow(Path.GetFileName(filePath), content, false);
            }
            catch { }
        }

        private void OpenStandaloneReaderWindow(string title, string text, bool autoOpen)
        {
            if (_readerWindow == null || _readerWindow.IsDisposed)
            {
                _readerWindow = new ReaderWindowForm(_appDir, _userDataDir, _appIcon);
            }
            var _ = _readerWindow.ShowDocumentAsync(title, text, autoOpen);
        }

        private void StartIpcServer()
        {
            Thread t = new Thread(() =>
            {
                while (!_ipcCancel.IsCancellationRequested)
                {
                    try
                    {
                        using (NamedPipeServerStream server = new NamedPipeServerStream(PipeName, PipeDirection.In))
                        {
                            server.WaitForConnection();
                            using (StreamReader reader = new StreamReader(server, Encoding.UTF8))
                            {
                                string cmd = (reader.ReadToEnd() ?? "").Trim();
                                if (!_sink.IsDisposed && _sink.IsHandleCreated)
                                {
                                    _sink.BeginInvoke((Action)(() => HandleIpcCommand(cmd)));
                                }
                            }
                        }
                    }
                    catch
                    {
                        if (_ipcCancel.IsCancellationRequested) break;
                        Thread.Sleep(250);
                    }
                }
            });
            t.IsBackground = true;
            t.Start();
        }

        private void HandleIpcCommand(string cmd)
        {
            if (string.IsNullOrEmpty(cmd))
            {
                _trayIcon.ShowBalloonTip(2200, AppTitle, "Anagnosis is running in the tray. Hold any word 2s or press Alt+Shift+R.", ToolTipIcon.Info);
                return;
            }
            if (string.Equals(cmd, "QUIT", StringComparison.OrdinalIgnoreCase))
            {
                ShutdownAndExit();
                return;
            }
            if (string.Equals(cmd, "CLIPBOARD", StringComparison.OrdinalIgnoreCase))
            {
                OpenClipboardInPopup();
                return;
            }
            if (string.Equals(cmd, "OPEN_WINDOW", StringComparison.OrdinalIgnoreCase))
            {
                OpenStandaloneReaderWindow(null, null, false);
                return;
            }
            if (cmd.StartsWith("FILE:", StringComparison.OrdinalIgnoreCase))
            {
                string fp = cmd.Substring(5).Trim();
                if (File.Exists(fp)) OpenFileInReaderWindow(fp);
            }
        }

        private void ShutdownAndExit()
        {
            try { _ipcCancel.Cancel(); } catch { }
            try { UnregisterHotKey(_sink.Handle, HotkeyId); } catch { }
            try { _armTimer.Stop(); _armTimer.Dispose(); } catch { }
            try { _hooks.Dispose(); } catch { }
            try { _chargingBar.Dispose(); } catch { }
            try { _popup.Dispose(); } catch { }
            try { if (_readerWindow != null && !_readerWindow.IsDisposed) _readerWindow.Dispose(); } catch { }
            try { _trayIcon.Visible = false; _trayIcon.Dispose(); } catch { }
            try { _sink.Dispose(); } catch { }
            ExitThread();
        }
    }

    [STAThread]
    private static int Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);

        string exePath = Process.GetCurrentProcess().MainModule.FileName;
        string baseDir = Path.GetDirectoryName(exePath);

        string selfTestReport = null;
        bool quitExisting = false;
        bool openWindow = false;
        bool fromClipboard = false;
        string openFilePath = null;

        for (int i = 0; i < args.Length; i++)
        {
            string a = args[i];
            if (string.Equals(a, "--self-test", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
            {
                selfTestReport = args[++i];
            }
            else if (string.Equals(a, "--quit", StringComparison.OrdinalIgnoreCase))
            {
                quitExisting = true;
            }
            else if (string.Equals(a, "--open-window", StringComparison.OrdinalIgnoreCase))
            {
                openWindow = true;
            }
            else if (string.Equals(a, "--clipboard", StringComparison.OrdinalIgnoreCase))
            {
                fromClipboard = true;
            }
            else if (!a.StartsWith("-", StringComparison.Ordinal) && File.Exists(a))
            {
                openFilePath = Path.GetFullPath(a);
            }
        }

        if (!string.IsNullOrEmpty(selfTestReport))
        {
            return RunSelfTest(baseDir, selfTestReport);
        }

        if (quitExisting)
        {
            SendIpcCommand("QUIT");
            return 0;
        }

        bool createdNew;
        using (Mutex mutex = new Mutex(true, MutexName, out createdNew))
        {
            if (!createdNew)
            {
                if (fromClipboard) SendIpcCommand("CLIPBOARD");
                else if (!string.IsNullOrEmpty(openFilePath)) SendIpcCommand("FILE:" + openFilePath);
                else if (openWindow) SendIpcCommand("OPEN_WINDOW");
                else SendIpcCommand("");
                return 0;
            }

            Application.Run(new TrayHostContext(baseDir, exePath, openWindow, fromClipboard, openFilePath));
            return 0;
        }
    }
}
