using System.Collections.Concurrent;
using System.Collections.Immutable;
using System.Reflection;
using System.Text.Json;

namespace Agnt.AppHelper;

internal sealed record Member(string Signature, string Name, MethodInfo Method)
{
    /// <summary>With the interface: IMapper&lt;Order&gt;.Map and IMapper&lt;Customer&gt;.Map have the same token.</summary>
    public static (Type, int) Key(MethodInfo m) => (m.DeclaringType!, m.MetadataToken);
}

/// <summary>Ends early the waits that began under an answer or fault which has since been replaced or cleared.</summary>
internal sealed class Release
{
    private readonly TaskCompletionSource _done = new(TaskCreationOptions.RunContinuationsAsynchronously);
    public void Set() => _done.TrySetResult();

    public async Task Wait(int ms, CancellationToken cancel)
    {
        if (ms <= 0) return;
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        await Task.WhenAny(_done.Task, Task.Delay(ms, stop.Token)).ConfigureAwait(false);
        stop.Cancel(); // the timer goes with the wait
        cancel.ThrowIfCancellationRequested();
    }
}

/// <summary>Value is undefined when agnt sent none; a JSON null is an answer.</summary>
internal sealed record Answer(JsonElement Value = default, int DelayMs = 0);

/// <summary>A mocked member's answers, given in turn; the last one repeats.</summary>
internal sealed class Answers(Answer[] responses)
{
    private readonly string _text = string.Join('\n', responses.Select(r => $"{r.DelayMs} {(r.Value.ValueKind == JsonValueKind.Undefined ? "" : r.Value.GetRawText())}"));
    private int _turn = -1;
    public bool SameAs(Answers other) => _text == other._text;
    public Release Release { get; } = new();
    public Answer Next() => responses[Math.Min(Interlocked.Increment(ref _turn) & int.MaxValue, responses.Length - 1)];
}

internal sealed class Fault(string id, FaultSpec spec, Func<Exception>? exception)
{
    private long _hits;
    public string Id => id;
    public FaultSpec Spec => spec;
    public Release Release { get; } = new();
    public Exception NewException() => exception!();

    /// <summary>Whether it acts on this call. Only a call it acts on counts for max_hits.</summary>
    public bool TryHit() => (spec.Probability == 0 || Random.Shared.NextDouble() < spec.Probability) && (spec.MaxHits == 0 || Interlocked.Increment(ref _hits) <= spec.MaxHits);
}

/// <summary>What one call does. Taken once, at its start: a call finishes with the answer it began with.</summary>
/// <param name="Refusal">Why the call fails in place of reaching the real service: it has no answer, and the mock refuses such calls.</param>
internal sealed record CallPlan(Answers? Answers, string? Refusal, Fault? Exception, Fault? LostResponse, Fault? Latency)
{
    public Answer? Answer { get; } = Exception is null ? Answers?.Next() : null;
    public string? FaultId => (Exception ?? LostResponse ?? Latency)?.Id;

    /// <summary>Whether the call fails without the work being done.</summary>
    public bool NoWork => Exception is not null || Refusal is not null;

    /// <summary>Throws what the call fails with, if it does.</summary>
    public void Fail()
    {
        if (Exception is not null) throw Exception.NewException();
        if (Refusal is not null) throw new InvalidOperationException(Refusal);
        if (LostResponse is not null) throw LostResponse.NewException();
    }

    /// <summary>The waits of this call, after the work is done.</summary>
    public async Task Wait(CancellationToken cancel)
    {
        if (Answer is { DelayMs: > 0 } a) await Answers!.Release.Wait(a.DelayMs, cancel).ConfigureAwait(false);
        if (Latency is not null) await Latency.Release.Wait(Latency.Spec.LatencyMs, cancel).ConfigureAwait(false);
    }
}

/// <summary>
/// The mock of one registration. Every forwarder of the registration, whenever and in
/// whatever scope it was created, reads this one object at each call; changing it
/// therefore changes services that already exist.
/// </summary>
internal sealed class ServiceMock
{
    public const int MaxDelayMs = 120_000; // as internal/mocks
    private const int MaxFaults = 20;

    /// <param name="Refuse">A member without an answer fails in place of reaching the real service.</param>
    private sealed record State(ImmutableDictionary<(Type, int), Answers> Answers, bool Refuse, ImmutableList<((Type, int)? Member, Fault Fault)> Faults)
    {
        public static readonly State Real = new(ImmutableDictionary<(Type, int), Answers>.Empty, false, []);
        public bool Mocked => Refuse || !Answers.IsEmpty;
    }

    private readonly Type _service;
    private readonly IReadOnlySet<string> _taken;
    private readonly ConcurrentDictionary<string, ServiceMock> _closed = new();
    private State _state = State.Real;
    private int _created;

    public string Name { get; }
    public CallLog Log { get; }
    public IReadOnlyList<Member> Members { get; }
    public int Created => _created;
    public IEnumerable<ServiceMock> Closed => _closed.Values;

    /// <param name="taken">Names of closed registrations, which a closing of an open one must not share.</param>
    public ServiceMock(string name, Type service, CallLog log, IReadOnlySet<string> taken)
    {
        (Name, _service, Log, _taken) = (name, service, log, taken);
        Member[] members = [.. Mockable.Members(service).Where(m => !AlwaysReal(m)).Select(m =>
            new Member($"{Plain(m)}({string.Join(", ", m.GetParameters().Select(p => TypeNames.Of(p.ParameterType.IsByRef ? p.ParameterType.GetElementType()! : p.ParameterType)))})", Plain(m), m))];
        var twice = members.GroupBy(m => m.Signature).Where(g => g.Count() > 1).Select(g => g.Key).ToHashSet();
        Members = [.. members.Select(m => twice.Contains(m.Signature) ? m with { Signature = $"{TypeNames.Of(m.Method.DeclaringType!)}.{m.Signature}" } : m)];
    }

    private static string Plain(MethodInfo m) => m.IsSpecialName && m.Name.StartsWith("get_", StringComparison.Ordinal) ? m.Name[4..] : m.Name;

    /// <summary>Disposal, property setters and event accessors: a window that cannot subscribe or be closed is no state worth testing.</summary>
    private static bool AlwaysReal(MethodInfo m) => IsDispose(m) || (m.IsSpecialName && !m.Name.StartsWith("get_", StringComparison.Ordinal));

    private static bool IsSetter(MethodInfo m) => m.IsSpecialName && m.Name.StartsWith("set_", StringComparison.Ordinal);

    public static bool IsDispose(MethodInfo m) => m.DeclaringType == typeof(IDisposable) || m.DeclaringType == typeof(IAsyncDisposable);

    /// <summary>The mock of one closing of an open generic, such as IRepository&lt;Order&gt;, made when the app first uses it.</summary>
    public ServiceMock ClosedFor(Type closed) => _closed.GetOrAdd(ClosedName(closed), n => new ServiceMock(n, closed, Log, _taken));
    private string Number => Name.IndexOf('#') is >= 0 and var i ? Name[i..] : "";
    private string ClosedName(Type closed) => TypeNames.Of(closed) is var n && _taken.Contains(n) ? $"{n} (open){Number}" : n + Number;

    /// <summary>Whether the name is of a closing of this open interface.</summary>
    public bool CouldClose(string name) => _service.IsGenericTypeDefinition && name.StartsWith(Name[..(Name.IndexOf('<') + 1)], StringComparison.Ordinal);

    public object CreateForwarder(Type service, Func<object> real)
    {
        Interlocked.Increment(ref _created);
        // With a mock in place the real service is created on its first forwarded
        // call, so that a mocked service whose backend is missing can be created.
        // Otherwise it is created now, as it would be without agnt.
        // PublicationOnly: a constructor that failed is tried again, as the container would.
        var lazy = new Lazy<object>(() => Guarded(real), LazyThreadSafetyMode.PublicationOnly);
        if (!Volatile.Read(ref _state).Mocked) _ = lazy.Value;
        return Forwarder.Create(service, this, lazy);
    }

    [ThreadStatic] private static List<ServiceMock>? _creating;

    /// <summary>The container cannot see a circular dependency through a factory, and would recurse without end.</summary>
    private object Guarded(Func<object> real)
    {
        var creating = _creating ??= [];
        if (creating.Contains(this)) throw new InvalidOperationException($"A circular dependency was detected: {string.Join(" -> ", creating.Append(this).Select(m => m.Name))}");
        creating.Add(this);
        try { return real(); }
        finally { creating.Remove(this); }
    }

    public CallPlan? Plan(MethodInfo method)
    {
        var s = Volatile.Read(ref _state);
        if (ReferenceEquals(s, State.Real)) return null;
        // Setting a property is work, which a refusing mock must not pass on.
        if (AlwaysReal(method)) return s.Refuse && IsSetter(method) ? new CallPlan(null, Refusal(method), null, null, null) : null;
        var key = Member.Key(method);
        s.Answers.TryGetValue(key, out var answers);
        var refusal = s.Refuse && answers is null ? Refusal(method) : null;
        Fault? Hit(string type) => s.Faults.Where(f => f.Fault.Spec.Type == type && (f.Member is null || f.Member == key)).Select(f => f.Fault).FirstOrDefault(f => f.TryHit());
        // The order internal/mocks acts in: fail, else work and lose the answer; latency holds whatever there is.
        var exception = Hit("exception");
        var lost = exception is null && refusal is null ? Hit("lost_response") : null;
        var plan = new CallPlan(answers, refusal, exception, lost, Hit("latency"));
        return plan is { Answers: null, Refusal: null, Exception: null, LostResponse: null, Latency: null } ? null : plan;
    }

    private string Refusal(MethodInfo m) => $"agnt: {m.Name} has no answer, and the mock of {Name} refuses such calls. The real service was not called";

    /// <summary>Gives a member its answers, or says what becomes of the members without one, or both. All of it or nothing.</summary>
    /// <param name="unanswered">"real" or "refuse"; null leaves it as it is.</param>
    /// <param name="keepSame">Keeps an answer that is the same as the new one, with its turn and the calls that wait on it.</param>
    public void SetAnswers(string? member, Answer[]? responses, string? unanswered, bool keepSame)
    {
        NotOpen();
        if (unanswered is not (null or "real" or "refuse")) throw new MockException($"unanswered is real or refuse, not {unanswered}");
        if (member is null && (unanswered is null || responses is not null)) throw new MockException("answer needs member");
        // With unanswered, a member without responses would say nothing about the member.
        var (key, answers) = member is null ? default : Read(member, responses ?? []);
        Change(s => s with
        {
            Refuse = unanswered is null ? s.Refuse : unanswered == "refuse",
            Answers = answers is null || (keepSame && s.Answers.TryGetValue(key, out var old) && old.SameAs(answers)) ? s.Answers : s.Answers.SetItem(key, answers),
        });
    }

    private ((Type, int) Key, Answers? Answers) Read(string member, Answer[] responses)
    {
        var m = FindMember(member);
        if (m.Method.GetParameters().Any(p => p.ParameterType.IsByRef)) throw new MockException($"{m.Signature} has an out or ref parameter, which an answer cannot fill; it can still have a fault");
        if (responses.Length == 0) throw new MockException("give at least one response");
        var shape = ReturnShape.Of(m.Method);
        foreach (var r in responses)
        {
            if (r.DelayMs is < 0 or > MaxDelayMs) throw new MockException($"delay_ms must be between 0 and {MaxDelayMs}");
            shape.Check(r.Value, m);
        }
        return (Member.Key(m.Method), new Answers(responses));
    }

    /// <param name="id">agnt's name for the fault. One that is in place already stays as it is, with the hits it has left.</param>
    public void AddFault(string id, string? member, FaultSpec spec)
    {
        NotOpen();
        var exception = spec.Check();
        (Type, int)? key = member is null ? null : Member.Key(FindMember(member).Method);
        var fault = new Fault(id, spec, exception);
        Change(s => s.Faults.Any(f => f.Fault.Id == id) ? s : s.Faults.Count >= MaxFaults
            ? throw new MockException($"{Name} already has {MaxFaults} faults; clear them first")
            : s with { Faults = s.Faults.Add((key, fault)) });
    }

    /// <summary>Removes one fault, or every answer and fault: the real service answers again.</summary>
    public void Clear(string? faultId)
    {
        if (faultId is null) { Change(_ => State.Real); return; }
        Change(s =>
        {
            var left = s.Faults.RemoveAll(f => f.Fault.Id == faultId);
            if (left.Count == s.Faults.Count) throw new MockException($"{Name} has no fault {faultId}");
            return left.IsEmpty && !s.Mocked ? State.Real : s with { Faults = left };
        });
    }

    private void Change(Func<State, State> change)
    {
        State before, after;
        do { before = Volatile.Read(ref _state); after = change(before); }
        while (Interlocked.CompareExchange(ref _state, after, before) != before);
        // What is gone lets go of the calls that wait on it.
        foreach (var a in before.Answers.Values.Except(after.Answers.Values)) a.Release.Set();
        foreach (var f in before.Faults.Select(f => f.Fault).Except(after.Faults.Select(f => f.Fault))) f.Release.Set();
    }

    private Member FindMember(string name)
    {
        var found = Members.Where(m => m.Signature == name || m.Name == name).ToList();
        return found.Count switch
        {
            1 => found[0],
            0 => throw new MockException($"{Name} has no member {name}. It has: {string.Join("; ", Members.Select(m => m.Signature))}"),
            _ => throw new MockException($"{name} has {found.Count} overloads; name one: {string.Join("; ", found.Select(m => m.Signature))}"),
        };
    }

    private void NotOpen()
    {
        if (_service.IsGenericTypeDefinition) throw new MockException($"{Name} is an open generic; name one closing of it. Used so far: {string.Join(", ", _closed.Keys.DefaultIfEmpty("none"))}");
    }
}
