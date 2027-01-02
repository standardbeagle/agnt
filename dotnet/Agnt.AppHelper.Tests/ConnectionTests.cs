using Microsoft.Extensions.DependencyInjection;
using Shop;
using Xunit;

namespace Agnt.AppHelper.Tests;

/// <summary>How the app finds its agnt, makes sure it is the one that started it, and finds it again.</summary>
[Collection("environment")] // stderr is the process's
public sealed class ConnectionTests : IDisposable
{
    private readonly TextWriter _stderr = Console.Error;
    private readonly StringWriter _said = new();
    private readonly AgntStandIn _agnt = new();
    private readonly ServiceCollection _services = new();
    private readonly List<TimeSpan> _waits = [];
    private readonly SemaphoreSlim _mayDial = new(0);
    private ServiceMockSet? _set;
    private ServiceProvider? _app;
    private const string Orders = "Shop.IOrderService";

    public ConnectionTests()
    {
        Console.SetError(TextWriter.Synchronized(_said));
        _services.AddSingleton<IOrderService, OrderService>();
    }

    public void Dispose()
    {
        _app?.Dispose();
        _set?.Dispose();
        _agnt.Dispose();
        Console.SetError(_stderr);
    }

    /// <summary>Waits for the test in place of the clock, and notes how long it would have been.</summary>
    private Task Pause(TimeSpan wait, CancellationToken cancel)
    {
        lock (_waits) _waits.Add(wait);
        return _mayDial.WaitAsync(cancel);
    }

    private Task<ServiceMockSet> Install(string? variable = null) => Task.Run(() => _set = ServiceMockSet.Install(_services, variable ?? _agnt.Variable, [], Pause));
    private IOrderService Service() => (_app ??= _services.BuildServiceProvider()).GetRequiredService<IOrderService>();
    private static object Answer(string member, object value, int delay = 0) => new { op = "answer", service = Orders, member, responses = new[] { new { value, delay_ms = delay } } };

    private async Task DialsAgain(Func<Task> agnt)
    {
        _mayDial.Release();
        await agnt();
    }

    [Fact]
    public async Task Nothing_but_the_hello_is_sent_before_the_token()
    {
        var install = Install();
        var hello = (await _agnt.AcceptHello()).AsObject();
        Assert.Equal(["app", "launch", "op", "pid"], hello.Select(p => p.Key).Order());
        Assert.Equal("launch-1", hello["launch"]!.GetValue<string>());
        Assert.DoesNotContain(_agnt.Token, hello.ToJsonString());
        await _agnt.Send("""{"id":1,"op":"hello","token":"not the one"}""");
        Assert.Null(await _agnt.ReadLine()); // it hangs up without its list
        Assert.Contains("did not send the app's token", (await Assert.ThrowsAsync<RefusedPeerException>(() => install)).Message);
        Assert.Equal(typeof(OrderService), Assert.Single(_services).ImplementationType);
    }

    [Theory]
    [InlineData("""{"id":1,"op":"hello"}""")]
    [InlineData("""{"id":1,"op":"answer","service":"Shop.IOrderService","member":"Count","responses":[{"value":9}]}""")]
    [InlineData("""{"id":1,"op":"ready"}""")]
    public async Task A_request_in_place_of_the_token_is_not_taken(string line)
    {
        var install = Install();
        await _agnt.AcceptHello();
        await _agnt.Send(line);
        Assert.Null(await _agnt.ReadLine());
        await Assert.ThrowsAsync<RefusedPeerException>(() => install);
    }

    [Fact]
    public async Task After_a_break_the_mocks_stay_and_the_app_dials_again()
    {
        var count = new { op = "answer", service = Orders, member = "Count", responses = new[] { new { value = 1 }, new { value = 2 }, new { value = 3 } } };
        var fault = new { op = "fault", service = Orders, member = "SaveAsync", fault_id = "fault-1", fault = new { type = "exception", exception = "System.TimeoutException", max_hits = 1 } };
        var install = Install();
        await _agnt.Accept(count, fault, Answer("CountAsync", 5, 120_000));
        await install;
        var s = Service();
        Assert.Equal(1, s.Count());
        await Assert.ThrowsAsync<TimeoutException>(() => s.SaveAsync(new(1, "x")));
        var held = s.CountAsync().AsTask();

        _agnt.HangUp();
        Assert.Equal(2, s.Count());
        // Everything is sent again. What is the same goes on where it was.
        await DialsAgain(() => _agnt.Accept(count, fault, Answer("CountAsync", 5, 120_000)));
        Assert.Equal(3, s.Count());
        await s.SaveAsync(new(1, "x")); // the fault has used its one hit
        Assert.False(held.IsCompleted);

        // A change sent after "ready" counts as a new one, and lets go of the held call.
        await _agnt.Ask(Answer("CountAsync", 5, 120_000));
        Assert.Equal(5, await held.WaitAsync(TimeSpan.FromSeconds(30)));
        Assert.Contains("the mocks stay as they are and the app dials again", _said.ToString());
        Assert.Contains("connected to agnt", _said.ToString());
    }

    [Fact]
    public async Task The_waits_grow_and_are_longer_after_a_refusal()
    {
        var install = Install();
        await _agnt.Accept();
        await install;
        _agnt.HangUp();
        await DialsAgain(() => _agnt.Accept());
        _agnt.HangUp();
        for (var i = 0; i < 6; i++) await DialsAgain(() => _agnt.Refuse("no dotnet node now"));
        await DialsAgain(() => _agnt.Accept()); // and is taken when agnt has mocks again
        Assert.Equal([1, 2, 30, 60, 120, 240, 300, 300], _waits.Select(w => (int)w.TotalSeconds));
        Assert.Equal(1, _said.ToString().Split("no dotnet node now").Length - 1); // the same reason is said once
    }

    [Fact]
    public async Task An_app_refused_or_started_before_agnt_runs_and_is_mocked_later()
    {
        var install = Install();
        await _agnt.Refuse("16 apps are connected");
        await install;
        Assert.Equal(3, Service().Count());
        await DialsAgain(() => _agnt.Accept(Answer("Count", 8)));
        Assert.Equal(8, Service().Count());
        Assert.Contains("16 apps are connected", _said.ToString());
    }

    [Fact]
    public async Task An_agnt_that_is_not_there_yet_is_found_later()
    {
        var path = AgntStandIn.NewPath();
        await Install($"launch-1:{_agnt.Token}:{path}");
        Assert.Equal(3, Service().Count());
        Assert.Contains("agnt cannot be reached", _said.ToString());
        using var late = new AgntStandIn(path);
        // Another program in agnt's place, which does not know the token: it is refused, and the app goes on.
        await DialsAgain(async () =>
        {
            await late.AcceptHello();
            await late.Send("""{"id":1,"op":"hello","token":"not the one"}""");
            Assert.Null(await late.ReadLine());
        });
        _mayDial.Release();
        await late.AcceptHello();
        Assert.Contains("did not send the app's token", _said.ToString());
        Assert.Equal(3, Service().Count());
    }

    [Theory]
    [InlineData("ERR invalid_command;;")]
    [InlineData("[1]")]
    public async Task A_line_that_is_no_request_ends_the_connection(string line)
    {
        var install = Install();
        await _agnt.Accept(Answer("Count", 8));
        await install;
        await _agnt.Send(line);
        Assert.Null(await _agnt.ReadLine());
        Assert.Equal(8, Service().Count());
        await DialsAgain(() => _agnt.Accept());
    }

    [Fact]
    public async Task An_agnt_that_says_nothing_holds_the_start_for_5_seconds_at_most()
    {
        var install = Install();
        await _agnt.AcceptHello();
        await install.WaitAsync(TimeSpan.FromSeconds(20)); // the one test that waits for the clock: the 5 s are what it is about
        Assert.Contains("did not answer in 5 s", _said.ToString());
        Assert.Equal(3, Service().Count());
    }
}
