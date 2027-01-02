using System.Diagnostics;
using System.Text.Json;

namespace Agnt.AppHelper;

/// <summary>One line from agnt. Data only: no field names code to load or run.</summary>
internal sealed record Request(long Id, string Op, string? Token = null, string? Message = null, string? Service = null, string? Member = null,
    Answer[]? Responses = null, string? Unanswered = null, FaultSpec? Fault = null, string? FaultId = null);

/// <summary>
/// Keeps this app connected to agnt. The app dials and never listens, so there is no
/// port or pipe for anyone to reach it by. However a connection ends, the mocks stay
/// as they are: going back to the real services by itself could send what a mock was
/// holding back.
/// </summary>
internal sealed class AgntConnection : IDisposable
{
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(5);
    internal static readonly TimeSpan FirstWait = TimeSpan.FromSeconds(1), WaitAfterRefusal = TimeSpan.FromSeconds(30), LongestWait = TimeSpan.FromMinutes(5);

    private readonly AgntAddress _address;
    private readonly Func<TimeSpan, CancellationToken, Task> _pause;
    private readonly CancellationTokenSource _stop = new();
    private readonly TaskCompletionSource _firstDone = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly long _started = Stopwatch.GetTimestamp();
    private AgntLine? _first;
    private bool _refused; // the last attempt or connection ended with agnt saying it has no mocks for this app
    private string? _said;

    private AgntConnection(AgntAddress address, Func<TimeSpan, CancellationToken, Task> pause) => (_address, _pause) = (address, pause);

    /// <summary>
    /// Dials for the first time. Throws when the program at the other end is not this
    /// user's agnt; one that is not there, or has no mocks yet, is dialled again later.
    /// </summary>
    public static AgntConnection Open(AgntAddress address, Func<TimeSpan, CancellationToken, Task> pause)
    {
        var connection = new AgntConnection(address, pause);
        connection._first = Task.Run(connection.Dial).GetAwaiter().GetResult();
        return connection;
    }

    /// <summary>Serves agnt's requests from now on, and returns when the mocks it has are in place.</summary>
    public void Serve(ServiceMockSet set)
    {
        _ = Task.Run(() => Run(set));
        var left = Patience - Stopwatch.GetElapsedTime(_started);
        if (!_firstDone.Task.Wait(left > TimeSpan.Zero ? left : TimeSpan.Zero))
            Say("agnt did not say it was ready in 5 s; the app goes on, and mocks may come later");
    }

    private async Task Run(ServiceMockSet set)
    {
        var line = _first;
        var wait = FirstWait;
        try
        {
            while (true)
            {
                if (line is not null)
                {
                    var since = Stopwatch.GetTimestamp();
                    using (line) await Serve(line, set).ConfigureAwait(false);
                    // One that held for a while was a good one. Otherwise the waits go on growing.
                    if (Stopwatch.GetElapsedTime(since) > LongestWait) wait = FirstWait;
                }
                _firstDone.TrySetResult();
                if (_refused && wait < WaitAfterRefusal) wait = WaitAfterRefusal;
                await _pause(wait, _stop.Token).ConfigureAwait(false);
                wait = wait * 2 < LongestWait ? wait * 2 : LongestWait;
                try { line = await Dial().ConfigureAwait(false); }
                catch (RefusedPeerException e) { line = null; Say($"refused: {e.Message}. The mocks stay as they are"); }
            }
        }
        catch (Exception) when (_stop.IsCancellationRequested) { }
        catch (Exception e) { Say($"this app is no longer connected to agnt, the mocks stay as they are: {e}"); }
        finally { _firstDone.TrySetResult(); }
    }

    /// <summary>A connection whose other end is this app's agnt, or null when there is none now.</summary>
    private async Task<AgntLine?> Dial()
    {
        using var late = CancellationTokenSource.CreateLinkedTokenSource(_stop.Token);
        late.CancelAfter(Patience);
        _refused = false;
        try { return await AgntLine.Dial(_address, late.Token).ConfigureAwait(false); }
        catch (NoMocksException e) { _refused = true; Say($"agnt has no mocks for this app: {e.Message}"); }
        catch (OperationCanceledException) when (!_stop.IsCancellationRequested) { Say($"agnt did not answer in {Patience.TotalSeconds} s; the app dials again"); }
        catch (Exception e) when (e is not (RefusedPeerException or OperationCanceledException)) { Say($"agnt cannot be reached; the app dials again: {e.Message}"); }
        return null;
    }

    /// <summary>Lists the services, then takes requests until the connection ends.</summary>
    private async Task Serve(AgntLine line, ServiceMockSet set)
    {
        try
        {
            await line.Write(new { id = line.HelloId, services = set.List() }, _stop.Token).ConfigureAwait(false);
            var ready = false;
            while (true)
            {
                var request = await line.Read(_stop.Token).ConfigureAwait(false);
                var reply = Handle(set, request, ref ready);
                await line.Write(reply, _stop.Token).ConfigureAwait(false);
                if (ready && _firstDone.TrySetResult()) _said = null;
                else if (ready && _said is not null) { Say("connected to agnt"); _said = null; }
            }
        }
        catch (NoMocksException e) { _refused = true; Say($"agnt has no mocks for this app: {e.Message}"); }
        catch (Exception e) when (!_stop.IsCancellationRequested) { Say($"the connection to agnt ended, the mocks stay as they are and the app dials again: {e.Message}"); }
    }

    private static object Handle(ServiceMockSet set, JsonElement line, ref bool ready)
    {
        var id = line.TryGetProperty("id", out var i) && i.TryGetInt64(out var n) ? n : 0;
        try
        {
            var r = line.Deserialize<Request>(AgntLine.Json)!;
            ServiceMock Mock() => set.Find(r.Service ?? throw new MockException($"{r.Op} needs service"));
            switch (r.Op)
            {
                case "refused": throw new NoMocksException(r.Message ?? "no reason given");
                case "ready": ready = true; break;
                // What agnt sends before "ready" it may have sent before.
                case "answer": Mock().SetAnswers(r.Member, r.Responses, r.Unanswered, keepSame: !ready); break;
                case "fault": Mock().AddFault(r.FaultId ?? throw new MockException("fault needs fault_id"), r.Member, r.Fault ?? throw new MockException("fault needs fault")); break;
                case "clear" when r.Service is null && r.FaultId is null: set.ClearAll(); break;
                case "clear": Mock().Clear(r.FaultId); break;
                case "list": return new { id, ok = true, services = set.List() };
                case "log": return new { id, ok = true, calls = set.Log.Calls() };
                default: throw new MockException($"unknown op {r.Op}; a newer Agnt.AppHelper package may know it");
            }
            return new { id, ok = true };
        }
        catch (NoMocksException) { throw; }
        catch (MockException e) { return new { id, error = e.Message }; }
        catch (JsonException e) { return new { id, error = "not a request this Agnt.AppHelper package knows: " + e.Message }; }
        // An app type can throw anything from its constructor or converter.
        catch (Exception e) { return new { id, error = $"{e.GetType().Name}: {e.Message}" }; }
    }

    /// <summary>On stderr, where agnt shows it. An app that dials again and again says the same thing once.</summary>
    private void Say(string what)
    {
        if (what == _said) return;
        _said = what;
        Console.Error.WriteLine("agnt: " + what);
    }

    public void Dispose()
    {
        _stop.Cancel();
        _first?.Dispose();
    }
}
