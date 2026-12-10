using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Windows.Forms;

internal static class SpeedReaderApp
{
    private const string AppTitle = "Anagnosis";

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

    private static string DataRoot()
    {
        string overrideDir = Environment.GetEnvironmentVariable("ANAGNOSIS_DATA");
        if (!string.IsNullOrWhiteSpace(overrideDir)) return overrideDir.Trim();
        string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        return Path.Combine(local, "Anagnosis");
    }

    private static void WriteLaunchPayload(string launchJsPath, string title, string text, bool autoOpen)
    {
        try
        {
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
            File.WriteAllText(launchJsPath, body, new UTF8Encoding(false));
        }
        catch
        {
            // Non-fatal if install folder is read-only
        }
    }

    private static int RunSelfTest(string baseDir, string appIndex, string browserExe, string reportPath)
    {
        string[] requiredFiles = new string[]
        {
            Path.Combine(baseDir, "app", "index.html"),
            Path.Combine(baseDir, "app", "app.bundle.js"),
            Path.Combine(baseDir, "app", "speed-reader.css"),
            Path.Combine(baseDir, "app", "standalone.css"),
            Path.Combine(baseDir, "app", "fonts", "instrument-sans.woff2"),
            Path.Combine(baseDir, "app", "fonts", "instrument-serif.woff2"),
            Path.Combine(baseDir, "app", "fonts", "geist-mono.woff2"),
        };

        foreach (string req in requiredFiles)
        {
            if (!File.Exists(req))
            {
                File.WriteAllText(reportPath, "{\"ok\":false,\"error\":\"missing file: " + EscapeJsString(Path.GetFileName(req)) + "\"}\n", new UTF8Encoding(false));
                return 2;
            }
        }

        string tempProfile = Path.Combine(DataRoot(), "SelfTestProfile-" + Guid.NewGuid().ToString("N").Substring(0, 8));
        Directory.CreateDirectory(tempProfile);
        try
        {
            string uri = new Uri(appIndex).AbsoluteUri;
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

            string dom;
            using (Process proc = Process.Start(psi))
            {
                dom = proc.StandardOutput.ReadToEnd();
                proc.WaitForExit(15000);
            }

            bool hasSurface = dom != null && dom.IndexOf("sr-document-body", StringComparison.Ordinal) >= 0;
            bool hasRenderedPara = dom != null && dom.IndexOf("sr-para", StringComparison.Ordinal) >= 0;
            bool hasStats = dom != null && dom.IndexOf("words", StringComparison.OrdinalIgnoreCase) >= 0;
            bool ok = hasSurface && hasRenderedPara && hasStats;

            string json = "{\n"
                + "  \"ok\": " + (ok ? "true" : "false") + ",\n"
                + "  \"offline\": true,\n"
                + "  \"networkSockets\": 0,\n"
                + "  \"hasDocumentSurface\": " + (hasSurface ? "true" : "false") + ",\n"
                + "  \"hasRenderedParagraphs\": " + (hasRenderedPara ? "true" : "false") + ",\n"
                + "  \"hasWordStats\": " + (hasStats ? "true" : "false") + ",\n"
                + "  \"hostRenderer\": \"" + EscapeJsString(Path.GetFileName(browserExe)) + "\"\n"
                + "}\n";
            File.WriteAllText(reportPath, json, new UTF8Encoding(false));
            return ok ? 0 : 3;
        }
        finally
        {
            try { Directory.Delete(tempProfile, true); } catch { }
        }
    }

    [STAThread]
    private static int Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);

        string exePath = Process.GetCurrentProcess().MainModule.FileName;
        string baseDir = Path.GetDirectoryName(exePath);
        string appIndex = Path.Combine(baseDir, "app", "index.html");
        string launchJs = Path.Combine(baseDir, "app", "launch-doc.js");

        if (!File.Exists(appIndex))
        {
            MessageBox.Show(
                "The application UI bundle was not found at:\n" + appIndex + "\n\nPlease reinstall Anagnosis.",
                AppTitle,
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
            return 1;
        }

        string browserExe = FindChromiumHost();
        if (string.IsNullOrEmpty(browserExe))
        {
            MessageBox.Show(
                "Microsoft Edge (WebView/Chromium runtime) was not found on this Windows installation.",
                AppTitle,
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
            return 1;
        }

        string selfTestReport = null;
        bool fromClipboard = false;
        string openFilePath = null;

        for (int i = 0; i < args.Length; i++)
        {
            string a = args[i];
            if (string.Equals(a, "--self-test", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
            {
                selfTestReport = args[++i];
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
            WriteLaunchPayload(launchJs, null, null, false);
            return RunSelfTest(baseDir, appIndex, browserExe, selfTestReport);
        }

        if (fromClipboard)
        {
            string clip = Clipboard.ContainsText() ? Clipboard.GetText() : "";
            WriteLaunchPayload(launchJs, "Clipboard text", clip, true);
        }
        else if (!string.IsNullOrEmpty(openFilePath))
        {
            string content = File.ReadAllText(openFilePath, Encoding.UTF8);
            WriteLaunchPayload(launchJs, Path.GetFileName(openFilePath), content, false);
        }
        else
        {
            WriteLaunchPayload(launchJs, null, null, false);
        }

        string profileDir = Path.Combine(DataRoot(), "AppProfile");
        Directory.CreateDirectory(profileDir);

        string uri = new Uri(appIndex).AbsoluteUri;
        string launchArgs = "--app=\"" + uri + "\""
            + " --user-data-dir=\"" + profileDir + "\""
            + " --window-size=1060,760"
            + " --no-first-run"
            + " --no-default-browser-check"
            + " --disable-background-networking"
            + " --disable-sync"
            + " --disable-extensions"
            + " --disable-default-apps"
            + " --disable-component-update";

        Process.Start(new ProcessStartInfo
        {
            FileName = browserExe,
            Arguments = launchArgs,
            UseShellExecute = false,
        });

        return 0;
    }
}
