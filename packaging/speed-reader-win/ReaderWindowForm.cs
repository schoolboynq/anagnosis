using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using System;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;

internal sealed class ReaderWindowForm : Form
{
    private const int DWMWA_USE_IMMERSIVE_DARK_MODE = 20;

    private readonly string _appDir;
    private readonly string _userDataDir;
    private readonly WebView2 _webView;
    private bool _initialized;

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

    public ReaderWindowForm(string appDir, string userDataDir, Icon appIcon)
    {
        _appDir = appDir;
        _userDataDir = userDataDir;

        Text = "Anagnosis — RSVP Speed Reader";
        Size = new Size(1060, 760);
        MinimumSize = new Size(640, 480);
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = Color.FromArgb(9, 16, 19);
        if (appIcon != null) Icon = appIcon;

        _webView = new WebView2
        {
            Dock = DockStyle.Fill,
            DefaultBackgroundColor = Color.FromArgb(9, 16, 19),
        };
        Controls.Add(_webView);
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        try
        {
            int dark = 1;
            DwmSetWindowAttribute(Handle, DWMWA_USE_IMMERSIVE_DARK_MODE, ref dark, sizeof(int));
        }
        catch { }
    }

    public async Task ShowDocumentAsync(string title, string text, bool autoOpen)
    {
        WriteLaunchPayload(title, text, autoOpen);
        Show();
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();

        if (!_initialized)
        {
            _initialized = true;
            Directory.CreateDirectory(_userDataDir);
            CoreWebView2Environment env = await CoreWebView2Environment.CreateAsync(null, _userDataDir, null);
            await _webView.EnsureCoreWebView2Async(env);
            CoreWebView2 core = _webView.CoreWebView2;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.SetVirtualHostNameToFolderMapping(
                "anagnosis.local",
                _appDir,
                CoreWebView2HostResourceAccessKind.Allow);
            core.Navigate("https://anagnosis.local/index.html");
        }
        else if (_webView.CoreWebView2 != null)
        {
            _webView.CoreWebView2.Reload();
        }
    }

    private void WriteLaunchPayload(string title, string text, bool autoOpen)
    {
        try
        {
            string launchJs = Path.Combine(_appDir, "launch-doc.js");
            string body;
            if (string.IsNullOrWhiteSpace(text))
            {
                body = "window.__ANAGNOSIS_LAUNCH_DOC = null;\n";
            }
            else
            {
                body = "window.__ANAGNOSIS_LAUNCH_DOC = { title: \""
                    + EscapeJsString(title ?? "Document")
                    + "\", text: \""
                    + EscapeJsString(text)
                    + "\", autoOpen: "
                    + (autoOpen ? "true" : "false")
                    + " };\n";
            }
            File.WriteAllText(launchJs, body, new UTF8Encoding(false));
        }
        catch { }
    }

    private static string EscapeJsString(string value)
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
                case '<': sb.Append("\\u003c"); break;
                case '>': sb.Append("\\u003e"); break;
                default:
                    if (c < 32) sb.AppendFormat("\\u{0:x4}", (int)c);
                    else sb.Append(c);
                    break;
            }
        }
        return sb.ToString();
    }
}
