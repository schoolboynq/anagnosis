using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Automation.Text;

internal sealed class ExtractedTextResult
{
    public bool Found;
    public bool YieldToExtension;
    public bool Retryable;
    public string Text = "";
    public int CharOffset;
    public string Speaker = "Anagnosis";
    public Rectangle WordBounds;
    public bool HasWordBounds;
    public string Method = "none";
}

internal static class UiaTextExtractor
{
    private const int MaxPrefixChars = 10000;
    private const int MaxSuffixChars = 26000;
    private const int MaxTotalChars = 36000;
    private const int MaxTreeNodes = 180;
    private const int MaxTreeDepth = 7;

    private static readonly HashSet<int> BlockedControlTypeIds = new HashSet<int>
    {
        ControlType.Button.Id,
        ControlType.CheckBox.Id,
        ControlType.ComboBox.Id,
        ControlType.Menu.Id,
        ControlType.MenuBar.Id,
        ControlType.MenuItem.Id,
        ControlType.RadioButton.Id,
        ControlType.ScrollBar.Id,
        ControlType.Slider.Id,
        ControlType.Spinner.Id,
        ControlType.SplitButton.Id,
        ControlType.Tab.Id,
        ControlType.TabItem.Id,
        ControlType.Thumb.Id,
        ControlType.TitleBar.Id,
        ControlType.ToolBar.Id,
        ControlType.Header.Id,
        ControlType.HeaderItem.Id,
        ControlType.TreeItem.Id,
        ControlType.Window.Id,
    };

    private static readonly HashSet<string> BrowserProcessNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "chrome",
        "msedge",
        "brave",
        "vivaldi",
        "arc",
        "opera",
    };

    [DllImport("user32.dll")]
    private static extern IntPtr WindowFromPoint(POINT pt);

    [DllImport("user32.dll")]
    private static extern IntPtr GetAncestor(IntPtr hwnd, uint gaFlags);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT
    {
        public int X;
        public int Y;
    }

    private const uint GA_ROOT = 2;

    public static string GetProcessNameAtPoint(int screenX, int screenY)
    {
        try
        {
            IntPtr hwnd = WindowFromPoint(new POINT { X = screenX, Y = screenY });
            if (hwnd == IntPtr.Zero) return "";
            IntPtr root = GetAncestor(hwnd, GA_ROOT);
            if (root != IntPtr.Zero) hwnd = root;
            uint pid;
            GetWindowThreadProcessId(hwnd, out pid);
            if (pid == 0) return "";
            using (Process p = Process.GetProcessById((int)pid))
            {
                return p.ProcessName ?? "";
            }
        }
        catch
        {
            return "";
        }
    }

    public static bool IsBrowserProcess(string procName)
    {
        return !string.IsNullOrEmpty(procName) && BrowserProcessNames.Contains(procName);
    }

    public static string GetSpeakerLabelAtPoint(int screenX, int screenY)
    {
        try
        {
            IntPtr hwnd = WindowFromPoint(new POINT { X = screenX, Y = screenY });
            if (hwnd == IntPtr.Zero) return "Anagnosis";
            IntPtr root = GetAncestor(hwnd, GA_ROOT);
            if (root != IntPtr.Zero) hwnd = root;

            uint pid;
            GetWindowThreadProcessId(hwnd, out pid);
            string proc = "";
            if (pid != 0)
            {
                try
                {
                    using (Process p = Process.GetProcessById((int)pid))
                    {
                        proc = p.ProcessName ?? "";
                    }
                }
                catch { }
            }

            StringBuilder sb = new StringBuilder(160);
            GetWindowText(hwnd, sb, sb.Capacity);
            string title = sb.ToString().Trim();

            if (!string.IsNullOrEmpty(title))
            {
                string[] seps = new string[] { " - ", " — ", " | ", " · " };
                foreach (string sep in seps)
                {
                    int idx = title.LastIndexOf(sep, StringComparison.Ordinal);
                    if (idx > 0 && idx < title.Length - sep.Length)
                    {
                        string tail = title.Substring(idx + sep.Length).Trim();
                        if (tail.Length >= 2 && tail.Length <= 24)
                        {
                            return tail;
                        }
                    }
                }
                if (title.Length <= 24) return title;
                return title.Substring(0, 23).Trim() + "…";
            }

            if (!string.IsNullOrEmpty(proc))
            {
                return char.ToUpperInvariant(proc[0]) + proc.Substring(1);
            }
        }
        catch { }
        return "Anagnosis";
    }

    public static ExtractedTextResult ExtractAtPoint(int screenX, int screenY, bool skipBrowsers)
    {
        ExtractedTextResult result = new ExtractedTextResult
        {
            Speaker = GetSpeakerLabelAtPoint(screenX, screenY),
        };

        string procName = GetProcessNameAtPoint(screenX, screenY);
        if (string.Equals(procName, "explorer", StringComparison.OrdinalIgnoreCase))
        {
            // Avoid triggering on taskbar / desktop icons unless user explicitly uses hotkey
            IntPtr hwnd = WindowFromPoint(new POINT { X = screenX, Y = screenY });
            if (hwnd != IntPtr.Zero)
            {
                StringBuilder sb = new StringBuilder(64);
                GetWindowText(GetAncestor(hwnd, GA_ROOT), sb, sb.Capacity);
                if (sb.Length == 0) return result;
            }
        }

        if (skipBrowsers && IsBrowserProcess(procName))
        {
            result.YieldToExtension = true;
            return result;
        }

        try
        {
            System.Windows.Point pt = new System.Windows.Point(screenX, screenY);
            AutomationElement el = AutomationElement.FromPoint(pt);
            if (el == null) return result;

            if (HasExtensionOverlayInWindow(el))
            {
                result.YieldToExtension = true;
                return result;
            }

            ControlType ct = SafeControlType(el);
            if (ct != null && BlockedControlTypeIds.Contains(ct.Id))
            {
                // Still check if a browser/electron canvas pane hasn't materialized its accessibility tree yet
                return result;
            }

            // Tier 1: TextPattern (character-exact in Chrome, Edge, Firefox, VS Code, Electron, RichEdit, Word)
            if (TryExtractViaTextPattern(el, pt, result))
            {
                return result;
            }

            // Tier 2: UIA Element Tree Walker (chat threads, React/Electron prose containers without TextPattern)
            if (TryExtractViaTreeWalk(el, pt, result))
            {
                return result;
            }

            // Tier 3: ValuePattern or direct Name (Notepad, standard Win32 Edit boxes, standalone labels)
            if (TryExtractViaValueOrName(el, pt, result))
            {
                return result;
            }

            // If we hit a Chromium/Electron Document or Pane with empty tree, signal retryable so the 2s stillness window can warm UIA
            if (ct != null && (ct.Id == ControlType.Document.Id || ct.Id == ControlType.Pane.Id || ct.Id == ControlType.Custom.Id))
            {
                result.Retryable = true;
            }
        }
        catch
        {
            // Target window closed or UIA provider unavailable
        }

        return result;
    }

    private static ControlType SafeControlType(AutomationElement el)
    {
        try { return el.Current.ControlType; } catch { return null; }
    }

    private static string SafeName(AutomationElement el)
    {
        try { return el.Current.Name ?? ""; } catch { return ""; }
    }

    private static string SafeAutomationId(AutomationElement el)
    {
        try { return el.Current.AutomationId ?? ""; } catch { return ""; }
    }

    private static Rect SafeBounds(AutomationElement el)
    {
        try { return el.Current.BoundingRectangle; } catch { return Rect.Empty; }
    }

    private static bool HasExtensionOverlayInWindow(AutomationElement el)
    {
        try
        {
            // Check clicked element and ancestors first (instant)
            TreeWalker walker = TreeWalker.ControlViewWalker;
            AutomationElement cur = el;
            AutomationElement topWindow = null;
            for (int i = 0; i < 24 && cur != null; i++)
            {
                string aid = SafeAutomationId(cur);
                string name = SafeName(cur);
                if (string.Equals(aid, "anagnosis-ext-rsvp-overlay", StringComparison.OrdinalIgnoreCase)
                    || string.Equals(name, "Anagnosis speed reader", StringComparison.OrdinalIgnoreCase))
                {
                    return true;
                }
                ControlType ct = SafeControlType(cur);
                if (ct != null && ct.Id == ControlType.Window.Id)
                {
                    topWindow = cur;
                    break;
                }
                cur = walker.GetParent(cur);
            }

            if (topWindow != null)
            {
                PropertyCondition cond = new PropertyCondition(AutomationElement.AutomationIdProperty, "anagnosis-ext-rsvp-overlay");
                AutomationElement found = topWindow.FindFirst(TreeScope.Descendants, cond);
                if (found != null) return true;
            }
        }
        catch { }
        return false;
    }

    private static bool TryExtractViaTextPattern(AutomationElement startEl, System.Windows.Point pt, ExtractedTextResult result)
    {
        TreeWalker walker = TreeWalker.ControlViewWalker;
        AutomationElement cur = startEl;
        TextPattern tp = null;

        for (int depth = 0; depth < 6 && cur != null; depth++)
        {
            object patternObj;
            try
            {
                if (cur.TryGetCurrentPattern(TextPattern.Pattern, out patternObj) && patternObj is TextPattern)
                {
                    tp = (TextPattern)patternObj;
                    break;
                }
            }
            catch { }

            try { cur = walker.GetParent(cur); } catch { break; }
        }

        if (tp == null) return false;

        try
        {
            TextPatternRange pointRange = null;
            try
            {
                pointRange = tp.RangeFromPoint(pt);
            }
            catch
            {
                pointRange = null;
            }

            if (pointRange != null)
            {
                TextPatternRange wordRange = pointRange.Clone();
                try { wordRange.ExpandToEnclosingUnit(TextUnit.Word); } catch { }

                try
                {
                    Rect[] rects = wordRange.GetBoundingRectangles();
                    if (rects != null && rects.Length > 0 && !rects[0].IsEmpty && rects[0].Width > 1 && rects[0].Height > 1)
                    {
                        result.WordBounds = new Rectangle(
                            (int)Math.Round(rects[0].Left),
                            (int)Math.Round(rects[0].Top),
                            (int)Math.Round(rects[0].Width),
                            (int)Math.Round(rects[0].Height));
                        result.HasWordBounds = true;
                    }
                }
                catch { }

                string prefix = "";
                string suffix = "";

                // Expand bounded prefix and suffix around the clicked word so giant logs/pages stay instant
                bool gotBounded = false;
                try
                {
                    TextPatternRange preRange = wordRange.Clone();
                    preRange.MoveEndpointByRange(TextPatternRangeEndpoint.End, wordRange, TextPatternRangeEndpoint.Start);
                    int movedBack = preRange.MoveEndpointByUnit(TextPatternRangeEndpoint.Start, TextUnit.Paragraph, -24);
                    if (movedBack == 0)
                    {
                        preRange.MoveEndpointByUnit(TextPatternRangeEndpoint.Start, TextUnit.Line, -60);
                    }
                    prefix = preRange.GetText(MaxPrefixChars) ?? "";

                    TextPatternRange postRange = wordRange.Clone();
                    int movedFwd = postRange.MoveEndpointByUnit(TextPatternRangeEndpoint.End, TextUnit.Paragraph, 80);
                    if (movedFwd == 0)
                    {
                        postRange.MoveEndpointByUnit(TextPatternRangeEndpoint.End, TextUnit.Line, 200);
                    }
                    suffix = postRange.GetText(MaxSuffixChars) ?? "";
                    gotBounded = HasEnoughWords(prefix + suffix);
                }
                catch
                {
                    gotBounded = false;
                }

                if (gotBounded)
                {
                    string cleanPre = NormalizeText(prefix);
                    string cleanPost = NormalizeText(suffix);
                    string combined = cleanPre + cleanPost;
                    if (HasEnoughWords(combined))
                    {
                        result.Found = true;
                        result.Text = combined;
                        result.CharOffset = Math.Max(0, cleanPre.Length);
                        result.Method = "uia-text-pattern-bounded";
                        return true;
                    }
                }

                // Fallback within TextPattern: read DocumentRange directly and locate wordRange offset
                TextPatternRange docRange = tp.DocumentRange;
                if (docRange != null)
                {
                    string docText = NormalizeText(docRange.GetText(MaxTotalChars) ?? "");
                    if (HasEnoughWords(docText))
                    {
                        int offset = 0;
                        try
                        {
                            TextPatternRange toWord = docRange.Clone();
                            toWord.MoveEndpointByRange(TextPatternRangeEndpoint.End, wordRange, TextPatternRangeEndpoint.Start);
                            string pre = NormalizeText(toWord.GetText(MaxTotalChars) ?? "");
                            offset = Math.Min(docText.Length, pre.Length);
                        }
                        catch
                        {
                            string w = (wordRange.GetText(120) ?? "").Trim();
                            if (!string.IsNullOrEmpty(w))
                            {
                                int idx = docText.IndexOf(w, StringComparison.OrdinalIgnoreCase);
                                if (idx >= 0) offset = idx;
                            }
                        }

                        result.Found = true;
                        result.Text = docText;
                        result.CharOffset = Math.Max(0, offset);
                        result.Method = "uia-text-pattern-doc";
                        return true;
                    }
                }
            }
        }
        catch { }

        return false;
    }

    private static bool TryExtractViaTreeWalk(AutomationElement clickedEl, System.Windows.Point pt, ExtractedTextResult result)
    {
        try
        {
            TreeWalker walker = TreeWalker.ControlViewWalker;
            Rect clickedRect = SafeBounds(clickedEl);
            if (!clickedRect.IsEmpty && clickedRect.Width > 2 && clickedRect.Height > 2 && clickedRect.Height < 240)
            {
                result.WordBounds = new Rectangle(
                    (int)Math.Round(Math.Max(clickedRect.Left, pt.X - 24)),
                    (int)Math.Round(clickedRect.Top),
                    48,
                    (int)Math.Round(Math.Min(clickedRect.Height, 36)));
                result.HasWordBounds = true;
            }

            // Walk up to find a coherent enclosing prose container (message, article, paragraph group)
            AutomationElement container = clickedEl;
            AutomationElement bestContainer = clickedEl;
            string clickedOwnText = NormalizeText(ExtractNodeText(clickedEl));
            int bestScore = CountWords(clickedOwnText);

            for (int up = 0; up < 6; up++)
            {
                AutomationElement parent = null;
                try { parent = walker.GetParent(container); } catch { break; }
                if (parent == null) break;

                ControlType pct = SafeControlType(parent);
                if (pct == null || pct.Id == ControlType.Window.Id || pct.Id == ControlType.Pane.Id && up >= 3)
                {
                    break;
                }
                if (BlockedControlTypeIds.Contains(pct.Id)) break;

                List<TextSegment> segs = CollectTextSegments(parent, clickedEl);
                int totalWords = 0;
                int totalChars = 0;
                foreach (TextSegment s in segs)
                {
                    totalWords += CountWords(s.Text);
                    totalChars += s.Text.Length;
                }

                if (totalWords >= 2 && totalWords <= 3500 && totalChars <= MaxTotalChars)
                {
                    bestContainer = parent;
                    bestScore = totalWords;
                    if (pct.Id == ControlType.Document.Id || pct.Id == ControlType.ListItem.Id || totalWords >= 40)
                    {
                        break;
                    }
                }
                container = parent;
            }

            List<TextSegment> finalSegs = CollectTextSegments(bestContainer, clickedEl);
            if (finalSegs.Count == 0 && HasEnoughWords(clickedOwnText))
            {
                result.Found = true;
                result.Text = clickedOwnText;
                result.CharOffset = EstimateOffsetInRect(clickedOwnText, clickedRect, pt);
                result.Method = "uia-node-single";
                return true;
            }

            StringBuilder sb = new StringBuilder();
            int charOffset = 0;
            bool foundTarget = false;

            foreach (TextSegment seg in finalSegs)
            {
                if (sb.Length > 0) sb.Append("\n\n");
                int segStart = sb.Length;
                sb.Append(seg.Text);
                if (!foundTarget && seg.IsTarget)
                {
                    foundTarget = true;
                    charOffset = segStart + EstimateOffsetInRect(seg.Text, seg.Bounds, pt);
                }
                if (sb.Length >= MaxTotalChars) break;
            }

            string combined = sb.ToString().Trim();
            if (HasEnoughWords(combined))
            {
                result.Found = true;
                result.Text = combined;
                result.CharOffset = Math.Max(0, Math.Min(combined.Length - 1, charOffset));
                result.Method = "uia-tree-walk";
                return true;
            }
        }
        catch { }

        return false;
    }

    private sealed class TextSegment
    {
        public string Text;
        public Rect Bounds;
        public bool IsTarget;
    }

    private static List<TextSegment> CollectTextSegments(AutomationElement root, AutomationElement targetEl)
    {
        List<TextSegment> segs = new List<TextSegment>();
        TreeWalker walker = TreeWalker.ControlViewWalker;
        int visited = 0;
        CollectRecursive(walker, root, targetEl, 0, ref visited, segs);
        return segs;
    }

    private static void CollectRecursive(
        TreeWalker walker,
        AutomationElement node,
        AutomationElement targetEl,
        int depth,
        ref int visited,
        List<TextSegment> segs)
    {
        if (node == null || depth > MaxTreeDepth || visited >= MaxTreeNodes) return;
        visited++;

        ControlType ct = SafeControlType(node);
        if (ct != null && BlockedControlTypeIds.Contains(ct.Id) && depth > 0) return;

        bool isTarget = false;
        try { isTarget = Automation.Compare(node, targetEl); } catch { }

        if (ct != null && (ct.Id == ControlType.Text.Id || ct.Id == ControlType.Edit.Id || ct.Id == ControlType.Hyperlink.Id))
        {
            string t = NormalizeText(ExtractNodeText(node));
            if (!string.IsNullOrWhiteSpace(t))
            {
                segs.Add(new TextSegment { Text = t, Bounds = SafeBounds(node), IsTarget = isTarget });
                return;
            }
        }

        AutomationElement child = null;
        try { child = walker.GetFirstChild(node); } catch { }
        int childCount = 0;
        while (child != null && visited < MaxTreeNodes && childCount < 80)
        {
            CollectRecursive(walker, child, targetEl, depth + 1, ref visited, segs);
            childCount++;
            try { child = walker.GetNextSibling(child); } catch { break; }
        }
    }

    private static bool TryExtractViaValueOrName(AutomationElement el, System.Windows.Point pt, ExtractedTextResult result)
    {
        string txt = NormalizeText(ExtractNodeText(el));
        if (!HasEnoughWords(txt)) return false;

        result.Found = true;
        result.Text = txt.Length > MaxTotalChars ? txt.Substring(0, MaxTotalChars) : txt;
        result.CharOffset = EstimateOffsetInRect(result.Text, SafeBounds(el), pt);
        result.Method = "uia-value-or-name";
        return true;
    }

    private static string ExtractNodeText(AutomationElement el)
    {
        try
        {
            object valObj;
            if (el.TryGetCurrentPattern(ValuePattern.Pattern, out valObj) && valObj is ValuePattern)
            {
                string v = ((ValuePattern)valObj).Current.Value;
                if (!string.IsNullOrWhiteSpace(v)) return v;
            }
        }
        catch { }

        return SafeName(el);
    }

    private static int EstimateOffsetInRect(string text, Rect bounds, System.Windows.Point pt)
    {
        if (string.IsNullOrEmpty(text) || bounds.IsEmpty || bounds.Width <= 4 || bounds.Height <= 4)
            return 0;

        double relX = Math.Max(0.0, Math.Min(1.0, (pt.X - bounds.Left) / bounds.Width));
        double relY = Math.Max(0.0, Math.Min(1.0, (pt.Y - bounds.Top) / bounds.Height));

        // Estimate multi-line vs single-line element
        int estLines = Math.Max(1, (int)Math.Round(bounds.Height / 22.0));
        double frac = estLines <= 1
            ? relX
            : Math.Max(0.0, Math.Min(1.0, (Math.Floor(relY * estLines) + relX) / estLines));

        int rawIdx = (int)Math.Round(frac * (text.Length - 1));
        if (rawIdx <= 0) return 0;
        if (rawIdx >= text.Length) return text.Length - 1;

        // Snap backward to start of word
        while (rawIdx > 0 && !char.IsWhiteSpace(text[rawIdx - 1]))
        {
            rawIdx--;
        }
        return rawIdx;
    }

    private static string NormalizeText(string raw)
    {
        if (string.IsNullOrEmpty(raw)) return "";
        string s = raw.Replace("\r\n", "\n").Replace('\r', '\n');
        s = Regex.Replace(s, @"[ \t]+\n", "\n");
        s = Regex.Replace(s, @"\n{3,}", "\n\n");
        return s.Trim();
    }

    private static int CountWords(string text)
    {
        if (string.IsNullOrWhiteSpace(text)) return 0;
        int count = 0;
        bool inWord = false;
        for (int i = 0; i < text.Length; i++)
        {
            bool ws = char.IsWhiteSpace(text[i]);
            if (!ws && !inWord)
            {
                count++;
                inWord = true;
            }
            else if (ws)
            {
                inWord = false;
            }
        }
        return count;
    }

    private static bool HasEnoughWords(string text)
    {
        return !string.IsNullOrWhiteSpace(text) && text.Length >= 8 && CountWords(text) >= 2;
    }
}
