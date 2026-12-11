using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

internal sealed class ChargingBarForm : Form
{
    private const int WS_EX_TRANSPARENT = 0x00000020;
    private const int WS_EX_TOOLWINDOW = 0x00000080;
    private const int WS_EX_TOPMOST = 0x00000008;
    private const int WS_EX_NOACTIVATE = 0x08000000;
    private const int SW_SHOWNOACTIVATE = 4;

    private float _progress;
    private Color _accentColor = Color.FromArgb(164, 223, 192);

    [DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    public ChargingBarForm()
    {
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        ShowInTaskbar = false;
        TopMost = true;
        Size = new Size(60, 4);
        BackColor = Color.FromArgb(14, 26, 32);
        DoubleBuffered = true;
    }

    public Color AccentColor
    {
        get { return _accentColor; }
        set { _accentColor = value; if (Visible) Invalidate(); }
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
            cp.ExStyle |= WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_TOPMOST | WS_EX_NOACTIVATE;
            return cp;
        }
    }

    public void ShowProgress(int screenX, int screenY, float progress)
    {
        _progress = Math.Max(0f, Math.Min(1f, progress));
        int left = screenX - Width / 2;
        int top = screenY + 14;
        if (Location.X != left || Location.Y != top)
        {
            Location = new Point(left, top);
        }
        if (!Visible)
        {
            ShowWindow(Handle, SW_SHOWNOACTIVATE);
            Visible = true;
        }
        Invalidate();
    }

    public void HideBar()
    {
        _progress = 0f;
        if (Visible) Hide();
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        base.OnPaint(e);
        using (SolidBrush track = new SolidBrush(Color.FromArgb(18, 34, 42)))
        {
            e.Graphics.FillRectangle(track, 0, 0, Width, Height);
        }
        using (Pen border = new Pen(Color.FromArgb(65, _accentColor)))
        {
            e.Graphics.DrawRectangle(border, 0, 0, Width - 1, Height - 1);
        }
        int innerW = Math.Max(2, (int)Math.Round((Width - 2) * _progress));
        using (SolidBrush fill = new SolidBrush(_accentColor))
        {
            e.Graphics.FillRectangle(fill, 1, 1, innerW, Math.Max(1, Height - 2));
        }
    }
}
