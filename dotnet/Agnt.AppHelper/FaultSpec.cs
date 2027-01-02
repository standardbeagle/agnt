namespace Agnt.AppHelper;

/// <summary>
/// A failure put into a mock. The fields are those of internal/mocks FaultSpec
/// where they mean the same; "exception" is what "http_error" is over HTTP.
/// Probability is the chance that a call is hit; 0 is every call.
/// </summary>
internal sealed record FaultSpec(string Type, string? Exception = null, string? Message = null, int LatencyMs = 0, double Probability = 0, long MaxHits = 0)
{
    /// <summary>Refuses a fault that cannot act, and a field its type does not use. Returns how to make its exception.</summary>
    public Func<Exception>? Check()
    {
        if (MaxHits < 0) throw new MockException("max_hits must not be negative");
        if (Probability is not (>= 0 and <= 1)) throw new MockException("probability must be between 0 and 1");
        if (Type != "latency" && LatencyMs != 0) throw new MockException($"latency_ms applies only to a latency fault, not {Type}");
        switch (Type)
        {
            case "latency":
                if (Exception is not null || Message is not null) throw new MockException("exception and message do not apply to a latency fault");
                if (LatencyMs is <= 0 or > ServiceMock.MaxDelayMs) throw new MockException($"a latency fault needs latency_ms between 1 and {ServiceMock.MaxDelayMs}");
                return null;
            case "exception" or "lost_response":
                if (Message?.Length > 500) throw new MockException("message is at most 500 characters");
                return Maker(Exception ?? (Type == "lost_response" ? "System.TimeoutException" : throw new MockException("an exception fault needs exception, such as System.TimeoutException")),
                    Message ?? "agnt fault: " + Type);
            default:
                throw new MockException($"fault type {Type} is not one of exception, latency, lost_response");
        }
    }

    // The only place a name from agnt becomes an object. It is limited to exception
    // types in assemblies the app has already loaded; nothing is loaded for it.
    private static Func<Exception> Maker(string name, string message)
    {
        // GetType would load an assembly named in a type argument: List`1[[X, Some.Assembly]].
        if (name.AsSpan().ContainsAny("[],`")) throw new MockException($"{name}: give the plain full name of an exception type, such as System.TimeoutException");
        var type = AppDomain.CurrentDomain.GetAssemblies().Append(typeof(HttpRequestException).Assembly)
            .Select(a => a.GetType(name, throwOnError: false)).FirstOrDefault(t => t is not null)
            ?? throw new MockException($"no exception type {name} is loaded in the app");
        if (!type.IsSubclassOf(typeof(Exception)) && type != typeof(Exception)) throw new MockException($"{name} is not an exception type");
        if (type.IsAbstract || type.ContainsGenericParameters || type.GetConstructor([typeof(string)]) is not { } ctor)
            throw new MockException($"{name} has no public constructor that takes a message, so agnt cannot make one");
        return () => (Exception)ctor.Invoke([message]);
    }
}
