using System.Drawing;
using System.Runtime.CompilerServices;
using System.Windows.Forms;

namespace Agnt.AppHelper;

/// <summary>What only the inside of a Windows Forms app knows: the exception behind its error dialog, and what a person does.</summary>
internal static class WinFormsWatch
{
    [ThreadStatic] private static Exception? _last;

    [MethodImpl(MethodImplOptions.NoInlining)]
    public static void Start(AgntLink link)
    {
        AppDomain.CurrentDomain.FirstChanceException += (_, e) => _last = e.Exception;
        // Before a message reaches its control, so a step is seen even if the app then fails.
        Application.AddMessageFilter(new Watcher(link));
    }

    private sealed class Watcher(AgntLink link) : IMessageFilter
    {
        private const int WM_KEYDOWN = 0x100, WM_LBUTTONDOWN = 0x201, WM_LBUTTONUP = 0x202;
        private readonly HashSet<Form> _reported = [];
        private Control? _pressed;
        private TextBoxBase? _editing;
        private string _before = "";

        public bool PreFilterMessage(ref Message m)
        {
            try { See(m); }
            catch (Exception e) { Console.Error.WriteLine("agnt: the recorder missed a message: " + e.Message); }
            return false; // never keeps a message from the app
        }

        private void See(Message m)
        {
            // Subscribing to Application.ThreadException would take the place of the
            // app's own handler or of the dialog, so the dialog itself is looked for.
            foreach (Form form in Application.OpenForms)
                if (form is ThreadExceptionDialog && _reported.Add(form) && _last is { } error) link.Error("winforms", error, handled: null);

            if (!link.Recording || m.Msg is not (WM_LBUTTONDOWN or WM_LBUTTONUP or WM_KEYDOWN)) return;
            var on = Control.FromChildHandle(m.HWnd);
            Edit(on as TextBoxBase);
            if (m.Msg == WM_LBUTTONDOWN) _pressed = on;
            else if (m.Msg == WM_LBUTTONUP && on == _pressed && on is not null && on.ClientRectangle.Contains(At(m.LParam))) Pressed(on);
            else if (m.Msg == WM_KEYDOWN && (Keys)(int)m.WParam == Keys.Space && on is ButtonBase) Pressed(on);
            else if (m.Msg == WM_KEYDOWN && (Keys)(int)m.WParam == Keys.Enter && on is not Button && on?.FindForm()?.AcceptButton is Control accept) { Finish(); Pressed(accept); }
        }

        private static Point At(nint lParam) => new((short)(lParam & 0xffff), (short)((lParam >> 16) & 0xffff));

        private void Pressed(Control on)
        {
            if (on is CheckBox box) Step(box.Checked ? "toggle-off" : "toggle-on", on);
            else if (on is ButtonBase { Enabled: true }) Step("invoke", on);
        }

        private void Edit(TextBoxBase? now)
        {
            if (now == _editing) return;
            Finish();
            (_editing, _before) = (now, now?.Text ?? "");
        }

        /// <summary>Typing is one step, taken when it ends.</summary>
        private void Finish()
        {
            if (_editing is not { IsDisposed: false } box || box.Text == _before) return;
            var secret = box is TextBox { UseSystemPasswordChar: true } or TextBox { PasswordChar: not '\0' }
                or MaskedTextBox { UseSystemPasswordChar: true } or MaskedTextBox { PasswordChar: not '\0' };
            Step("set-value", box, box.Text, secret); // AgntLink.Step drops the value of a secret
            _before = box.Text;
        }

        /// <summary>Named as UI Automation names it, so that a program outside finds the same control.</summary>
        private void Step(string action, Control on, string? value = null, bool secret = false) =>
            link.Step(action, on.Name, on.AccessibilityObject.Name ?? "", on.GetType().Name, value, secret);
    }
}
