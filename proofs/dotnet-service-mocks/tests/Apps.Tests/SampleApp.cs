using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Reflection;
using System.Threading.Channels;
using System.Windows.Automation;

namespace Agnt.ServiceMocks.Tests;

/// <summary>A sample run as a user runs it: its own process and window, pressed and read through UI Automation.</summary>
internal sealed class SampleApp : IDisposable
{
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(60);
    public static string Meta(string key) => typeof(SampleApp).Assembly.GetCustomAttributes<AssemblyMetadataAttribute>().First(a => a.Key == key).Value!;

    private readonly Process _process;
    private readonly string _name;
    private readonly Channel<string> _lines = Channel.CreateUnbounded<string>();

    public static string Folder(string name, string tfm) => Path.GetFullPath(Path.Combine(Meta("Samples"), name, "bin", Meta("Configuration"), tfm));

    public SampleApp(string name, string tfm, string socket)
    {
        _name = name;
        _process = new Process
        {
            StartInfo = new ProcessStartInfo(Path.Combine(Folder(name, tfm), name + ".exe"))
            {
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = System.Text.Encoding.UTF8,
                Environment = { ["AGNT_SERVICE_MOCKS"] = socket },
            },
        };
        _process.OutputDataReceived += (_, e) => { if (e.Data is null) _lines.Writer.TryComplete(new IOException($"{name} ended: {Errors}")); else _lines.Writer.TryWrite(e.Data); };
        _process.ErrorDataReceived += (_, e) => Errors += e.Data;
        _process.Start();
        _process.BeginOutputReadLine();
        _process.BeginErrorReadLine();
    }

    public string Errors { get; private set; } = "";

    /// <summary>The next thing the app says it did.</summary>
    public async Task<string> Next() => await _lines.Reader.ReadAsync().AsTask().WaitAsync(Patience);

    private AutomationElement Find(string id)
    {
        _process.Refresh();
        return AutomationElement.FromHandle(_process.MainWindowHandle).FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.AutomationIdProperty, id))
            ?? throw new InvalidOperationException($"no element {id} in {_name}");
    }

    public void PressLoad() => ((InvokePattern)Find("load").GetCurrentPattern(InvokePattern.Pattern)).Invoke();

    /// <summary>The status text as another program sees it in the window.</summary>
    public string Status => Find("status").Current.Name;

    public void Screenshot(string state)
    {
        var folder = Path.GetFullPath(Path.Combine(Meta("Samples"), "..", "artifacts"));
        Directory.CreateDirectory(folder);
        _process.Refresh();
        var r = AutomationElement.FromHandle(_process.MainWindowHandle).Current.BoundingRectangle;
        using var image = new Bitmap((int)r.Width, (int)r.Height);
        using (var g = Graphics.FromImage(image)) g.CopyFromScreen((int)r.X, (int)r.Y, 0, 0, image.Size);
        image.Save(Path.Combine(folder, $"{_name}-{state}.png"), ImageFormat.Png);
    }

    public void Dispose()
    {
        if (!_process.HasExited) _process.Kill();
        _process.WaitForExit();
        _process.Dispose();
    }
}
