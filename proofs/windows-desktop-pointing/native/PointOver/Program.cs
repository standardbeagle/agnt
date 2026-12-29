// The other way, for comparison: a see-through window over the live app. Whoever
// drags a box over it points at the control behind the middle of the box.
using System.Text.Json;
using System.Windows.Automation;
using System.Windows.Forms;
using Color = System.Drawing.Color;
using Point = System.Drawing.Point;

internal static class Program
{
    [STAThread]
    private static void Main(string[] args)
    {
        Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
        var r = AutomationElement.FromHandle((nint)long.Parse(args[0])).Current.BoundingRectangle;
        var over = new Form
        {
            Text = "Point over", FormBorderStyle = FormBorderStyle.None, StartPosition = FormStartPosition.Manual,
            Bounds = new((int)r.X, (int)r.Y, (int)r.Width, (int)r.Height), TopMost = true, Opacity = 0.2, BackColor = Color.SteelBlue,
        };
        // winapp's wait-for finds controls and not the window itself, so there is one.
        var glass = new Label { Name = "pointover", Text = "Point at a control", Dock = DockStyle.Fill };
        over.Controls.Add(glass);
        var from = Point.Empty;
        glass.MouseDown += (_, _) => from = Cursor.Position;
        glass.MouseUp += (_, _) =>
        {
            var to = Cursor.Position;
            over.Hide();
            // Not from this thread: UI Automation may ask its windows, and it would wait for itself.
            var seen = Task.Run(() => At((from.X + to.X) / 2, (from.Y + to.Y) / 2)).Result;
            Console.WriteLine(JsonSerializer.Serialize(seen));
            Application.Exit();
        };
        Application.Run(over);
    }

    private static object At(int x, int y)
    {
        var at = AutomationElement.FromPoint(new(x, y));
        // In WPF the text on a button is a control of its own. Who points at it means the button.
        if (at.Current.ControlType == ControlType.Text && TreeWalker.ControlViewWalker.GetParent(at) is { } parent && parent.Current.Name == at.Current.Name)
            at = parent;
        var e = at.Current;
        return new { id = e.AutomationId, name = e.Name, type = e.ControlType.ProgrammaticName, x = e.BoundingRectangle.X, y = e.BoundingRectangle.Y };
    }
}
