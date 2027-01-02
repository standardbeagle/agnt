using System.Collections.Concurrent;
using System.Diagnostics;
using System.Reflection;
using System.Runtime.CompilerServices;

namespace Agnt.AppHelper;

/// <summary>Stands where the service is injected and asks its mock, at each call, whether to answer or to forward.</summary>
internal class Forwarder : DispatchProxy
{
    private static readonly ConcurrentDictionary<Type, MethodInfo> AsyncRunners = new();
    private static readonly ConcurrentDictionary<Type, MethodInfo> ValueTaskRunners = new();
    private static readonly ConcurrentDictionary<Type, MethodInfo> StreamRunners = new();

    private ServiceMock _mock = null!;
    private Lazy<object> _real = null!;

    public static object Create(Type service, ServiceMock mock, Lazy<object> real)
    {
        var forwarder = Create(service, OnlyAsyncDisposable(service) ? typeof(DisposableForwarder) : typeof(Forwarder));
        (((Forwarder)forwarder)._mock, ((Forwarder)forwarder)._real) = (mock, real);
        return forwarder;
    }

    /// <summary>Whether a container disposed synchronously would throw on a forwarder that has just this interface, though the real service is IDisposable too.</summary>
    public static bool OnlyAsyncDisposable(Type service) => service.IsAssignableTo(typeof(IAsyncDisposable)) && !service.IsAssignableTo(typeof(IDisposable));

    protected override object? Invoke(MethodInfo? method, object?[]? args)
    {
        if (ServiceMock.IsDispose(method!))
        {
            // Nothing to dispose when the real service was never needed.
            if (_real.IsValueCreated) return Forward(method!, args);
            return method!.ReturnType == typeof(ValueTask) ? default(ValueTask) : null;
        }
        var plan = _mock.Plan(method!);
        var call = _mock.Log.Begin(_mock.Name, method!.Name, plan);
        if (plan is null) return Observe(call, method, args);

        var shape = ReturnShape.Of(method);
        return shape.Kind switch
        {
            ReturnKind.Sync => RunSync(call, plan, shape, method, args),
            ReturnKind.Task when shape.Value is null => RunAsync<object?>(call, plan, shape, method, args),
            ReturnKind.ValueTask when shape.Value is null => new ValueTask(RunAsync<object?>(call, plan, shape, method, args)),
            ReturnKind.Task => Runner(AsyncRunners, nameof(RunAsync), shape).Invoke(this, [call, plan, shape, method, args]),
            ReturnKind.ValueTask => Runner(ValueTaskRunners, nameof(RunValueTask), shape).Invoke(this, [call, plan, shape, method, args]),
            _ => Runner(StreamRunners, nameof(RunStream), shape).Invoke(this, [call, plan, shape, method, args, default(CancellationToken)]),
        };
    }

    private static MethodInfo Runner(ConcurrentDictionary<Type, MethodInfo> cache, string name, ReturnShape shape) =>
        cache.GetOrAdd(shape.Value!, t => typeof(Forwarder).GetMethod(name, BindingFlags.Instance | BindingFlags.NonPublic)!.MakeGenericMethod(t));

    // DoNotWrapExceptions: the caller must see the service's own exception.
    private object? Forward(MethodInfo method, object?[]? args) => method.Invoke(_real.Value, BindingFlags.DoNotWrapExceptions, null, args, null);

    /// <summary>A forwarded call, untouched: the caller gets the very object the real service returned.</summary>
    private object? Observe(LoggedCall call, MethodInfo method, object?[]? args)
    {
        object? result;
        try { result = Forward(method, args); }
        catch (Exception e) { call.End(e); throw; }
        // task.Exception is left alone: reading it would count as the app having seen it.
        if (result is Task task) task.ContinueWith(t => call.End(t.IsFaulted ? "failed" : t.IsCanceled ? "cancelled" : "ok"), CancellationToken.None, TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
        else call.End(ReturnShape.Of(method).Kind is ReturnKind.Sync ? "ok" : "handed over"); // a ValueTask or stream may be awaited only once, by the app
        return result;
    }

    private object? RunSync(LoggedCall call, CallPlan plan, ReturnShape shape, MethodInfo method, object?[]? args)
    {
        try
        {
            object? result = null;
            if (!plan.NoWork)
                result = plan.Answer is { } a ? (shape.Value is null ? null : shape.Read(a.Value, shape.Value)) : Forward(method, args);
            // A slow synchronous service blocks its caller, so this does too.
            plan.Wait(Token(args)).GetAwaiter().GetResult();
            plan.Fail();
            call.End("ok");
            return result;
        }
        catch (Exception e) { call.End(e); throw; }
    }

    private async Task<T> RunAsync<T>(LoggedCall call, CallPlan plan, ReturnShape shape, MethodInfo method, object?[]? args)
    {
        try
        {
            T result = default!;
            if (!plan.NoWork)
            {
                if (plan.Answer is { } a) result = shape.Value is null ? default! : (T)shape.Read(a.Value, shape.Value)!;
                else
                    switch (Forward(method, args))
                    {
                        case Task<T> t: result = await t.ConfigureAwait(false); break;
                        case ValueTask<T> t: result = await t.ConfigureAwait(false); break;
                        case Task t: await t.ConfigureAwait(false); break;
                        case ValueTask t: await t.ConfigureAwait(false); break;
                    }
            }
            await plan.Wait(Token(args)).ConfigureAwait(false);
            plan.Fail();
            call.End("ok");
            return result;
        }
        catch (Exception e) { call.End(e); throw; }
    }

    private ValueTask<T> RunValueTask<T>(LoggedCall call, CallPlan plan, ReturnShape shape, MethodInfo method, object?[]? args) =>
        new(RunAsync<T>(call, plan, shape, method, args));

    /// <summary>A stream waits and fails where a real one does: when it is read, not when it is asked for.</summary>
    private async IAsyncEnumerable<T> RunStream<T>(LoggedCall call, CallPlan plan, ReturnShape shape, MethodInfo method, object?[]? args, [EnumeratorCancellation] CancellationToken cancel)
    {
        using var both = CancellationTokenSource.CreateLinkedTokenSource(cancel, Token(args));
        var outcome = "not read to the end";
        try
        {
            if (plan.LostResponse is null) await End();
            if (plan.Answer is { } a)
                foreach (var item in (T[])shape.Read(a.Value, typeof(T[]))!) yield return item;
            else
                await foreach (var item in ((IAsyncEnumerable<T>)Forward(method, args)!).WithCancellation(cancel).ConfigureAwait(false)) yield return item;
            if (plan.LostResponse is not null) await End(); // the items arrive and the end does not
            outcome = "ok";
        }
        finally { call.End(outcome); }

        async Task End()
        {
            try { await plan.Wait(both.Token).ConfigureAwait(false); plan.Fail(); }
            catch (Exception e) { outcome = TypeNames.Of(e.GetType()); throw; }
        }
    }

    private static CancellationToken Token(object?[]? args) => args?.OfType<CancellationToken>().FirstOrDefault() ?? default;
}

/// <summary>For a service with only IAsyncDisposable. The container disposes the real service itself, and throws there if it must.</summary>
internal class DisposableForwarder : Forwarder, IDisposable
{
    public void Dispose() { }
}

/// <summary>The same for the types OpenGenericForwarder builds.</summary>
internal class DisposableBase : IDisposable
{
    public void Dispose() { }
}
