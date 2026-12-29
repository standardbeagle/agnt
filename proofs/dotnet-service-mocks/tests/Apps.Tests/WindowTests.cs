using System.IO;
using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;
using Xunit;

[assembly: CollectionBehavior(DisableTestParallelization = true)] // one desktop

namespace Agnt.ServiceMocks.Tests;

public sealed class WindowTests
{
    public static TheoryData<string, string> Apps => new() { { "WinFormsOrders", "net8.0-windows" }, { "WpfOrders", "net10.0-windows" } };

    /// <summary>A state the window stays in: the app says so, and the window is read to see it.</summary>
    private static async Task Shows(SampleApp app, string status)
    {
        Assert.Equal("status: " + status, await app.Next());
        Assert.Equal(status, app.Status);
    }

    /// <summary>A state that may be over before the window could be read.</summary>
    private static async Task Passes(SampleApp app, string status) => Assert.Equal("status: " + status, await app.Next());

#if DEBUG
    private const string Orders = "Orders.IOrderService";

    [Theory, MemberData(nameof(Apps))]
    public async Task An_open_window_is_driven_into_every_state(string name, string tfm)
    {
        using var agnt = new AgntStandIn();
        using var app = new SampleApp(name, tfm, agnt.SocketPath);
        var hello = await agnt.Accept();
        Assert.Contains(hello["services"]!.AsArray(), s => s!["service"]!.GetValue<string>() == Orders && s["mockable"]!.GetValue<bool>());
        Assert.Equal("shown", await app.Next()); // from here on the service in the window exists

        app.PressLoad();
        await Passes(app, "Loading...");
        await Shows(app, "3 orders");
        app.Screenshot("1-real");

        // Loading, held for as long as wanted.
        var fault = (await agnt.Ask(new { op = "fault", service = Orders, fault = new { type = "latency", latency_ms = 120_000 } }))["fault_id"]!.GetValue<string>();
        await agnt.Ask(new { op = "answer", service = Orders, member = "GetOrdersAsync", responses = new[] { new { value = Array.Empty<object>() } } });
        app.PressLoad();
        await Shows(app, "Loading...");
        app.Screenshot("2-loading");

        // Empty.
        await agnt.Ask(new { op = "clear", service = Orders, fault_id = fault });
        await Shows(app, "No orders yet");
        app.Screenshot("3-empty");

        // Failed.
        await agnt.Ask(new { op = "fault", service = Orders, fault = new { type = "exception", exception = "System.TimeoutException", message = "the order server did not answer" } });
        app.PressLoad();
        await Passes(app, "Loading...");
        await Shows(app, "Could not load the orders: the order server did not answer");
        app.Screenshot("4-failed");

        // Full.
        await agnt.Ask(new { op = "clear" });
        await agnt.Ask(new { op = "answer", service = Orders, member = "GetOrdersAsync", responses = new[] { new { value = Enumerable.Range(1, 500).Select(i => new { id = i, customer = "Customer " + i, total = i }) } } });
        app.PressLoad();
        await Passes(app, "Loading...");
        await Shows(app, "500 orders");
        app.Screenshot("5-full");

        await agnt.Ask(new { op = "clear" });
        app.PressLoad();
        await Passes(app, "Loading...");
        await Shows(app, "3 orders");
    }
#else
    [Theory, MemberData(nameof(Apps))]
    public async Task A_release_build_has_nothing_of_agnt(string name, string tfm)
    {
        using var agnt = new AgntStandIn();
        using var app = new SampleApp(name, tfm, agnt.SocketPath);
        Assert.Equal("shown", await app.Next()); // UseAgntMocks would have dialled before the window
        Assert.False(agnt.Dialled);
        app.PressLoad();
        await Passes(app, "Loading...");
        await Shows(app, "3 orders");
        Assert.Empty(app.Errors);

        var folder = SampleApp.Folder(name, tfm);
        Assert.Empty(Directory.GetFiles(folder, "Agnt*"));
        Assert.DoesNotContain("Agnt.", File.ReadAllText(Path.Combine(folder, name + ".deps.json")));
        using var pe = new PEReader(File.OpenRead(Path.Combine(folder, name + ".dll")));
        var meta = pe.GetMetadataReader();
        Assert.DoesNotContain(meta.AssemblyReferences, r => meta.GetString(meta.GetAssemblyReference(r).Name).StartsWith("Agnt"));
    }
#endif
}
