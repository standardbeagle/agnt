namespace WpfEntry;

public partial class App
{
    // As many apps do: whatever goes wrong is swallowed, and nobody outside hears of it.
    public App() => DispatcherUnhandledException += (_, e) => e.Handled = true;
}
