using System.Reflection;
using System.Text.Json;
using System.Text.Json.Serialization.Metadata;

namespace Agnt.AppHelper;

/// <summary>
/// Finds what the serializer lets through though the app's types do not take it:
/// a null where they say there is never one, Order and not Order?, at which the app
/// would fail later, in code that is right; and a value for a property nobody can set,
/// which would be dropped. Types compiled without nullable annotations allow every null.
/// </summary>
internal static class AnswerFit
{
    private const BindingFlags All = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance | BindingFlags.Static;

    /// <summary>What does not fit and where, such as value[0].customer, or null when all does.</summary>
    public static string? Find(JsonElement json, MethodInfo method, ReturnKind kind, JsonSerializerOptions options)
    {
        // A project that is published trimmed has no nullable annotations at run time.
        if (AppContext.TryGetSwitch("System.Reflection.NullabilityInfoContext.IsSupported", out var kept) && !kept) return null;
        var walk = new Walk(new NullabilityInfoContext(), options);
        var returns = walk.Nulls.Create(method.ReturnParameter);
        var declared = Definition(method).ReturnType;
        if (kind is ReturnKind.Sync) return walk.In(json, returns, declared, "value");
        (returns, declared) = (returns.GenericTypeArguments[0], declared.GetGenericArguments()[0]);
        return kind is ReturnKind.Stream ? walk.Each(json, returns, declared, "value") : walk.In(json, returns, declared, "value");
    }

    private sealed record Walk(NullabilityInfoContext Nulls, JsonSerializerOptions Options)
    {
        /// <param name="declared">
        /// The type as written in the source. Where that is a bare T, whether it may be
        /// null was for the closing to say, IRepository&lt;Order?&gt;, and .NET does not keep that,
        /// nor for what is inside T.
        /// </param>
        public string? In(JsonElement json, NullabilityInfo info, Type declared, string path)
        {
            switch (json.ValueKind)
            {
                case JsonValueKind.Null:
                    return !info.Type.IsValueType && !declared.IsGenericParameter && info.ReadState == NullabilityState.NotNull && info.WriteState != NullabilityState.Nullable ? $"{path} is null, which the type there does not allow" : null;
                case JsonValueKind.Array:
                    if (info.ElementType is { } element) return Each(json, element, declared.IsArray ? declared.GetElementType()! : declared, path);
                    return info.GenericTypeArguments is [var item] ? Each(json, item, Argument(declared, 0, item), path) : null;
                case JsonValueKind.Object:
                    var type = Options.GetTypeInfo(info.Type);
                    if (type.Kind is JsonTypeInfoKind.Dictionary)
                        return info.GenericTypeArguments is [_, var value] ? First(json.EnumerateObject(), p => In(p.Value, value, Argument(declared, 1, value), $"{path}.{p.Name}")) : null;
                    return First(json.EnumerateObject(), p => type.Properties.FirstOrDefault(t => string.Equals(t.Name, p.Name, StringComparison.OrdinalIgnoreCase)) switch
                    {
                        { Set: null } member when !InConstructor(info.Type, member) => $"{path}.{p.Name} cannot be set: {TypeNames.Of(info.Type)} has no public setter or constructor parameter for it",
                        { AttributeProvider: PropertyInfo member } => In(p.Value, Nulls.Create(member), Definition(member).PropertyType, $"{path}.{p.Name}"),
                        { AttributeProvider: FieldInfo member } => In(p.Value, Nulls.Create(member), Definition(member).FieldType, $"{path}.{p.Name}"),
                        _ => null,
                    });
                default: return null;
            }
        }

        public string? Each(JsonElement json, NullabilityInfo item, Type declared, string path) =>
            json.ValueKind is JsonValueKind.Array ? First(json.EnumerateArray().Select((e, i) => (e, i)), at => In(at.e, item, declared, $"{path}[{at.i}]")) : null;

        private static Type Argument(Type declared, int n, NullabilityInfo otherwise) =>
            declared.IsGenericParameter ? declared : declared.IsGenericType ? declared.GetGenericArguments()[n] : otherwise.Type;

        private static bool InConstructor(Type type, JsonPropertyInfo property) =>
            type.GetConstructors(All).Any(c => c.GetParameters().Any(p => string.Equals(p.Name, (property.AttributeProvider as MemberInfo)?.Name ?? property.Name, StringComparison.OrdinalIgnoreCase)));

        private static string? First<T>(IEnumerable<T> items, Func<T, string?> find) => items.Select(find).FirstOrDefault(found => found is not null);
    }

    /// <summary>The member as written in the source, where a type argument is still T.</summary>
    private static T Definition<T>(T member) where T : MemberInfo =>
        member.DeclaringType is { IsConstructedGenericType: true } closed
            ? (T)closed.GetGenericTypeDefinition().GetMembers(All).Single(m => m.MetadataToken == member.MetadataToken && m.MemberType == member.MemberType)
            : member;
}
