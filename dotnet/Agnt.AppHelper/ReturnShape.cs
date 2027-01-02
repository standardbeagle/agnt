using System.Reflection;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.Json.Serialization.Metadata;

namespace Agnt.AppHelper;

internal enum ReturnKind { Sync, Task, ValueTask, Stream }

/// <summary>How a member returns, and the type of the value an answer supplies (null when it returns nothing).</summary>
internal sealed record ReturnShape(ReturnKind Kind, Type? Value)
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        // A misspelled property is refused, as in internal/mocks.
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        TypeInfoResolver = new DefaultJsonTypeInfoResolver(),
        Converters = { new JsonStringEnumConverter() },
    };

    public static ReturnShape Of(MethodInfo m)
    {
        var t = m.ReturnType;
        if (t == typeof(void)) return new(ReturnKind.Sync, null);
        if (t == typeof(Task)) return new(ReturnKind.Task, null);
        if (t == typeof(ValueTask)) return new(ReturnKind.ValueTask, null);
        if (t.IsGenericType)
        {
            var open = t.GetGenericTypeDefinition();
            var arg = t.GetGenericArguments()[0];
            if (open == typeof(Task<>)) return new(ReturnKind.Task, arg);
            if (open == typeof(ValueTask<>)) return new(ReturnKind.ValueTask, arg);
            if (open == typeof(IAsyncEnumerable<>)) return new(ReturnKind.Stream, arg);
        }
        return new(ReturnKind.Sync, t);
    }

    /// <summary>The answer as the member's own type. A new object each time, so that a caller changing it does not change the mock.</summary>
    public object? Read(JsonElement json, Type type) => json.Deserialize(type, Json);

    public void Check(JsonElement json, Member of)
    {
        var member = of.Signature;
        var given = json.ValueKind != JsonValueKind.Undefined;
        if (Value is null)
        {
            if (given) throw new MockException($"{member} returns nothing; leave value out");
            return;
        }
        if (!given) throw new MockException($"{member} returns {TypeNames.Of(Value)}; give a value");
        if (Value.ContainsGenericParameters) return; // T is known only when the member is called
        var type = Kind == ReturnKind.Stream ? Value.MakeArrayType() : Value;
        try { _ = Read(json, type); }
        catch (Exception e) when (e is JsonException or NotSupportedException or InvalidOperationException)
        {
            throw new MockException($"value cannot be read as {TypeNames.Of(type)}, which {member} returns: {e.Message}");
        }
        if (AnswerFit.Find(json, of.Method, Kind, Json) is { } misfit) throw new MockException($"{misfit} ({member} returns {TypeNames.Of(type)})");
    }
}
