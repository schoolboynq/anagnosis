using Microsoft.Win32;
using System;
using System.Diagnostics;
using System.IO;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

internal static class SpeedReaderUninstall
{
    private const string AppTitle = "Anagnosis Uninstall";
    private const string DefaultRegSubKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\Anagnosis";
    private const string RunRegPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private const string RunValueName = "Anagnosis";
    private const string SettingsRegPath = @"Software\Anagnosis";

    private static bool HasArg(string[] args, string flag)
    {
        foreach (string a in args)
        {
            if (string.Equals(a, flag, StringComparison.OrdinalIgnoreCase)) return true;
        }
        return false;
    }

    private static string ExtractJsonString(string json, string key)
    {
        if (string.IsNullOrEmpty(json)) return null;
        Match m = Regex.Match(json, "\"" + Regex.Escape(key) + "\"\\s*:\\s*\"((?:\\\\.|[^\"])*)\"");
        if (!m.Success) return null;
        return Regex.Unescape(m.Groups[1].Value);
    }

    private static void StopRunningApp(string installDir)
    {
        string appExe = Path.Combine(installDir, "Anagnosis.exe");
        if (File.Exists(appExe))
        {
            try
            {
                using (Process p = Process.Start(new ProcessStartInfo
                {
                    FileName = appExe,
                    Arguments = "--quit",
                    UseShellExecute = false,
                    CreateNoWindow = true,
                }))
                {
                    if (p != null) p.WaitForExit(1200);
                }
            }
            catch { }
        }

        try
        {
            foreach (Process proc in Process.GetProcessesByName("Anagnosis"))
            {
                try
                {
                    if (!proc.HasExited)
                    {
                        proc.WaitForExit(600);
                        if (!proc.HasExited) proc.Kill();
                    }
                }
                catch { }
                finally { proc.Dispose(); }
            }
        }
        catch { }

        Thread.Sleep(250);
    }

    [STAThread]
    private static int Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);

        bool silent = HasArg(args, "--silent") || HasArg(args, "/S") || HasArg(args, "/quiet");
        bool purgeData = HasArg(args, "--purge-data");

        string exePath = Process.GetCurrentProcess().MainModule.FileName;
        string installDir = Path.GetDirectoryName(exePath);
        string receiptPath = Path.Combine(installDir, "install-receipt.json");

        string shortcutPath = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
            "Microsoft", "Windows", "Start Menu", "Programs", "Anagnosis.lnk");
        string regSubKey = DefaultRegSubKey;

        if (File.Exists(receiptPath))
        {
            try
            {
                string receipt = File.ReadAllText(receiptPath);
                string recShortcut = ExtractJsonString(receipt, "shortcutPath");
                string recReg = ExtractJsonString(receipt, "registrySubKey");
                if (!string.IsNullOrWhiteSpace(recShortcut)) shortcutPath = recShortcut;
                if (!string.IsNullOrWhiteSpace(recReg)) regSubKey = recReg;
            }
            catch { }
        }

        if (!silent)
        {
            DialogResult confirm = MessageBox.Show(
                "Uninstall Anagnosis from this computer?\n\nLocation: " + installDir,
                AppTitle,
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Question);
            if (confirm != DialogResult.Yes) return 0;

            DialogResult clearPrefs = MessageBox.Show(
                "Also remove locally saved speed-reader preferences and cached documents?",
                AppTitle,
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Question);
            purgeData = clearPrefs == DialogResult.Yes;
        }

        // 0. Stop running background tray host
        StopRunningApp(installDir);

        // 1. Remove Windows Startup Run entry
        try
        {
            using (RegistryKey runKey = Registry.CurrentUser.OpenSubKey(RunRegPath, true))
            {
                if (runKey != null) runKey.DeleteValue(RunValueName, false);
            }
        }
        catch { }

        // 2. Remove Start Menu shortcut
        try
        {
            if (!string.IsNullOrEmpty(shortcutPath) && File.Exists(shortcutPath))
            {
                File.Delete(shortcutPath);
            }
        }
        catch { }

        // 3. Remove HKCU Installed Apps / Uninstall registry key
        try
        {
            if (!string.IsNullOrEmpty(regSubKey))
            {
                Registry.CurrentUser.DeleteSubKeyTree(regSubKey, false);
            }
        }
        catch { }

        // 4. Remove local user profile/preferences cache if requested
        if (purgeData)
        {
            try
            {
                Registry.CurrentUser.DeleteSubKeyTree(SettingsRegPath, false);
            }
            catch { }
            try
            {
                string overrideDir = Environment.GetEnvironmentVariable("ANAGNOSIS_DATA");
                string dataDir = !string.IsNullOrWhiteSpace(overrideDir)
                    ? overrideDir.Trim()
                    : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Anagnosis");
                if (Directory.Exists(dataDir))
                {
                    Directory.Delete(dataDir, true);
                }
            }
            catch { }
        }

        // 5. Delete all installed subdirectories and files except running Uninstall.exe
        try
        {
            foreach (string subDir in Directory.GetDirectories(installDir))
            {
                try { Directory.Delete(subDir, true); } catch { }
            }
            foreach (string file in Directory.GetFiles(installDir))
            {
                if (string.Equals(Path.GetFullPath(file), Path.GetFullPath(exePath), StringComparison.OrdinalIgnoreCase))
                    continue;
                try { File.Delete(file); } catch { }
            }
        }
        catch { }

        // 6. Schedule immediate self-removal of Uninstall.exe and install directory once process exits
        try
        {
            string cmdArgs = "/c ping 127.0.0.1 -n 2 > nul & del /f /q \"" + exePath + "\" > nul 2>&1 & rmdir /s /q \"" + installDir + "\" > nul 2>&1";
            Process.Start(new ProcessStartInfo
            {
                FileName = "cmd.exe",
                Arguments = cmdArgs,
                CreateNoWindow = true,
                UseShellExecute = false,
                WindowStyle = ProcessWindowStyle.Hidden,
            });
        }
        catch { }

        if (!silent)
        {
            MessageBox.Show("Anagnosis has been uninstalled.", AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Information);
        }

        return 0;
    }
}
