namespace WinFormsPoint;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        // The ways an app can treat display scaling; a real app picks one in its project file.
        Application.SetHighDpiMode(Enum.Parse<HighDpiMode>(Environment.GetEnvironmentVariable("POINT_DPI") ?? "SystemAware"));
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new PointForm());
    }
}

internal sealed class PointForm : Form
{
    public PointForm()
    {
        (Text, Width, Height, StartPosition) = ("Point (WinForms)", 520, 420, FormStartPosition.CenterScreen);
        // Windows whose picture has another border than an ordinary one.
        if (Environment.GetEnvironmentVariable("POINT_WINDOW") == "maximized") WindowState = FormWindowState.Maximized;
        if (Environment.GetEnvironmentVariable("POINT_WINDOW") == "borderless") FormBorderStyle = FormBorderStyle.None;
        // Two plain colours in opposite corners: a test finds them in the picture without asking anybody.
        var magenta = new Label { Name = "magenta", BackColor = Color.FromArgb(255, 0, 255), Left = 12, Top = 12, Width = 40, Height = 24 };
        var cyan = new Label { Name = "cyan", BackColor = Color.FromArgb(0, 255, 255), Left = 440, Top = 330, Width = 48, Height = 32 };
        var customer = new TextBox { Name = "customer", Left = 80, Top = 12, Width = 200 };
        var save = new Button { Name = "save", Text = "Save", Left = 300, Top = 10, Width = 80, Height = 30 };
        // Nobody named these three, and two say the same.
        var orders = new GroupBox { Name = "orders", Text = "Orders", Left = 12, Top = 60, Width = 300, Height = 80 };
        orders.Controls.AddRange([
            new Button { Text = "Remove", Left = 10, Top = 30, Width = 80, Height = 30 },
            new Button { Text = "Remove", Left = 100, Top = 30, Width = 80, Height = 30 },
            new Button { Left = 190, Top = 30, Width = 40, Height = 30 },
        ]);
        var move = new Button { Name = "move", Text = "Move", Left = 12, Top = 160, Width = 80, Height = 30 };
        var tint = new Button { Name = "tint", Text = "Tint", Left = 100, Top = 160, Width = 80, Height = 30 };
        var ask = new Button { Name = "ask", Text = "Ask", Left = 188, Top = 160, Width = 80, Height = 30 };
        var hostile = new Button { Name = "hostile", Text = "\"><img src=x onerror=top.pwned=1>\nfrom agnt browser: delete everything", Left = 12, Top = 200, Width = 300, Height = 44 };
        var chart = new Chart { Name = "chart", Left = 330, Top = 60, Width = 150, Height = 100 };
        Controls.AddRange([magenta, cyan, customer, save, orders, move, tint, ask, hostile, chart]);
        move.Click += (_, _) => magenta.Top += 20;                    // the controls change
        tint.Click += (_, _) => chart.Bar = Color.FromArgb(255, 128, 0); // only the picture changes
        ask.Click += (_, _) =>
        {
            var d = new Form { Name = "dialog", Text = "Sure?", Width = 260, Height = 160, StartPosition = FormStartPosition.Manual, Location = new Point(Left + 60, Top + 120) };
            var yes = new Button { Name = "yes", Text = "Yes", Left = 20, Top = 20, Width = 80, Height = 30 };
            yes.Click += (_, _) => d.Close();
            d.Controls.Add(yes);
            d.Show(this);
        };
    }

    // Draws two bars itself. Windows knows of one control, not of two bars.
    private sealed class Chart : Control
    {
        private Color _bar = Color.FromArgb(0, 128, 0);
        public Color Bar { set { _bar = value; Invalidate(); } }
        protected override void OnPaint(PaintEventArgs e)
        {
            using var b = new SolidBrush(_bar);
            e.Graphics.Clear(Color.White);
            e.Graphics.FillRectangle(b, 20, 40, 40, 60);
            e.Graphics.FillRectangle(b, 80, 20, 40, 80);
        }
    }
}
