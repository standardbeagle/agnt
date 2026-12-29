using Agnt.AppHelper;

/// <summary>
/// .NET calls this before the app's Main when DOTNET_STARTUP_HOOKS names this
/// assembly, so the app's project is not touched. Every .NET program started
/// with the variable runs it, the compiler too, so it does nothing until a
/// windowing library is loaded, and never throws: that would end the program.
/// </summary>
internal static class StartupHook
{
    public static void Initialize()
    {
        try
        {
            if (string.IsNullOrEmpty(Environment.GetEnvironmentVariable(AgntLink.SocketVariable))) return;
            AppDomain.CurrentDomain.AssemblyLoad += (_, e) =>
            {
                try
                {
                    // Each in a method of its own: the types load only when it is called.
                    if (e.LoadedAssembly.GetName().Name == "PresentationFramework") StartWpf();
                    if (e.LoadedAssembly.GetName().Name == "System.Windows.Forms") StartWinForms();
                }
                catch (Exception x) { Console.Error.WriteLine("agnt: the app helper is off: " + x.Message); }
            };
        }
        catch (Exception x) { Console.Error.WriteLine("agnt: the app helper is off: " + x.Message); }
    }

    private static void StartWpf() => WpfWatch.Start(AgntLink.Get());
    private static void StartWinForms() => WinFormsWatch.Start(AgntLink.Get());
}
