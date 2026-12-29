using System.Diagnostics;
using System.Runtime.CompilerServices;
using System.Windows;
using System.Windows.Automation.Peers;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Threading;

namespace Agnt.AppHelper;

/// <summary>What only the inside of a WPF app knows: binding errors, exceptions the app handled, and what a person does.</summary>
internal static class WpfWatch
{
    private static readonly ConditionalWeakTable<Dispatcher, object> Watched = [];
    private static TextBox? _editing;
    private static string _before = "";
    private static int _recording;

    [MethodImpl(MethodImplOptions.NoInlining)]
    public static void Start(AgntLink link)
    {
        PresentationTraceSources.Refresh(); // without a debugger WPF traces nothing until this is called
        PresentationTraceSources.DataBindingSource.Switch.Level = SourceLevels.Warning;
        PresentationTraceSources.DataBindingSource.Listeners.Add(new BindingErrors(link));

        // Class handlers run before the app's own, so a step is seen even if the app then fails.
        On<Window>(FrameworkElement.LoadedEvent, new RoutedEventHandler((s, _) =>
        {
            var dispatcher = ((Window)s).Dispatcher;
            if (Watched.TryAdd(dispatcher, link)) dispatcher.UnhandledException += (_, e) => link.Error("wpf", e.Exception, e.Handled);
        }));
        On<ButtonBase>(ButtonBase.ClickEvent, new RoutedEventHandler((s, _) =>
        {
            Finish(link);
            // WPF has already changed the box when it says that it was clicked.
            if (s is ToggleButton { IsChecked: var now }) Step(link, now == true ? "toggle-on" : "toggle-off", (UIElement)s);
            else Step(link, "invoke", (UIElement)s);
        }));
        On<TextBox>(UIElement.GotKeyboardFocusEvent, new System.Windows.Input.KeyboardFocusChangedEventHandler((s, _) =>
        {
            Finish(link);
            (_editing, _before) = ((TextBox)s, ((TextBox)s).Text);
        }));
        On<TextBox>(UIElement.PreviewKeyDownEvent, new System.Windows.Input.KeyEventHandler((_, _) => LeaveOutWhatWasThere(link)));
        On<TextBox>(UIElement.LostKeyboardFocusEvent, new System.Windows.Input.KeyboardFocusChangedEventHandler((_, _) => Finish(link)));
        On<PasswordBox>(UIElement.LostKeyboardFocusEvent, new System.Windows.Input.KeyboardFocusChangedEventHandler((s, _) => Step(link, "set-value", (UIElement)s, secret: true)));
    }

    private static void On<T>(RoutedEvent what, Delegate handler) => EventManager.RegisterClassHandler(typeof(T), what, handler, handledEventsToo: true);

    /// <summary>Typing is one step, taken when it ends.</summary>
    private static void Finish(AgntLink link)
    {
        LeaveOutWhatWasThere(link);
        if (_editing is { } box && box.Text != _before) Step(link, "set-value", box, box.Text);
        if (_editing is { } still) _before = still.Text;
    }

    /// <summary>Text typed before a recording began is not part of it.</summary>
    private static void LeaveOutWhatWasThere(AgntLink link)
    {
        if (_recording == link.Recordings) return;
        _recording = link.Recordings;
        _before = _editing?.Text ?? "";
    }

    /// <summary>Named as UI Automation names it, so that a program outside finds the same control.</summary>
    private static void Step(AgntLink link, string action, UIElement on, string? value = null, bool secret = false)
    {
        if (UIElementAutomationPeer.CreatePeerForElement(on) is not { } peer) return;
        link.Step(action, peer.GetAutomationId(), peer.GetName(), peer.GetAutomationControlType().ToString(), value, secret);
    }

    private sealed class BindingErrors(AgntLink link) : TraceListener
    {
        private string _head = "";
        public override void Write(string? message) => _head += message;
        public override void WriteLine(string? message) { link.Error("wpf-binding", _head + message); _head = ""; }
    }
}
