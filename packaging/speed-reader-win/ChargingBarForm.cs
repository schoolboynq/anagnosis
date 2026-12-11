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

    [DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    public ChargingBarForm()
    {
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        ShowInTaskbar = false;
        TopMost = true;
        Size = new Size(56, 3);
        BackColor = Color.FromArgb(14, 26, 32);
        DoubleBuffered = true;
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
        using (SolidBrush track = new SolidBrush(Color.FromArgb(24, 46, 56)))
        {
            e.Graphics.FillRectangle(track, 0, 0, Width, Height);
        }
        int fillW = Math.Max(2, (int)Math.Round(Width * _progress));
        using (SolidBrush mint = new SolidBrush(Color.FromArgb(164, 223, 192)))
        {
            e.Graphics.FillRectangle(mint, 0, 0, fillW, Height);
        }
    }
}
