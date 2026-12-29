using System.Reflection;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Agnt.ServiceMocks;

internal enum ReturnKind { Sync, Task, ValueTask, Stream }

/// <summary>How a member returns, and the type of the value an answer supplies (null when it returns nothing).</summary>
internal sealed record ReturnShape(ReturnKind Kind, Type? Value)
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        // A misspelled property is refused, as in internal/mocks.
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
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
    public object? Read(JsonElement? json, Type type) => json!.Value.Deserialize(type, Json);

    public void Check(JsonElement? json, string member)
    {
        if (Value is null)
        {
            if (json is not null) throw new MockException($"{member} returns nothing; leave value out");
            return;
        }
        if (json is null) throw new MockException($"{member} returns {TypeNames.Of(Value)}; give a value");
        var type = Kind == ReturnKind.Stream ? Value.MakeArrayType() : Value;
        try { _ = Read(json, type); }
        catch (Exception e) when (e is JsonException or NotSupportedException or InvalidOperationException)
        {
            throw new MockException($"value cannot be read as {TypeNames.Of(type)}, which {member} returns: {e.Message}");
        }
    }
}
