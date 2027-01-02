using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Shop;
using Xunit;

namespace Agnt.AppHelper.Tests;

/// <summary>What a mock does to services in a running app. The set is installed directly, so this runs in every configuration.</summary>
public sealed class ServiceMockTests : IDisposable
{
    private readonly AgntStandIn _agnt = new();
    private readonly ServiceCollection _services = new();
    private ServiceMockSet? _set;
    private ServiceProvider? _app;
    private const string Orders = "Shop.IOrderService";

    private async Task<IServiceProvider> Build(params object[] first)
    {
        var accept = _agnt.Accept(first);
        _set = await Task.Run(() => ServiceMockSet.Install(_services, _agnt.Variable, []));
        await accept;
        return _app = _services.BuildServiceProvider(new ServiceProviderOptions { ValidateScopes = true, ValidateOnBuild = true });
    }

    private Task Answer(string service, string member, params object?[] values) =>
        _agnt.Ask(new { op = "answer", service, member, responses = values.Select(v => new { value = v }) });
    private int _faults;
    private async Task<string> Fault(string? member, object fault)
    {
        var fault_id = $"fault-{++_faults}";
        await _agnt.Ask(new { op = "fault", service = Orders, member, fault_id, fault });
        return fault_id;
    }
    private Task Unanswered(string service, string unanswered) => _agnt.Ask(new { op = "answer", service, unanswered });
    private Task Clear(string service = Orders) => _agnt.Ask(new { op = "clear", service });

    public void Dispose() { _app?.Dispose(); _set?.Dispose(); _agnt.Dispose(); }

    [Theory]
    [InlineData(ServiceLifetime.Singleton)]
    [InlineData(ServiceLifetime.Scoped)]
    [InlineData(ServiceLifetime.Transient)]
    public async Task A_service_already_created_is_swapped_and_swapped_back(ServiceLifetime lifetime)
    {
        _services.Add(ServiceDescriptor.Describe(typeof(IOrderService), typeof(OrderService), lifetime));
        using var scope = (await Build()).CreateScope();
        var held = scope.ServiceProvider.GetRequiredService<IOrderService>();
        Assert.Equal(3, held.Count());

        await Answer(Orders, "Count", 0);
        Assert.Equal(0, held.Count());
        await Answer(Orders, "Count", 42);
        Assert.Equal(42, held.Count());
        Assert.Equal(42, scope.ServiceProvider.GetRequiredService<IOrderService>().Count());

        await Clear();
        Assert.Equal(3, held.Count());
    }

    [Fact]
    public async Task Lifetimes_and_disposal_stay_the_containers()
    {
        _services.AddScoped<IOrderService, OrderService>();
        var mine = new OrderService();
        _services.AddSingleton<IOrderService>(mine);
        var app = await Build();
        List<OrderService> made = [];
        IOrderService a, b;
        using (var one = app.CreateScope())
        using (var two = app.CreateScope())
        {
            a = one.ServiceProvider.GetServices<IOrderService>().First();
            b = two.ServiceProvider.GetServices<IOrderService>().First();
            Assert.Same(a, one.ServiceProvider.GetServices<IOrderService>().First());
            Assert.NotSame(a, b);
            var key = _services.Single(d => d.IsKeyedService && d.Lifetime == ServiceLifetime.Scoped).ServiceKey;
            made.Add((OrderService)one.ServiceProvider.GetRequiredKeyedService<IOrderService>(key));
            Assert.Equal(0, made[0].Disposed);
        }
        Assert.Equal(1, made[0].Disposed);
        _app!.Dispose();
        Assert.Equal(0, mine.Disposed); // the app made it, so the app disposes it
        // Scope validation still sees the lifetime through the forwarder.
        _services.Clear();
        _services.AddScoped<IPayment, CardPayment>();
        Assert.Throws<InvalidOperationException>(() => { using var root = Rewrap().BuildServiceProvider(validateScopes: true); root.GetRequiredService<IPayment>(); });
    }

    private ServiceCollection Rewrap()
    {
        using var agnt = new AgntStandIn();
        var accept = agnt.Accept();
        using var set = ServiceMockSet.Install(_services, agnt.Variable, []);
        accept.GetAwaiter().GetResult();
        return _services;
    }

    [Fact]
    public async Task Every_way_of_returning_is_answered()
    {
        _services.AddSingleton<IOrderService, OrderService>();
        var s = (await Build()).GetRequiredService<IOrderService>();
        var bo = new { id = 7, customer = "Bo" };
        await Answer(Orders, "Title", "mocked");
        await Answer(Orders, "GetOrdersAsync", (object)new[] { bo });
        await Answer(Orders, "CountAsync", 9);
        await Answer(Orders, "StreamAsync", (object)new[] { bo, bo });
        await Answer(Orders, "ReadAsync", "text");
        await Answer(Orders, "Find(System.String)", "mocked");
        await _agnt.Ask(new { op = "answer", service = Orders, member = "Touch", responses = new[] { new { } } });
        await _agnt.Ask(new { op = "answer", service = Orders, member = "SaveAsync", responses = new[] { new { } } });

        Assert.Equal("mocked", s.Title);
        Assert.Equal([new Order(7, "Bo")], await s.GetOrdersAsync());
        Assert.NotSame(await s.GetOrdersAsync(), await s.GetOrdersAsync());
        Assert.Equal(9, await s.CountAsync());
        var streamed = new List<Order>();
        await foreach (var o in s.StreamAsync()) streamed.Add(o);
        Assert.Equal(2, streamed.Count);
        Assert.Equal("text", await s.ReadAsync<string>("k"));
        Assert.Equal("mocked", s.Find("x"));
        Assert.Equal("by id", s.Find(1)); // an overload with no answer stays real
        s.Touch(); // the real one throws
        await s.SaveAsync(new(1, "x"));
        await s.FlushAsync();
        Assert.True(s.TryGet(5, out var got));
        Assert.Equal(5, got!.Id); // out parameters come back through the forwarder
    }

    [Fact]
    public async Task What_is_not_mocked_behaves_as_without_agnt()
    {
        var real = new OrderService();
        _services.AddSingleton<IOrderService>(real);
        var s = (await Build()).GetRequiredService<IOrderService>();
        Assert.Equal("the service's own", Assert.Throws<InvalidOperationException>(s.Touch).Message);
        var raised = 0;
        s.Changed += (_, _) => raised++;
        real.Raise();
        Assert.Equal(1, raised);
    }

    [Fact]
    public async Task Answers_are_given_in_turn_and_the_last_repeats()
    {
        _services.AddSingleton<IOrderService, OrderService>();
        var s = (await Build()).GetRequiredService<IOrderService>();
        await Answer(Orders, "Count", 1, 2);
        Assert.Equal([1, 2, 2], new[] { s.Count(), s.Count(), s.Count() });
    }

    [Fact]
    public async Task A_delay_holds_the_call_until_it_is_cleared_or_cancelled()
    {
        _services.AddSingleton<IOrderService, OrderService>();
        var s = (await Build()).GetRequiredService<IOrderService>();
        var id = await Fault(null, new { type = "latency", latency_ms = 120_000 });
        var waiting = s.GetOrdersAsync();
        using var cancel = new CancellationTokenSource();
        var cancelled = s.GetOrdersAsync(cancel.Token);
        var blocked = Task.Run(s.Count);
        Assert.Equal("running", (await _agnt.Ask(new { op = "log" }))["calls"]![0]!["outcome"]!.GetValue<string>());
        Assert.False(waiting.IsCompleted);
        cancel.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => cancelled);
        await _agnt.Ask(new { op = "clear", service = Orders, fault_id = id });
        Assert.Equal([new Order(1, "Ada")], await waiting.WaitAsync(TimeSpan.FromSeconds(30)));
        Assert.Equal(3, await blocked.WaitAsync(TimeSpan.FromSeconds(30)));

        await _agnt.Ask(new { op = "answer", service = Orders, member = "CountAsync", responses = new[] { new { value = 5, delay_ms = 120_000 } } });
        var slow = s.CountAsync().AsTask();
        Assert.False(slow.IsCompleted);
        await Answer(Orders, "CountAsync", 6);
        Assert.Equal(5, await slow.WaitAsync(TimeSpan.FromSeconds(30))); // it ends with the answer it began with
        Assert.Equal(6, await s.CountAsync());
    }

    [Fact]
    public async Task Faults_fail_as_a_service_fails()
    {
        var real = new OrderService();
        _services.AddSingleton<IOrderService>(real);
        var s = (await Build()).GetRequiredService<IOrderService>();

        await Fault("SaveAsync", new { type = "exception", exception = "System.Net.Http.HttpRequestException", message = "503", max_hits = 1 });
        var save = s.SaveAsync(new(1, "x")); // a failed task, not a throw at the call
        Assert.Equal("503", (await Assert.ThrowsAsync<HttpRequestException>(() => save)).Message);
        Assert.Equal(0, real.Saved);
        await s.SaveAsync(new(1, "x"));
        Assert.Equal(1, real.Saved);

        await Fault("SaveAsync", new { type = "lost_response" });
        await Assert.ThrowsAsync<TimeoutException>(() => s.SaveAsync(new(2, "y")));
        Assert.Equal(2, real.Saved); // the work was done, the answer was lost

        await Fault("StreamAsync", new { type = "exception", exception = "System.TimeoutException" });
        await using var read = s.StreamAsync().GetAsyncEnumerator();
        await Assert.ThrowsAsync<TimeoutException>(async () => await read.MoveNextAsync());

        await Fault("Count", new { type = "exception", exception = "System.TimeoutException" });
        Assert.Throws<TimeoutException>(() => s.Count());
    }

    [Fact]
    public async Task An_open_generic_service_is_mocked_per_closing()
    {
        _services.AddSingleton(typeof(IRepository<>), typeof(Repository<>));
        var app = await Build();
        var orders = app.GetRequiredService<IRepository<Order>>();
        var names = app.GetRequiredService<IRepository<string>>();
        Assert.Null(await orders.FindAsync(1));
        await Answer("Shop.IRepository<Shop.Order>", "FindAsync", new { id = 1, customer = "Bo" });
        await Answer("Shop.IRepository<Shop.Order>", "First", new { id = 2, customer = "Cy" });
        Assert.Equal(new Order(1, "Bo"), await orders.FindAsync(1));
        Assert.Equal(new Order(2, "Cy"), orders.First()); // from the inherited interface
        Assert.Null(await names.FindAsync(1));
        Assert.Equal("Ada", orders.Convert(new Order(1, "Ada"), o => o.Customer));
        var b = 1;
        Assert.True(names.Same(2, ref b));
        Assert.Equal(2, b);
        Assert.Contains("name one closing", (await Assert.ThrowsAsync<RefusedByApp>(() => Answer("Shop.IRepository<T>", "FindAsync", 1))).Message);
    }

    [Fact]
    public async Task Several_registrations_of_one_interface_are_mocked_apart()
    {
        _services.AddSingleton<IPayment, CardPayment>().AddSingleton<IPayment, CashPayment>();
        var app = await Build();
        await Answer("Shop.IPayment#2", "Pay", "mock");
        Assert.Equal(["card", "mock"], app.GetServices<IPayment>().Select(p => p.Pay()));
        Assert.Contains("registered 2 times", (await Assert.ThrowsAsync<RefusedByApp>(() => Answer("Shop.IPayment", "Pay", "x"))).Message);
    }

    [Fact]
    public async Task Answers_sent_before_ready_spare_a_service_that_cannot_be_created()
    {
        _services.AddSingleton<IPayment, Unreachable>();
        var app = await Build(new { op = "answer", service = "Shop.IPayment", member = "Pay", responses = new[] { new { value = "mock" } } });
        var tries = Unreachable.Tries;
        Assert.Equal("mock", app.GetRequiredService<IPayment>().Pay());
        Assert.Equal(tries, Unreachable.Tries);
    }

    [Fact]
    public async Task The_list_names_every_service_and_why_one_cannot_be_mocked()
    {
        _services.AddLogging().AddSingleton<PriceCalculator>().AddSingleton<ISpanReader, SpanReader>().AddKeyedSingleton<IPayment, CardPayment>("card").AddKeyedSingleton<IPayment>(KeyedService.AnyKey, (_, _) => new CashPayment())
            .AddScoped<IOrderService, OrderService>();
        await Build();
        _services.AddSingleton<IPayment, CashPayment>(); // too late
        var rows = (await _agnt.Ask(new { op = "list" }))["services"]!.AsArray();
        string? Reason(string service) => rows.First(r => r!["service"]!.GetValue<string>() == service)!["reason"]?.GetValue<string>();
        Assert.Null(Reason(Orders));
        Assert.Contains("is a class", Reason("Shop.PriceCalculator"));
        Assert.Contains("ref struct", Reason("Shop.ISpanReader"));
        Assert.Contains("part of .NET", Reason("Microsoft.Extensions.Logging.ILoggerFactory"));
        Assert.Contains("with a factory", Reason("Shop.IPayment[card]"));
        Assert.Contains(rows, r => r!["reason"]?.GetValue<string>().Contains("registered for any key") == true);
        Assert.Contains("registered after", Reason("Shop.IPayment"));
        Assert.Contains("is a class", (await Assert.ThrowsAsync<RefusedByApp>(() => Answer("Shop.PriceCalculator", "Price", 1))).Message);
        Assert.DoesNotContain(rows, r => r!["service"]!.GetValue<string>() == Orders && r["members"]!.AsArray().Any(m => m!.GetValue<string>().StartsWith("add_")));
    }

    [Theory]
    [InlineData("Count", "\"many\"", "cannot be read as System.Int32")]
    [InlineData("GetOrdersAsync", "[{\"id\":1,\"custmer\":\"x\"}]", "custmer")]
    [InlineData("Find", "\"x\"", "2 overloads")]
    [InlineData("TryGet", "true", "out or ref")]
    [InlineData("Nope", "1", "no member Nope")]
    [InlineData("Touch", "1", "returns nothing")]
    public async Task An_answer_that_cannot_be_given_is_refused_when_it_is_set(string member, string json, string says)
    {
        _services.AddSingleton<IOrderService, OrderService>();
        var s = (await Build()).GetRequiredService<IOrderService>();
        var value = System.Text.Json.Nodes.JsonNode.Parse(json);
        Assert.Contains(says, (await Assert.ThrowsAsync<RefusedByApp>(() => Answer(Orders, member, value))).Message);
        Assert.Equal(3, s.Count());
    }

    [Theory]
    [InlineData("System.Diagnostics.Process", "is not an exception type")]
    [InlineData("Nope.NopeException", "is loaded in the app")]
    [InlineData("Some.Type, Some.Assembly", "plain full name")]
    [InlineData("System.Collections.Generic.List`1[[X.Y, Some.Assembly]]", "plain full name")]
    public async Task A_fault_can_only_make_exceptions_the_app_has_loaded(string type, string says)
    {
        _services.AddSingleton<IOrderService, OrderService>();
        await Build();
        var wanted = new List<string>();
        ResolveEventHandler note = (_, e) => { wanted.Add(e.Name); return null; };
        AppDomain.CurrentDomain.AssemblyResolve += note;
        try { Assert.Contains(says, (await Assert.ThrowsAsync<RefusedByApp>(() => Fault("Count", new { type = "exception", exception = type }))).Message); }
        finally { AppDomain.CurrentDomain.AssemblyResolve -= note; }
        Assert.DoesNotContain(wanted, n => n.StartsWith("Some.Assembly"));
    }

    [Fact]
    public async Task The_log_says_who_answered_and_holds_no_values()
    {
        _services.AddSingleton<IOrderService, OrderService>();
        var s = (await Build()).GetRequiredService<IOrderService>();
        s.Find("secret-argument");
        await Answer(Orders, "Title", "secret-answer");
        _ = s.Title;
        await Fault("Count", new { type = "exception", exception = "System.TimeoutException", message = "secret-message" });
        Assert.Throws<TimeoutException>(() => s.Count());
        await foreach (var _ in s.StreamAsync()) break;
        await Answer(Orders, "StreamAsync", (object)new[] { new { id = 1, customer = "a" }, new { id = 2, customer = "b" } });
        await foreach (var _ in s.StreamAsync()) break;
        var calls = (await _agnt.Ask(new { op = "log" }))["calls"]!.AsArray();
        Assert.Equal(["real ok", "mock ok", "fault System.TimeoutException", "real handed over", "mock not read to the end"],
            calls.Select(c => $"{c!["answered_by"]} {c["outcome"]}"));
        Assert.DoesNotContain("secret", calls.ToJsonString());
    }

    [Fact]
    public async Task Null_is_an_answer_and_a_missing_value_is_not()
    {
        _services.AddSingleton<IOrderService, OrderService>().AddSingleton<IRepository<Order>, Repository<Order>>();
        var app = await Build();
        await Answer("Shop.IRepository<Shop.Order>", "First", new { id = 1, customer = "x" });
        Assert.NotNull(app.GetRequiredService<IRepository<Order>>().First());
        await Answer("Shop.IRepository<Shop.Order>", "First", new object?[] { null });
        Assert.Null(app.GetRequiredService<IRepository<Order>>().First());
        foreach (var member in new[] { "Count", "ReadAsync" })
            Assert.Contains("give a value", (await Assert.ThrowsAsync<RefusedByApp>(() => _agnt.Ask(new { op = "answer", service = Orders, member, responses = new[] { new { } } }))).Message);
    }

    [Fact]
    public async Task A_closed_registration_beside_an_open_one_is_mocked_by_its_name()
    {
        _services.AddSingleton(typeof(IRepository<>), typeof(Repository<>)).AddSingleton<IRepository<Order>, OrderRepository>();
        var app = await Build();
        await Answer("Shop.IRepository<Shop.Order>", "First", new { id = 1, customer = "closed" });
        Assert.Equal("closed", app.GetRequiredService<IRepository<Order>>().First()!.Customer);
        var both = app.GetServices<IRepository<Order>>().ToList();
        await Answer("Shop.IRepository<Shop.Order> (open)", "First", new { id = 1, customer = "open" });
        Assert.Equal(["closed", "open"], both.Select(r => r.First()!.Customer).Order());
        Assert.Contains("not used Shop.IRepository<Shop.Customer> yet", (await Assert.ThrowsAsync<RefusedByApp>(() => Answer("Shop.IRepository<Shop.Customer>", "First", 1))).Message);
    }

    [Fact]
    public async Task Members_of_two_closings_of_one_interface_are_mocked_apart()
    {
        _services.AddSingleton<IStore, Store>();
        var s = (await Build()).GetRequiredService<IStore>();
        await Answer("Shop.IStore", "Shop.IMapper<System.String>.Read(System.Int32)", "mock");
        Assert.Equal("mock", ((IMapper<string>)s).Read(1));
        Assert.Equal("real", ((IMapper<Order>)s).Read(1).Customer);
    }

    [Fact]
    public async Task An_open_generic_may_inherit_a_closed_one()
    {
        _services.AddSingleton(typeof(IFeed<>), typeof(Feed<>));
        var feed = (await Build()).GetRequiredService<IFeed<Order>>();
        var heard = new Listener();
        feed.Subscribe(heard);
        Assert.Equal("real", heard.Last);
    }

    private sealed class Listener : IObserver<string>
    {
        public string? Last;
        public void OnNext(string value) => Last = value;
        public void OnCompleted() { }
        public void OnError(Exception error) { }
    }

    [Fact]
    public async Task A_circular_dependency_is_still_an_error()
    {
        _services.AddTransient<IChicken, Chicken>().AddTransient<IEgg, Egg>();
        var app = await Build();
        Assert.Contains("circular dependency", Assert.Throws<InvalidOperationException>(() => app.GetRequiredService<IChicken>()).Message);
    }

    [Fact]
    public async Task A_real_service_that_could_not_be_created_is_tried_again()
    {
        Flaky.Down = true;
        _services.AddSingleton<IPayment, Flaky>();
        var app = await Build(new { op = "answer", service = "Shop.IPayment", member = "Pay", responses = new[] { new { value = "mock" } } });
        var held = app.GetRequiredService<IPayment>();
        await Clear("Shop.IPayment");
        Assert.Throws<InvalidOperationException>(() => held.Pay());
        Flaky.Down = false;
        Assert.Equal("real", held.Pay());
    }

    [Fact]
    public async Task Keyed_services_made_by_a_factory_or_given_as_an_instance_are_mocked_apart()
    {
        var given = new OrderService();
        _services.AddKeyedSingleton<IPayment>("card", (_, key) => key is "card" ? new CardPayment() : throw new InvalidOperationException($"given the key {key}"))
            .AddKeyedScoped<IPayment>(Till.Front, (_, _) => new CashPayment())
            .AddKeyedScoped<IOrderService>("made", (_, _) => new OrderService())
            .AddKeyedSingleton<IOrderService>("given", given);
        using var scope = (await Build()).CreateScope();
        IPayment Pay(object key) => scope.ServiceProvider.GetRequiredKeyedService<IPayment>(key);
        Assert.Equal("card", Pay("card").Pay());
        await Answer("Shop.IPayment[card]", "Pay", "mock");
        Assert.Equal(["mock", "cash"], new[] { Pay("card").Pay(), Pay(Till.Front).Pay() });
        await Answer("Shop.IPayment[Front]", "Pay", "front");
        Assert.Equal("front", Pay(Till.Front).Pay());
        await Clear("Shop.IPayment[card]");
        Assert.Equal("card", Pay("card").Pay());

        // The container disposes the one it had made, once, and not the one it was given.
        var made = scope.ServiceProvider.GetRequiredKeyedService<IOrderService>("made");
        Assert.Same(made, scope.ServiceProvider.GetRequiredKeyedService<IOrderService>("made"));
        var real = (OrderService)scope.ServiceProvider.GetRequiredKeyedService<IOrderService>(_services.Last(d => d.ServiceKey is RealKey).ServiceKey);
        Assert.Equal(3, scope.ServiceProvider.GetRequiredKeyedService<IOrderService>("given").Count());
        scope.Dispose();
        _app!.Dispose();
        Assert.Equal((1, 0), (real.Disposed, given.Disposed));
    }

    private enum Till { Front }

    [Fact]
    public async Task A_null_inside_a_type_argument_is_taken()
    {
        _services.AddSingleton<IBox<List<string?>>, Box<List<string?>>>();
        var box = (await Build()).GetRequiredService<IBox<List<string?>>>();
        await Answer("Shop.IBox<System.Collections.Generic.List<System.String>>", "Get", (object)new[] { "a", null });
        Assert.Equal(["a", null], box.Get());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task A_scope_with_an_async_disposable_service_can_still_be_disposed_synchronously(bool open)
    {
        if (open) _services.AddScoped(typeof(IWork<>), typeof(Work<>)); else _services.AddScoped<IWork<int>, Work<int>>();
        var scope = (await Build()).CreateScope();
        scope.ServiceProvider.GetRequiredService<IWork<int>>().Do();
        var before = Work<int>.Disposed;
        scope.Dispose();
        Assert.Equal(before + 1, Work<int>.Disposed);
    }

    [Fact]
    public async Task Odd_registrations_cost_only_their_own_mock()
    {
        _services.AddSingleton<IPayment, KeyTaker>().AddSingleton(typeof(IStaticHelper<>), typeof(StaticHelper<>)).AddSingleton<IOrderService, OrderService>();
        var app = await Build();
        Assert.Equal("no key", app.GetRequiredService<IPayment>().Pay()); // as without agnt
        Assert.Contains("takes the key", (await Assert.ThrowsAsync<RefusedByApp>(() => Answer("Shop.IPayment", "Pay", "x"))).Message);
        Assert.Equal(1, app.GetRequiredService<IStaticHelper<int>>().One());
        Assert.Contains("Two is a static", (await Assert.ThrowsAsync<RefusedByApp>(() => Answer("Shop.IStaticHelper<T>", "One", 2))).Message);
        await Answer(Orders, "Count", 8);
        Assert.Equal(8, app.GetRequiredService<IOrderService>().Count());
    }

    [Fact]
    public async Task A_mock_can_refuse_what_it_has_no_answer_for()
    {
        _services.AddSingleton<IPayment, Unreachable>().AddSingleton<IOrderService, OrderService>();
        var app = await Build(new { op = "answer", service = "Shop.IPayment", unanswered = "refuse" });
        var tries = Unreachable.Tries;
        var payment = app.GetRequiredService<IPayment>(); // not created: not even its constructor is reached
        var said = Assert.Throws<InvalidOperationException>(() => payment.Pay()).Message;
        Assert.Contains("agnt: Pay has no answer, and the mock of Shop.IPayment refuses such calls", said);
        await Answer("Shop.IPayment", "Pay", "mock");
        Assert.Equal("mock", payment.Pay());
        Assert.Equal(tries, Unreachable.Tries);

        var s = app.GetRequiredService<IOrderService>();
        await _agnt.Ask(new { op = "answer", service = Orders, member = "Count", responses = new[] { new { value = 8 } }, unanswered = "refuse" });
        Assert.Equal(8, s.Count());
        Assert.Throws<InvalidOperationException>(() => s.Note = "x"); // setting a property is work too
        await Fault("SaveAsync", new { type = "lost_response" }); // does no work either
        var save = s.SaveAsync(new(1, "x")); // a failed task, not a throw at the call
        Assert.Contains("refuses such calls", (await Assert.ThrowsAsync<InvalidOperationException>(() => save)).Message);
        await using (var read = s.StreamAsync().GetAsyncEnumerator())
            await Assert.ThrowsAsync<InvalidOperationException>(async () => await read.MoveNextAsync());
        s.Changed += (_, _) => { }; // a window can still subscribe
        var calls = (await _agnt.Ask(new { op = "log" }))["calls"]!.AsArray();
        Assert.Contains(calls, c => c!["member"]!.GetValue<string>() == "SaveAsync" && c["answered_by"]!.GetValue<string>() == "refused");

        await Unanswered(Orders, "real");
        Assert.Equal(3, await s.CountAsync());
        Assert.Equal(8, s.Count()); // the answer stays
        await Unanswered(Orders, "refuse");
        await Clear();
        Assert.Equal(3, s.Count());
        Assert.Contains("real or refuse", (await Assert.ThrowsAsync<RefusedByApp>(() => Unanswered(Orders, "maybe"))).Message);
    }

    [Fact]
    public async Task A_fault_can_act_on_some_calls_only()
    {
        _services.AddSingleton<IOrderService, OrderService>();
        var s = (await Build()).GetRequiredService<IOrderService>();
        int Failed() => Enumerable.Range(0, 1000).Count(_ => { try { s.Count(); return false; } catch (TimeoutException) { return true; } });
        await Fault("Count", new { type = "exception", exception = "System.TimeoutException", probability = 0.5 });
        Assert.InRange(Failed(), 300, 700); // 12 standard deviations to either side
        await Clear();
        await Fault("Count", new { type = "exception", exception = "System.TimeoutException", probability = 0.5, max_hits = 3 });
        Assert.Equal(3, Failed()); // the calls it spares do not count
        await Clear();
        foreach (var probability in new[] { -0.1, 1.1 })
            Assert.Contains("between 0 and 1", (await Assert.ThrowsAsync<RefusedByApp>(() => Fault("Count", new { type = "exception", exception = "System.TimeoutException", probability }))).Message);
    }

    [Theory]
    [InlineData("Customer", "null", "value is null")]
    [InlineData("CustomerAsync", "null", "value is null")]
    [InlineData("Lines", "[{\"sku\":\"a\"},null]", "value[1] is null")]
    [InlineData("Lines", "[{\"sku\":null}]", "value[0].sku is null")]
    [InlineData("LinesAsync", "[{\"Sku\":\"a\",\"price\":{\"currency\":null}}]", "value[0].price.currency is null")]
    [InlineData("LinesAsync", "[null]", "value[0] is null")]
    [InlineData("BySku", "{\"a\":null}", "value.a is null")]
    [InlineData("Page", "{\"items\":null}", "value.items is null")]
    [InlineData("Customer", "\"Ada\"", null)]
    [InlineData("MaybeCustomer", "null", null)]
    [InlineData("MaybeCustomerAsync", "null", null)]
    [InlineData("Lines", "[{\"sku\":\"a\",\"note\":null,\"price\":null}]", null)]
    [InlineData("MaybeLines", "[null]", null)]
    [InlineData("Page", "{\"items\":[null],\"first\":null}", null)] // T: whether it may be null is not kept
    [InlineData("Stock", "{\"id\":1}", "value.id cannot be set")]
    [InlineData("Stock", "{\"count\":1}", null)] // get-only, set by the constructor
    [InlineData("Old", "null", null)] // compiled without nullable annotations
    public async Task What_the_type_does_not_take_is_refused(string member, string json, string? says)
    {
        _services.AddSingleton<ICart, Cart>();
        await Build();
        var set = () => Answer("Shop.ICart", member, System.Text.Json.Nodes.JsonNode.Parse(json));
        if (says is null) await set();
        else Assert.Contains(says, (await Assert.ThrowsAsync<RefusedByApp>(set)).Message);
    }
}
