using Microsoft.Win32;
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Windows.Forms;

internal static class SpeedReaderSetup
{
    private const string ProductName = "Anagnosis";
    private const string PublisherName = "Anagnosis";
    private const string ResourceName = "Anagnosis.Payload.zip";
    private const string DefaultUninstallBase = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\";
    private const string RunRegPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private const string RunValueName = "Anagnosis";

    private static bool HasArg(string[] args, string flag)
    {
        foreach (string a in args)
        {
            if (string.Equals(a, flag, StringComparison.OrdinalIgnoreCase)) return true;
        }
        return false;
    }

    private static string ArgValue(string[] args, string name)
    {
        for (int i = 0; i < args.Length; i++)
        {
            if (string.Equals(args[i], name, StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                return args[i + 1];
            if (args[i].StartsWith(name + "=", StringComparison.OrdinalIgnoreCase))
                return args[i].Substring(name.Length + 1);
        }
        return null;
    }

    private static string EscapeJson(string s)
    {
        if (s == null) return "";
        return s.Replace("\\", "\\\\").Replace("\"", "\\\"");
    }

    private static string DefaultInstallDir()
    {
        string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        return Path.Combine(local, "Programs", "Anagnosis");
    }

    private static string DefaultStartMenuShortcut()
    {
        string roaming = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        return Path.Combine(roaming, "Microsoft", "Windows", "Start Menu", "Programs", "Anagnosis.lnk");
    }

    private static void StopExistingInstance(string fullInstallDir)
    {
        string existingExe = Path.Combine(fullInstallDir, "Anagnosis.exe");
        if (File.Exists(existingExe))
        {
            try
            {
                using (Process p = Process.Start(new ProcessStartInfo
                {
                    FileName = existingExe,
                    Arguments = "--quit",
                    UseShellExecute = false,
                    CreateNoWindow = true,
                }))
                {
                    if (p != null) p.WaitForExit(1500);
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
                        proc.WaitForExit(800);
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

    private static void CreateShortcut(string shortcutPath, string targetExe, string workingDir, string description)
    {
        string dir = Path.GetDirectoryName(shortcutPath);
        if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);

        Type shellType = Type.GetTypeFromProgID("WScript.Shell");
        if (shellType == null) throw new InvalidOperationException("Windows Script Host COM is unavailable.");
        object shell = Activator.CreateInstance(shellType);
        object link = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { shortcutPath });
        Type linkType = link.GetType();
        linkType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, link, new object[] { targetExe });
        linkType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, link, new object[] { workingDir });
        linkType.InvokeMember("Description", BindingFlags.SetProperty, null, link, new object[] { description });
        linkType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, link, new object[] { targetExe + ",0" });
        linkType.InvokeMember("Save", BindingFlags.InvokeMethod, null, link, null);
    }

    private static void PerformInstall(
        string installDir,
        string shortcutPath,
        string registryKeyName,
        string appVersion,
        bool createStartMenu,
        bool enableAutoStart,
        bool launchAfter)
    {
        string fullInstallDir = Path.GetFullPath(installDir);
        StopExistingInstance(fullInstallDir);
        Directory.CreateDirectory(fullInstallDir);

        long totalBytes = 0;
        using (Stream payloadStream = Assembly.GetExecutingAssembly().GetManifestResourceStream(ResourceName))
        {
            if (payloadStream == null)
                throw new InvalidOperationException("Embedded installer payload resource is missing.");

            using (ZipArchive archive = new ZipArchive(payloadStream, ZipArchiveMode.Read))
            {
                foreach (ZipArchiveEntry entry in archive.Entries)
                {
                    string rel = entry.FullName.Replace('/', Path.DirectorySeparatorChar);
                    if (string.IsNullOrEmpty(entry.Name))
                    {
                        Directory.CreateDirectory(Path.Combine(fullInstallDir, rel));
                        continue;
                    }
                    string destPath = Path.GetFullPath(Path.Combine(fullInstallDir, rel));
                    if (!destPath.StartsWith(fullInstallDir, StringComparison.OrdinalIgnoreCase))
                        throw new InvalidOperationException("Blocked invalid archive entry path.");

                    string parent = Path.GetDirectoryName(destPath);
                    if (!string.IsNullOrEmpty(parent)) Directory.CreateDirectory(parent);
                    using (Stream inStream = entry.Open())
                    using (FileStream outStream = new FileStream(destPath, FileMode.Create, FileAccess.Write, FileShare.None))
                    {
                        inStream.CopyTo(outStream);
                        totalBytes += outStream.Length;
                    }
                }
            }
        }

        string appExe = Path.Combine(fullInstallDir, "Anagnosis.exe");
        string uninstallExe = Path.Combine(fullInstallDir, "Uninstall.exe");
        string extDir = Path.Combine(fullInstallDir, "browser-extension");

        string createdShortcut = "";
        if (createStartMenu && !string.IsNullOrWhiteSpace(shortcutPath))
        {
            CreateShortcut(shortcutPath, appExe, fullInstallDir, "Anagnosis — Background RSVP Speed Reader");
            createdShortcut = Path.GetFullPath(shortcutPath);
        }

        using (RegistryKey runKey = Registry.CurrentUser.CreateSubKey(RunRegPath))
        {
            if (runKey != null)
            {
                if (enableAutoStart)
                {
                    runKey.SetValue(RunValueName, "\"" + appExe + "\"", RegistryValueKind.String);
                }
                else
                {
                    runKey.DeleteValue(RunValueName, false);
                }
            }
        }

        string regSubKey = DefaultUninstallBase + (string.IsNullOrWhiteSpace(registryKeyName) ? "Anagnosis" : registryKeyName.Trim());
        using (RegistryKey key = Registry.CurrentUser.CreateSubKey(regSubKey))
        {
            if (key != null)
            {
                key.SetValue("DisplayName", ProductName, RegistryValueKind.String);
                key.SetValue("DisplayVersion", appVersion, RegistryValueKind.String);
                key.SetValue("Publisher", PublisherName, RegistryValueKind.String);
                key.SetValue("InstallLocation", fullInstallDir, RegistryValueKind.String);
                key.SetValue("DisplayIcon", appExe + ",0", RegistryValueKind.String);
                key.SetValue("UninstallString", "\"" + uninstallExe + "\"", RegistryValueKind.String);
                key.SetValue("QuietUninstallString", "\"" + uninstallExe + "\" --silent", RegistryValueKind.String);
                key.SetValue("InstallDate", DateTime.UtcNow.ToString("yyyyMMdd"), RegistryValueKind.String);
                key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                key.SetValue("EstimatedSize", Math.Max(1, (int)(totalBytes / 1024)), RegistryValueKind.DWord);
            }
        }

        string receiptJson = "{\n"
            + "  \"product\": \"" + EscapeJson(ProductName) + "\",\n"
            + "  \"version\": \"" + EscapeJson(appVersion) + "\",\n"
            + "  \"installDir\": \"" + EscapeJson(fullInstallDir) + "\",\n"
            + "  \"shortcutPath\": \"" + EscapeJson(createdShortcut) + "\",\n"
            + "  \"registrySubKey\": \"" + EscapeJson(regSubKey) + "\",\n"
            + "  \"autoStart\": " + (enableAutoStart ? "true" : "false") + ",\n"
            + "  \"browserExtensionDir\": \"" + EscapeJson(Directory.Exists(extDir) ? extDir : "") + "\",\n"
            + "  \"installedBytes\": " + totalBytes + "\n"
            + "}\n";
        File.WriteAllText(Path.Combine(fullInstallDir, "install-receipt.json"), receiptJson, new UTF8Encoding(false));

        if (launchAfter && File.Exists(appExe))
        {
            Process.Start(new ProcessStartInfo
            {
                FileName = appExe,
                WorkingDirectory = fullInstallDir,
                UseShellExecute = false,
            });
        }
    }

    private static int RunInteractiveGui(string defaultDir, string shortcutPath, string regKeyName, string version)
    {
        Form form = new Form
        {
            Text = ProductName + " " + version + " Setup",
            ClientSize = new Size(520, 330),
            FormBorderStyle = FormBorderStyle.FixedDialog,
            MaximizeBox = false,
            MinimizeBox = false,
            StartPosition = FormStartPosition.CenterScreen,
            BackColor = Color.FromArgb(14, 24, 29),
            ForeColor = Color.FromArgb(237, 243, 239),
            Font = new Font("Segoe UI", 9.5f, FontStyle.Regular),
        };

        try { form.Icon = Icon.ExtractAssociatedIcon(Process.GetCurrentProcess().MainModule.FileName); } catch { }

        Label title = new Label
        {
            Text = ProductName,
            Font = new Font("Segoe UI Semibold", 15f, FontStyle.Bold),
            ForeColor = Color.FromArgb(237, 243, 239),
            Location = new Point(22, 18),
            AutoSize = true,
        };

        Label subtitle = new Label
        {
            Text = "Background RSVP speed reader · Web pages & desktop harnesses · Version " + version,
            ForeColor = Color.FromArgb(164, 223, 192),
            Location = new Point(23, 48),
            AutoSize = true,
        };

        Label dirLabel = new Label
        {
            Text = "Install folder (per-user, no administrator rights required):",
            ForeColor = Color.FromArgb(159, 178, 170),
            Location = new Point(23, 84),
            AutoSize = true,
        };

        TextBox dirInput = new TextBox
        {
            Text = defaultDir,
            Location = new Point(24, 108),
            Size = new Size(382, 26),
            BackColor = Color.FromArgb(22, 38, 46),
            ForeColor = Color.FromArgb(237, 243, 239),
            BorderStyle = BorderStyle.FixedSingle,
        };

        Button browseBtn = new Button
        {
            Text = "Browse…",
            Location = new Point(414, 106),
            Size = new Size(82, 28),
            FlatStyle = FlatStyle.Flat,
            BackColor = Color.FromArgb(24, 42, 50),
            ForeColor = Color.FromArgb(237, 243, 239),
        };
        browseBtn.Click += delegate
        {
            using (FolderBrowserDialog dlg = new FolderBrowserDialog())
            {
                dlg.SelectedPath = dirInput.Text;
                if (dlg.ShowDialog(form) == DialogResult.OK)
                {
                    dirInput.Text = dlg.SelectedPath;
                }
            }
        };

        CheckBox chkStartMenu = new CheckBox
        {
            Text = "Create Windows Start menu shortcut",
            Checked = true,
            Location = new Point(25, 148),
            AutoSize = true,
            ForeColor = Color.FromArgb(237, 243, 239),
        };

        CheckBox chkAutoStart = new CheckBox
        {
            Text = "Start Anagnosis in the system tray when Windows starts",
            Checked = true,
            Location = new Point(25, 176),
            AutoSize = true,
            ForeColor = Color.FromArgb(237, 243, 239),
        };

        CheckBox chkLaunch = new CheckBox
        {
            Text = "Launch Anagnosis into the system tray when setup finishes",
            Checked = true,
            Location = new Point(25, 204),
            AutoSize = true,
            ForeColor = Color.FromArgb(237, 243, 239),
        };

        Label statusLabel = new Label
        {
            Text = "Clean uninstall is registered in Windows Settings → Installed Apps.",
            ForeColor = Color.FromArgb(159, 178, 170),
            Location = new Point(23, 244),
            Size = new Size(472, 22),
        };

        Button installBtn = new Button
        {
            Text = "Install",
            Location = new Point(312, 280),
            Size = new Size(92, 32),
            FlatStyle = FlatStyle.Flat,
            BackColor = Color.FromArgb(34, 78, 66),
            ForeColor = Color.FromArgb(164, 223, 192),
        };

        Button cancelBtn = new Button
        {
            Text = "Cancel",
            Location = new Point(412, 280),
            Size = new Size(84, 32),
            FlatStyle = FlatStyle.Flat,
            BackColor = Color.FromArgb(24, 42, 50),
            ForeColor = Color.FromArgb(237, 243, 239),
        };

        int exitCode = 0;
        cancelBtn.Click += delegate { form.Close(); };
        installBtn.Click += delegate
        {
            installBtn.Enabled = false;
            cancelBtn.Enabled = false;
            statusLabel.Text = "Installing Anagnosis background host and browser extension…";
            form.Refresh();
            try
            {
                PerformInstall(
                    dirInput.Text.Trim(),
                    shortcutPath,
                    regKeyName,
                    version,
                    chkStartMenu.Checked,
                    chkAutoStart.Checked,
                    chkLaunch.Checked);
                MessageBox.Show(
                    form,
                    ProductName + " has been installed to:\n" + dirInput.Text.Trim()
                        + "\n\nHold any word still for 2 seconds (or press Alt+Shift+R) to pop up the reader.",
                    ProductName + " Setup",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Information);
                form.Close();
            }
            catch (Exception ex)
            {
                exitCode = 1;
                installBtn.Enabled = true;
                cancelBtn.Enabled = true;
                statusLabel.Text = "Install failed: " + ex.Message;
                MessageBox.Show(form, ex.Message, ProductName + " Setup", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        };

        form.Controls.AddRange(new Control[]
        {
            title, subtitle, dirLabel, dirInput, browseBtn,
            chkStartMenu, chkAutoStart, chkLaunch, statusLabel, installBtn, cancelBtn,
        });
        form.AcceptButton = installBtn;
        form.CancelButton = cancelBtn;
        Application.Run(form);
        return exitCode;
    }

    [STAThread]
    private static int Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);

        string version = Assembly.GetExecutingAssembly().GetName().Version != null
            ? Assembly.GetExecutingAssembly().GetName().Version.ToString(3)
            : "0.10.0";

        bool silent = HasArg(args, "--silent") || HasArg(args, "/S") || HasArg(args, "/quiet");
        bool launch = HasArg(args, "--launch");
        bool noLaunch = HasArg(args, "--no-launch");
        bool noShortcut = HasArg(args, "--no-shortcut");
        bool noStartup = HasArg(args, "--no-startup");
        string installDir = ArgValue(args, "--install-dir") ?? DefaultInstallDir();
        string shortcutPath = ArgValue(args, "--shortcut-path") ?? DefaultStartMenuShortcut();
        string regKeyName = ArgValue(args, "--registry-key") ?? "Anagnosis";

        if (silent)
        {
            try
            {
                PerformInstall(
                    installDir,
                    shortcutPath,
                    regKeyName,
                    version,
                    !noShortcut,
                    !noStartup,
                    launch && !noLaunch);
                return 0;
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("Setup failed: " + ex.Message);
                return 1;
            }
        }

        return RunInteractiveGui(installDir, shortcutPath, regKeyName, version);
    }
}
