namespace Shop;

// Internal on purpose: most apps' services are.
internal sealed record Order(int Id, string Customer);

internal interface IOrderService
{
    string Title { get; }
    string Note { get; set; }
    event EventHandler? Changed;
    int Count();
    void Touch();
    Task<IReadOnlyList<Order>> GetOrdersAsync(CancellationToken cancel = default);
    Task SaveAsync(Order order);
    ValueTask<int> CountAsync();
    ValueTask FlushAsync();
    IAsyncEnumerable<Order> StreamAsync(CancellationToken cancel = default);
    Task<T> ReadAsync<T>(string key);
    bool TryGet(int id, out Order? order);
    string Find(int id);
    string Find(string name);
}

internal class OrderService : IOrderService, IDisposable
{
    public static int Made;
    public int Saved, Disposed;
    public OrderService() => Interlocked.Increment(ref Made);
    public string Title => "real";
    public string Note { get; set; } = "";
    public event EventHandler? Changed;
    public void Raise() => Changed?.Invoke(this, EventArgs.Empty);
    public int Count() => 3;
    public void Touch() => throw new InvalidOperationException("the service's own");
    public Task<IReadOnlyList<Order>> GetOrdersAsync(CancellationToken cancel) => Task.FromResult<IReadOnlyList<Order>>([new(1, "Ada")]);
    public Task SaveAsync(Order order) { Saved++; return Task.CompletedTask; }
    public ValueTask<int> CountAsync() => new(3);
    public ValueTask FlushAsync() => default;
    public async IAsyncEnumerable<Order> StreamAsync([System.Runtime.CompilerServices.EnumeratorCancellation] CancellationToken cancel)
    {
        await Task.Yield();
        yield return new(1, "Ada");
    }
    public Task<T> ReadAsync<T>(string key) => Task.FromResult(default(T)!);
    public bool TryGet(int id, out Order? order) { order = new(id, "Ada"); return true; }
    public string Find(int id) => "by id";
    public string Find(string name) => "by name";
    public void Dispose() => Disposed++;
}

internal interface IReadOnlyRepository<out T> { T? First(); }

internal interface IRepository<T> : IReadOnlyRepository<T> where T : class
{
    Task<T?> FindAsync(int id);
    TOut Convert<TOut>(T item, Func<T, TOut> with) where TOut : notnull;
    bool Same(in int a, ref int b);
}

internal class Repository<T> : IRepository<T> where T : class
{
    public T? First() => null;
    public Task<T?> FindAsync(int id) => Task.FromResult<T?>(null);
    public TOut Convert<TOut>(T item, Func<T, TOut> with) where TOut : notnull => with(item);
    public bool Same(in int a, ref int b) { b++; return a == b; }
}

internal interface IPayment { string Pay(); }
internal class CardPayment : IPayment { public string Pay() => "card"; }
internal class CashPayment : IPayment { public string Pay() => "cash"; }

internal class PriceCalculator { public decimal Price() => 1; }
internal interface ISpanReader { int Read(Span<byte> into); }
internal class SpanReader : ISpanReader { public int Read(Span<byte> into) => 0; }

internal class Unreachable : IPayment
{
    public static int Tries;
    public Unreachable() { Tries++; throw new InvalidOperationException("no database here"); }
    public string Pay() => "";
}

internal class OrderRepository : Repository<Order> { }

internal interface IMapper<T> { T Read(int id); int Count(T item); }
internal interface IStore : IMapper<Order>, IMapper<string> { }
internal class Store : IStore
{
    Order IMapper<Order>.Read(int id) => new(id, "real");
    string IMapper<string>.Read(int id) => "real";
    int IMapper<Order>.Count(Order item) => 1;
    int IMapper<string>.Count(string item) => 1;
}

internal interface IFeed<T> : IObservable<string> { T? Last(); }
internal class Feed<T> : IFeed<T>
{
    public T? Last() => default;
    public IDisposable Subscribe(IObserver<string> observer) { observer.OnNext("real"); return new MemoryStream(); }
}

internal interface IChicken { }
internal interface IEgg { }
internal class Chicken(IEgg egg) : IChicken { public IEgg Egg => egg; }
internal class Egg(IChicken chicken) : IEgg { public IChicken Chicken => chicken; }

internal class Flaky : IPayment
{
    public static bool Down;
    public Flaky() { if (Down) throw new InvalidOperationException("down"); }
    public string Pay() => "real";
}

internal sealed record Price(decimal Amount, string Currency);
internal sealed class Line { public string Sku { get; init; } = ""; public string? Note { get; init; } public Price? Price { get; init; } }
internal sealed record Page<T>(List<T> Items, T First);

internal interface ICart
{
    string Customer();
    string? MaybeCustomer();
    Task<string> CustomerAsync();
    Task<string?> MaybeCustomerAsync();
    IReadOnlyList<Line> Lines();
    Line?[] MaybeLines();
    IAsyncEnumerable<Line> LinesAsync();
    Dictionary<string, Line> BySku();
    Page<Line> Page();
    Stock Stock();
#nullable disable
    string Old();
#nullable enable
}

internal class Cart : ICart
{
    public string Customer() => "";
    public string? MaybeCustomer() => null;
    public Task<string> CustomerAsync() => Task.FromResult("");
    public Task<string?> MaybeCustomerAsync() => Task.FromResult<string?>(null);
    public IReadOnlyList<Line> Lines() => [];
    public Line?[] MaybeLines() => [];
    public IAsyncEnumerable<Line> LinesAsync() => throw new NotSupportedException();
    public Dictionary<string, Line> BySku() => [];
    public Page<Line> Page() => new([], new());
    public Stock Stock() => new(0);
    public string Old() => "";
}

internal sealed class Stock(int count) { public int Id { get; private set; } public int Count { get; } = count; }

internal interface IBox<T> { T? Maybe(); T Get(); }
internal class Box<T> : IBox<T> { public T? Maybe() => default; public T Get() => throw new NotSupportedException(); }

internal interface IWork<T> : IAsyncDisposable { void Do(); }
internal class Work<T> : IWork<T>, IDisposable
{
    public static int Disposed;
    public void Do() { }
    public void Dispose() => Disposed++;
    public ValueTask DisposeAsync() => default;
}

internal class KeyTaker([Microsoft.Extensions.DependencyInjection.ServiceKey] string? key = null) : IPayment { public string Pay() => key ?? "no key"; }

internal interface IStaticHelper<T> { int One(); static virtual int Two() => 2; }
internal class StaticHelper<T> : IStaticHelper<T> { public int One() => 1; }
