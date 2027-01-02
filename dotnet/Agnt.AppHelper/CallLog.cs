using System.Diagnostics;

namespace Agnt.AppHelper;

/// <summary>One call to a wrapped service, answered by mock, real, fault or refused (the last two: nothing did the work). It holds no arguments and no values: those can be secrets.</summary>
internal sealed class LoggedCall(string service, string member, string answeredBy, string? fault)
{
    private readonly long _start = Stopwatch.GetTimestamp();
    public string Service => service;
    public string Member => member;
    public string AnsweredBy => answeredBy;
    public string? Fault => fault;
    /// <summary>running, ok, failed, handed over (its end is not seen), not read to the end, or the exception's type.</summary>
    public string Outcome { get; private set; } = "running";
    public long Ms { get; private set; }

    public void End(Exception e) => End(TypeNames.Of(e.GetType()));

    public void End(string outcome)
    {
        Ms = (long)Stopwatch.GetElapsedTime(_start).TotalMilliseconds;
        Outcome = outcome;
    }
}

/// <summary>The latest calls, newest last.</summary>
internal sealed class CallLog
{
    private const int Max = 200;
    private readonly Queue<LoggedCall> _calls = new();

    public LoggedCall Begin(string service, string member, CallPlan? plan)
    {
        var call = new LoggedCall(service, member, plan?.Exception is not null ? "fault" : plan?.Answers is not null ? "mock" : plan?.Refusal is not null ? "refused" : "real", plan?.FaultId);
        lock (_calls)
        {
            _calls.Enqueue(call);
            if (_calls.Count > Max) _calls.Dequeue();
        }
        return call;
    }

    public LoggedCall[] Calls() { lock (_calls) return [.. _calls]; }
}
