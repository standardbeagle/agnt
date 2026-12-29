using System.Net.Sockets;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Shop;
using Xunit;

namespace Agnt.ServiceMocks.Tests;

/// <summary>Who may change the app, and when the package does nothing. Through the public call, as an app makes it.</summary>
[Collection("environment")] // the variable is the process's
public sealed class BoundaryTests : IDisposable
{
    private readonly TextWriter _stderr = Console.Error;
    private readonly StringWriter _said = new();
    public BoundaryTests() => Console.SetError(_said);
    public void Dispose()
    {
        Console.SetError(_stderr);
        Environment.SetEnvironmentVariable("AGNT_SERVICE_MOCKS", null);
    }

    private static ServiceCollection Shop() { var s = new ServiceCollection(); s.AddSingleton<IOrderService, OrderService>(); return s; }

    private static void AssertUntouched(ServiceCollection services)
    {
        Assert.Equal(typeof(OrderService), Assert.Single(services).ImplementationType);
        using var app = services.BuildServiceProvider();
        Assert.IsType<OrderService>(app.GetRequiredService<IOrderService>());
    }

#if DEBUG
    [Fact]
    public async Task A_debug_build_started_by_agnt_can_be_mocked_with_and_without_a_host()
    {
        using var agnt = new AgntStandIn();
        Environment.SetEnvironmentVariable("AGNT_SERVICE_MOCKS", agnt.SocketPath);
        var builder = Host.CreateApplicationBuilder();
        builder.Services.AddSingleton<IOrderService, OrderService>();
        var accept = agnt.Accept();
        await Task.Run(() => builder.Services.UseAgntMocks());
        Assert.Equal(Environment.ProcessId, (await accept)["pid"]!.GetValue<int>());
        using var host = builder.Build();
        await agnt.Ask(new { op = "answer", service = "Shop.IOrderService", member = "Count", responses = new[] { new { value = 8 } } });
        Assert.Equal(8, host.Services.GetRequiredService<IOrderService>().Count());
        agnt.HangUp(); // agnt is gone: what the mock held back must not start to reach the real service
        Assert.Equal(8, host.Services.GetRequiredService<IOrderService>().Count());
    }

    [Theory]
    [InlineData(@"\\elsewhere\pipe\agnt")]
    [InlineData("//elsewhere/share/agnt.sock")]
    [InlineData(@"\/elsewhere/share/agnt.sock")]
    [InlineData(@"/\elsewhere\share\agnt.sock")]
    [InlineData("tcp://10.0.0.5:4000")]
    [InlineData("agnt.sock")]
    public void An_address_off_this_machine_is_refused(string address)
    {
        Environment.SetEnvironmentVariable("AGNT_SERVICE_MOCKS", address);
        var services = Shop();
        services.UseAgntMocks();
        Assert.Contains("must be a full path on this machine", _said.ToString());
        AssertUntouched(services);
    }

    [Fact]
    public void A_socket_of_another_user_is_refused()
    {
        // The workflow starts a listener as a second user and names its socket here.
        var socket = Environment.GetEnvironmentVariable("AGNT_PROOF_OTHER_USER_SOCKET");
        if (string.IsNullOrEmpty(socket))
        {
            Assert.True(Environment.GetEnvironmentVariable("CI") is null, "CI must run this test, and AGNT_PROOF_OTHER_USER_SOCKET is not set");
            Assert.Skip("needs a second user: set AGNT_PROOF_OTHER_USER_SOCKET");
        }
        // Premise: the listener is there and takes connections, so what refuses below is the check.
        using (var probe = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified)) probe.Connect(new UnixDomainSocketEndPoint(socket));
        Environment.SetEnvironmentVariable("AGNT_SERVICE_MOCKS", socket);
        var services = Shop();
        services.UseAgntMocks();
        Assert.Contains("the socket belongs to another user", _said.ToString());
        AssertUntouched(services);
    }

    [Fact]
    public void An_error_of_agnts_own_never_stops_the_app()
    {
        Environment.SetEnvironmentVariable("AGNT_SERVICE_MOCKS", Path.Combine(Path.GetTempPath(), new string('x', 300))); // too long for a socket
        var services = Shop();
        services.UseAgntMocks();
        Assert.Contains("service mocks are off", _said.ToString());
        AssertUntouched(services);
    }

    [Fact]
    public void Without_agnt_a_debug_build_does_nothing()
    {
        var services = Shop();
        services.UseAgntMocks();
        Assert.Empty(_said.ToString());
        AssertUntouched(services);
    }

    [Fact]
    public async Task A_request_that_is_too_long_or_not_known_changes_nothing()
    {
        using var agnt = new AgntStandIn();
        Environment.SetEnvironmentVariable("AGNT_SERVICE_MOCKS", agnt.SocketPath);
        var services = Shop();
        var accept = agnt.Accept();
        await Task.Run(() => services.UseAgntMocks());
        await accept;
        await agnt.Send("""{"id":1,"op":"list","run":"calc.exe"}""");
        Assert.Contains("not a request", (await agnt.Read())["error"]!.GetValue<string>());
        Assert.Contains("unknown op", (await Assert.ThrowsAsync<RefusedByApp>(() => agnt.Ask(new { op = "load" }))).Message);
        var hungUp = Assert.ThrowsAnyAsync<IOException>(agnt.Read);
        try { await agnt.Send(new string('x', 3 << 20)); } catch (IOException) { /* it may hang up while we write */ }
        await hungUp;
        using var app = services.BuildServiceProvider();
        Assert.Equal(3, app.GetRequiredService<IOrderService>().Count());
    }
#else
    [Fact]
    public void A_release_build_does_nothing_even_when_agnt_started_it()
    {
        using var agnt = new AgntStandIn();
        Environment.SetEnvironmentVariable("AGNT_SERVICE_MOCKS", agnt.SocketPath);
        var services = Shop();
        services.UseAgntMocks();
        Assert.False(agnt.Dialled);
        Assert.Empty(_said.ToString());
        AssertUntouched(services);
    }
#endif
}
