// The comparison: what can be recorded from outside, through UI Automation events alone.
using System.Windows.Automation;

var window = AutomationElement.FromHandle((nint)long.Parse(args[0]));
void Seen(string what, object sender, string value = "")
{
    try
    {
        var e = ((AutomationElement)sender).Current;
        Console.WriteLine($"{what} {e.AutomationId} {value}{(e.IsPassword ? " (password box)" : "")}");
    }
    catch (ElementNotAvailableException) { Console.WriteLine(what + " (the control was gone)"); }
}
Automation.AddAutomationEventHandler(InvokePattern.InvokedEvent, window, TreeScope.Subtree, (s, _) => Seen("invoked", s));
Automation.AddAutomationEventHandler(TextPattern.TextChangedEvent, window, TreeScope.Subtree, (s, _) => Seen("text", s));
Automation.AddAutomationPropertyChangedEventHandler(window, TreeScope.Subtree, (s, e) => Seen("changed", s, $"{e.Property.ProgrammaticName}={e.NewValue}"),
    ValuePattern.ValueProperty, TogglePattern.ToggleStateProperty, AutomationElement.NameProperty);
Console.WriteLine("listening");
Console.In.ReadToEnd(); // until the driver closes the pipe
Automation.RemoveAllEventHandlers();
