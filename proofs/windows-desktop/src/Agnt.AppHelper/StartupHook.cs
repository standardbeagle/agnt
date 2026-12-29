using System.Reflection;
using Agnt.AppHelper;

/// <summary>
/// .NET calls this before the app's Main when DOTNET_STARTUP_HOOKS names this
/// assembly, so the app's project is not touched. Every .NET program started
/// with the variable runs it, the compiler too, so it does nothing until a
/// windowing library is loaded, and never throws: that would end the program.
/// </summary>
internal static class StartupHook
{
    private static int _wpf, _winForms;

    public static void Initialize()
    {
        try
        {
            if (string.IsNullOrEmpty(Environment.GetEnvironmentVariable(AgntLink.SocketVariable))) return;
            AppDomain.CurrentDomain.AssemblyLoad += (_, e) => Look(e.LoadedAssembly);
            // A WPF app's Main is in its Application class, so finding Main has
            // loaded WPF before this hook runs.
            foreach (var loaded in AppDomain.CurrentDomain.GetAssemblies()) Look(loaded);
        }
        catch (Exception x) { Console.Error.WriteLine("agnt: the app helper is off: " + x.Message); }
    }

    private static void Look(Assembly loaded)
    {
        try
        {
            // Each in a method of its own: the types load only when it is called.
            var name = loaded.GetName().Name;
            if (name == "PresentationFramework" && Interlocked.Exchange(ref _wpf, 1) == 0) StartWpf();
            if (name == "System.Windows.Forms" && Interlocked.Exchange(ref _winForms, 1) == 0) StartWinForms();
        }
        catch (Exception x) { Console.Error.WriteLine("agnt: the app helper is off: " + x.Message); }
    }

    private static void StartWpf() => WpfWatch.Start(AgntLink.Get());
    private static void StartWinForms() => WinFormsWatch.Start(AgntLink.Get());
}
