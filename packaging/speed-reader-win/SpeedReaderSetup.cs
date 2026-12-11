using Microsoft.Win32;
using System;
using System.Collections.Generic;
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

    private sealed class ChromiumBrowser
    {
        public string Id;
        public string DisplayName;
        public string ExePath;
        public string ExtensionsUrl;

        public override string ToString()
        {
            return DisplayName;
        }
    }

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

    private static string FirstExistingFile(params string[] paths)
    {
        foreach (string p in paths)
        {
            if (!string.IsNullOrEmpty(p) && File.Exists(p)) return p;
        }
        return null;
    }

    private static List<ChromiumBrowser> DetectChromiumBrowsers()
    {
        string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        string pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
        string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);

        List<ChromiumBrowser> found = new List<ChromiumBrowser>();

        string chrome = FirstExistingFile(
            Path.Combine(pf, "Google", "Chrome", "Application", "chrome.exe"),
            Path.Combine(pf86, "Google", "Chrome", "Application", "chrome.exe"),
            Path.Combine(local, "Google", "Chrome", "Application", "chrome.exe"));
        if (chrome != null)
        {
            found.Add(new ChromiumBrowser
            {
                Id = "chrome",
                DisplayName = "Google Chrome",
                ExePath = chrome,
                ExtensionsUrl = "chrome://extensions",
            });
        }

        string edge = FirstExistingFile(
            Path.Combine(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
            Path.Combine(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
            Path.Combine(local, "Microsoft", "Edge", "Application", "msedge.exe"));
        if (edge != null)
        {
            found.Add(new ChromiumBrowser
            {
                Id = "edge",
                DisplayName = "Microsoft Edge",
                ExePath = edge,
                ExtensionsUrl = "edge://extensions",
            });
        }

        string brave = FirstExistingFile(
            Path.Combine(pf, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
            Path.Combine(pf86, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
            Path.Combine(local, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"));
        if (brave != null)
        {
            found.Add(new ChromiumBrowser
            {
                Id = "brave",
                DisplayName = "Brave",
                ExePath = brave,
                ExtensionsUrl = "brave://extensions",
            });
        }

        return found;
    }

    private static ChromiumBrowser FindBrowserById(List<ChromiumBrowser> browsers, string id)
    {
        if (browsers == null || browsers.Count == 0) return null;
        if (!string.IsNullOrWhiteSpace(id))
        {
            foreach (ChromiumBrowser b in browsers)
            {
                if (string.Equals(b.Id, id.Trim(), StringComparison.OrdinalIgnoreCase)) return b;
            }
        }
        return browsers[0];
    }

    private static bool TryCopyToClipboard(string text)
    {
        if (string.IsNullOrEmpty(text)) return false;
        try
        {
            Clipboard.SetText(text);
            return true;
        }
        catch
        {
            return false;
        }
    }

    private static bool LaunchBrowserExtensionsPage(ChromiumBrowser browser)
    {
        if (browser == null || string.IsNullOrEmpty(browser.ExePath) || !File.Exists(browser.ExePath))
            return false;
        try
        {
            Process.Start(new ProcessStartInfo
            {
                FileName = browser.ExePath,
                Arguments = browser.ExtensionsUrl,
                UseShellExecute = false,
            });
            return true;
        }
        catch
        {
            return false;
        }
    }

    private static void OpenExtensionFolder(string extDir)
    {
        if (string.IsNullOrEmpty(extDir) || !Directory.Exists(extDir)) return;
        try
        {
            Process.Start("explorer.exe", "\"" + extDir + "\"");
        }
        catch { }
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

    private static string PerformInstall(
        string installDir,
        string shortcutPath,
        string registryKeyName,
        string appVersion,
        bool createStartMenu,
        bool enableAutoStart,
        bool launchAfter,
        bool installExtension,
        string selectedBrowserId)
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
            + "  \"installExtensionRequested\": " + (installExtension ? "true" : "false") + ",\n"
            + "  \"extensionBrowser\": \"" + EscapeJson(selectedBrowserId ?? "") + "\",\n"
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

        return Directory.Exists(extDir) ? extDir : "";
    }

    private static void ShowCompletionDialog(
        Form owner,
        string version,
        string installDir,
        string extDir,
        bool installExtension,
        ChromiumBrowser browser,
        bool browserOpened,
        bool pathCopied)
    {
        int height = installExtension && !string.IsNullOrEmpty(extDir) ? 390 : 215;
        Form dlg = new Form
        {
            Text = ProductName + " " + version + " — Setup Complete",
            ClientSize = new Size(540, height),
            FormBorderStyle = FormBorderStyle.FixedDialog,
            MaximizeBox = false,
            MinimizeBox = false,
            StartPosition = FormStartPosition.CenterParent,
            BackColor = Color.FromArgb(14, 24, 29),
            ForeColor = Color.FromArgb(237, 243, 239),
            Font = new Font("Segoe UI", 9.5f, FontStyle.Regular),
        };
        try { dlg.Icon = owner.Icon; } catch { }

        Label heading = new Label
        {
            Text = ProductName + " " + version + " is installed",
            Font = new Font("Segoe UI Semibold", 13.5f, FontStyle.Bold),
            ForeColor = Color.FromArgb(164, 223, 192),
            Location = new Point(22, 18),
            AutoSize = true,
        };

        Label detail = new Label
        {
            Text = "Installed to: " + installDir
                + "\nHold any word still for 2 seconds (or press Alt+Shift+R) to pop up the reader.",
            ForeColor = Color.FromArgb(196, 212, 206),
            Location = new Point(22, 50),
            Size = new Size(496, 42),
        };

        dlg.Controls.Add(heading);
        dlg.Controls.Add(detail);

        if (installExtension && !string.IsNullOrEmpty(extDir))
        {
            string browserLabel = browser != null ? browser.DisplayName : "Chrome / Edge";
            string extUrl = browser != null ? browser.ExtensionsUrl : "chrome://extensions";

            Panel card = new Panel
            {
                Location = new Point(22, 102),
                Size = new Size(496, 222),
                BackColor = Color.FromArgb(20, 36, 44),
                BorderStyle = BorderStyle.FixedSingle,
            };

            Label cardTitle = new Label
            {
                Text = browserOpened
                    ? "Finish loading the extension in " + browserLabel + " (3 clicks)"
                    : "Load the extension in " + browserLabel + " (3 clicks)",
                Font = new Font("Segoe UI Semibold", 10f, FontStyle.Bold),
                ForeColor = Color.FromArgb(237, 243, 239),
                Location = new Point(14, 12),
                AutoSize = true,
            };

            Label steps = new Label
            {
                Text = "1. Turn Developer mode ON (top-right of " + extUrl + ").\n"
                    + "2. Click Load unpacked (top-left).\n"
                    + "3. Press Ctrl+V in the folder box and choose Select Folder"
                    + (pathCopied ? " (path already copied)." : "."),
                ForeColor = Color.FromArgb(196, 212, 206),
                Location = new Point(14, 38),
                Size = new Size(466, 62),
            };

            TextBox pathBox = new TextBox
            {
                Text = extDir,
                ReadOnly = true,
                Location = new Point(14, 106),
                Size = new Size(466, 24),
                BackColor = Color.FromArgb(12, 22, 27),
                ForeColor = Color.FromArgb(164, 223, 192),
                BorderStyle = BorderStyle.FixedSingle,
                Font = new Font("Consolas", 8.75f, FontStyle.Regular),
            };

            Button copyBtn = new Button
            {
                Text = pathCopied ? "Copied ✓" : "Copy Path",
                Location = new Point(14, 140),
                Size = new Size(106, 30),
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(28, 56, 64),
                ForeColor = Color.FromArgb(237, 243, 239),
            };
            copyBtn.Click += delegate
            {
                if (TryCopyToClipboard(extDir)) copyBtn.Text = "Copied ✓";
            };

            Button openBrowserBtn = new Button
            {
                Text = "Open " + extUrl,
                Location = new Point(128, 140),
                Size = new Size(192, 30),
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(34, 78, 66),
                ForeColor = Color.FromArgb(164, 223, 192),
                Enabled = browser != null,
            };
            openBrowserBtn.Click += delegate
            {
                TryCopyToClipboard(extDir);
                LaunchBrowserExtensionsPage(browser);
            };

            Button openFolderBtn = new Button
            {
                Text = "Open Folder",
                Location = new Point(328, 140),
                Size = new Size(106, 30),
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(24, 42, 50),
                ForeColor = Color.FromArgb(237, 243, 239),
            };
            openFolderBtn.Click += delegate { OpenExtensionFolder(extDir); };

            Label policyNote = new Label
            {
                Text = "Chrome & Edge require this confirmation for offline extensions not hosted on the Web Store.",
                ForeColor = Color.FromArgb(138, 158, 152),
                Font = new Font("Segoe UI", 8.25f, FontStyle.Regular),
                Location = new Point(14, 182),
                Size = new Size(468, 30),
            };

            card.Controls.AddRange(new Control[]
            {
                cardTitle, steps, pathBox, copyBtn, openBrowserBtn, openFolderBtn, policyNote,
            });
            dlg.Controls.Add(card);
        }

        Button doneBtn = new Button
        {
            Text = "Done",
            Location = new Point(426, height - 48),
            Size = new Size(92, 32),
            FlatStyle = FlatStyle.Flat,
            BackColor = Color.FromArgb(34, 78, 66),
            ForeColor = Color.FromArgb(164, 223, 192),
        };
        doneBtn.Click += delegate { dlg.Close(); };
        dlg.Controls.Add(doneBtn);
        dlg.AcceptButton = doneBtn;
        dlg.ShowDialog(owner);
    }

    private static int RunInteractiveGui(string defaultDir, string shortcutPath, string regKeyName, string version)
    {
        List<ChromiumBrowser> browsers = DetectChromiumBrowsers();

        Form form = new Form
        {
            Text = ProductName + " " + version + " Setup",
            ClientSize = new Size(540, 412),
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
            Location = new Point(22, 16),
            AutoSize = true,
        };

        Label subtitle = new Label
        {
            Text = "Offline RSVP speed reader · Background tray host & browser extension · Version " + version,
            ForeColor = Color.FromArgb(164, 223, 192),
            Location = new Point(23, 46),
            AutoSize = true,
        };

        Label dirLabel = new Label
        {
            Text = "Install folder (per-user, no administrator rights required):",
            ForeColor = Color.FromArgb(159, 178, 170),
            Location = new Point(23, 80),
            AutoSize = true,
        };

        TextBox dirInput = new TextBox
        {
            Text = defaultDir,
            Location = new Point(24, 104),
            Size = new Size(402, 26),
            BackColor = Color.FromArgb(22, 38, 46),
            ForeColor = Color.FromArgb(237, 243, 239),
            BorderStyle = BorderStyle.FixedSingle,
        };

        Button browseBtn = new Button
        {
            Text = "Browse…",
            Location = new Point(434, 102),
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
            Location = new Point(25, 144),
            AutoSize = true,
            ForeColor = Color.FromArgb(237, 243, 239),
        };

        CheckBox chkAutoStart = new CheckBox
        {
            Text = "Start Anagnosis in the system tray when Windows starts",
            Checked = true,
            Location = new Point(25, 172),
            AutoSize = true,
            ForeColor = Color.FromArgb(237, 243, 239),
        };

        CheckBox chkLaunch = new CheckBox
        {
            Text = "Launch Anagnosis into the system tray when setup finishes",
            Checked = true,
            Location = new Point(25, 200),
            AutoSize = true,
            ForeColor = Color.FromArgb(237, 243, 239),
        };

        Panel extPanel = new Panel
        {
            Location = new Point(24, 234),
            Size = new Size(492, 86),
            BackColor = Color.FromArgb(20, 36, 44),
            BorderStyle = BorderStyle.FixedSingle,
        };

        CheckBox chkInstallExt = new CheckBox
        {
            Text = "Also install the Chrome / Edge browser extension at the same time",
            Checked = browsers.Count > 0,
            Location = new Point(12, 10),
            AutoSize = true,
            Font = new Font("Segoe UI Semibold", 9.5f, FontStyle.Bold),
            ForeColor = Color.FromArgb(164, 223, 192),
        };

        Label browserLbl = new Label
        {
            Text = "Browser:",
            ForeColor = Color.FromArgb(182, 200, 194),
            Location = new Point(30, 41),
            AutoSize = true,
        };

        ComboBox browserCombo = new ComboBox
        {
            Location = new Point(92, 37),
            Size = new Size(190, 24),
            DropDownStyle = ComboBoxStyle.DropDownList,
            BackColor = Color.FromArgb(14, 26, 32),
            ForeColor = Color.FromArgb(237, 243, 239),
            FlatStyle = FlatStyle.Flat,
        };
        foreach (ChromiumBrowser b in browsers)
        {
            browserCombo.Items.Add(b);
        }
        browserCombo.Items.Add("Open extension folder only");
        browserCombo.SelectedIndex = 0;

        Label extHint = new Label
        {
            Text = browsers.Count > 0
                ? "Copies path to clipboard & opens extensions page to click Load unpacked."
                : "No Chrome/Edge detected — opens the unpacked browser-extension folder.",
            ForeColor = Color.FromArgb(144, 166, 160),
            Font = new Font("Segoe UI", 8.25f, FontStyle.Regular),
            Location = new Point(30, 64),
            Size = new Size(452, 18),
        };

        Action syncExtControls = delegate
        {
            browserLbl.Enabled = chkInstallExt.Checked;
            browserCombo.Enabled = chkInstallExt.Checked;
            extHint.Enabled = chkInstallExt.Checked;
        };
        chkInstallExt.CheckedChanged += delegate { syncExtControls(); };
        syncExtControls();

        extPanel.Controls.AddRange(new Control[] { chkInstallExt, browserLbl, browserCombo, extHint });

        Label statusLabel = new Label
        {
            Text = "Clean uninstall is registered in Windows Settings → Installed Apps.",
            ForeColor = Color.FromArgb(159, 178, 170),
            Location = new Point(23, 332),
            Size = new Size(492, 22),
        };

        Button installBtn = new Button
        {
            Text = "Install",
            Location = new Point(332, 366),
            Size = new Size(92, 32),
            FlatStyle = FlatStyle.Flat,
            BackColor = Color.FromArgb(34, 78, 66),
            ForeColor = Color.FromArgb(164, 223, 192),
        };

        Button cancelBtn = new Button
        {
            Text = "Cancel",
            Location = new Point(432, 366),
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
                ChromiumBrowser chosenBrowser = browserCombo.SelectedItem as ChromiumBrowser;
                bool wantExt = chkInstallExt.Checked;
                string targetDir = dirInput.Text.Trim();

                string extDir = PerformInstall(
                    targetDir,
                    shortcutPath,
                    regKeyName,
                    version,
                    chkStartMenu.Checked,
                    chkAutoStart.Checked,
                    chkLaunch.Checked,
                    wantExt,
                    wantExt && chosenBrowser != null ? chosenBrowser.Id : "");

                bool pathCopied = false;
                bool browserOpened = false;
                if (wantExt && !string.IsNullOrEmpty(extDir))
                {
                    pathCopied = TryCopyToClipboard(extDir);
                    if (chosenBrowser != null)
                    {
                        browserOpened = LaunchBrowserExtensionsPage(chosenBrowser);
                    }
                    else
                    {
                        OpenExtensionFolder(extDir);
                    }
                }

                ShowCompletionDialog(
                    form,
                    version,
                    targetDir,
                    extDir,
                    wantExt,
                    chosenBrowser,
                    browserOpened,
                    pathCopied);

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
            chkStartMenu, chkAutoStart, chkLaunch, extPanel, statusLabel, installBtn, cancelBtn,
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
            : "0.12.0";

        bool silent = HasArg(args, "--silent") || HasArg(args, "/S") || HasArg(args, "/quiet");
        bool launch = HasArg(args, "--launch");
        bool noLaunch = HasArg(args, "--no-launch");
        bool noShortcut = HasArg(args, "--no-shortcut");
        bool noStartup = HasArg(args, "--no-startup");
        bool installExtArg = HasArg(args, "--install-extension") || HasArg(args, "--install-chrome-extension");
        bool noExtArg = HasArg(args, "--no-extension");
        bool openBrowser = HasArg(args, "--open-browser");
        string browserArg = ArgValue(args, "--browser");
        string installDir = ArgValue(args, "--install-dir") ?? DefaultInstallDir();
        string shortcutPath = ArgValue(args, "--shortcut-path") ?? DefaultStartMenuShortcut();
        string regKeyName = ArgValue(args, "--registry-key") ?? "Anagnosis";

        if (silent)
        {
            try
            {
                List<ChromiumBrowser> browsers = DetectChromiumBrowsers();
                bool wantExt = !noExtArg && (installExtArg || browsers.Count > 0);
                ChromiumBrowser targetBrowser = wantExt ? FindBrowserById(browsers, browserArg) : null;

                string extDir = PerformInstall(
                    installDir,
                    shortcutPath,
                    regKeyName,
                    version,
                    !noShortcut,
                    !noStartup,
                    launch && !noLaunch,
                    wantExt,
                    targetBrowser != null ? targetBrowser.Id : "");

                if (wantExt && openBrowser && !string.IsNullOrEmpty(extDir))
                {
                    TryCopyToClipboard(extDir);
                    if (targetBrowser != null) LaunchBrowserExtensionsPage(targetBrowser);
                    else OpenExtensionFolder(extDir);
                }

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
