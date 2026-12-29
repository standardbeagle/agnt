namespace Shop;

// Internal on purpose: most apps' services are.
internal sealed record Order(int Id, string Customer);

internal interface IOrderService
{
    string Title { get; }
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
