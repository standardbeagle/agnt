using System.Collections.Concurrent;
using System.Reflection;
using Microsoft.Extensions.DependencyInjection;

namespace Agnt.ServiceMocks;

/// <summary>One row of the list: a registered service, and why it cannot be mocked when it cannot.</summary>
internal sealed record ServiceRow(string Service, string Lifetime, string Implementation, bool Mockable, string? Reason, int Created, string[] Members);

/// <summary>The mocks of one service collection: puts a forwarder before every mockable registration.</summary>
internal sealed class ServiceMockSet : IDisposable
{
    private sealed record Registration(ServiceDescriptor Original, ServiceMock? Mock, string? Reason);

    private readonly IServiceCollection _services;
    private readonly List<Registration> _registrations = [];
    private readonly HashSet<ServiceDescriptor> _seen = new(ReferenceEqualityComparer.Instance);
    private AgntConnection? _connection;

    public CallLog Log { get; } = new();

    private ServiceMockSet(IServiceCollection services) => _services = services;

    public static ServiceMockSet Install(IServiceCollection services, string socket)
    {
        // Connect and check the peer first: a refused peer leaves the collection untouched.
        var connection = AgntConnection.Open(socket);
        var set = new ServiceMockSet(services);
        try
        {
            set.Wrap();
            set._connection = connection;
            // agnt may send mocks before "ready", so that they are in place before
            // any service is created.
            connection.Start(set);
        }
        catch
        {
            connection.Dispose();
            throw;
        }
        return set;
    }

    private void Wrap()
    {
        var count = _services.Where(d => !d.IsKeyedService).GroupBy(d => d.ServiceType).ToDictionary(g => g.Key, g => g.Count());
        var closed = count.Keys.Where(t => !t.IsGenericTypeDefinition).Select(TypeNames.Of).ToHashSet();
        var nth = new Dictionary<Type, int>();
        // Built aside and put in place at the end: a failure leaves the app's own registrations.
        var wrapped = new List<ServiceDescriptor>();
        foreach (var d in _services)
        {
            var reason = Mockable.WhyNot(d);
            if (reason is not null)
            {
                _registrations.Add(new(d, null, reason));
                wrapped.Add(d);
                continue;
            }
            var type = d.ServiceType;
            var number = count[type] > 1 ? "#" + (nth[type] = nth.GetValueOrDefault(type) + 1) : "";
            var mock = new ServiceMock(TypeNames.Of(type) + number, type, Log, closed);
            _registrations.Add(new(d, mock, null));

            if (d.ImplementationInstance is { } instance)
            {
                // The container never disposes an instance it was given, so the
                // forwarder is registered as an instance too.
                wrapped.Add(new ServiceDescriptor(type, mock.CreateForwarder(type, () => instance)));
                continue;
            }

            // The original moves to a private key. The container still creates it,
            // injects it, scopes it and disposes it.
            var key = new RealKey(mock.Name);
            wrapped.Add(type.IsGenericTypeDefinition
                ? ServiceDescriptor.Describe(type, OpenGenericForwarder.Build(type, d.ImplementationType!, mock, key), d.Lifetime)
                : ServiceDescriptor.Describe(type, sp => mock.CreateForwarder(type, () => Real(sp, type, key)), d.Lifetime));
            wrapped.Add(d.ImplementationFactory is { } factory
                ? ServiceDescriptor.DescribeKeyed(type, key, (sp, _) => factory(sp), d.Lifetime)
                : ServiceDescriptor.DescribeKeyed(type, key, d.ImplementationType!, d.Lifetime));
        }
        _services.Clear();
        foreach (var d in wrapped) { _services.Add(d); _seen.Add(d); }
    }

    internal static object Real(IServiceProvider sp, Type type, RealKey key) => sp.GetRequiredKeyedService(type, key);

    public IReadOnlyList<ServiceRow> List()
    {
        var rows = new List<ServiceRow>();
        foreach (var r in _registrations)
        {
            rows.Add(Row(r.Original, r.Mock?.Name, r.Reason, r.Mock));
            if (r.Mock is not null)
                rows.AddRange(r.Mock.Closed.Select(c => Row(r.Original, c.Name, null, c)));
        }
        foreach (var late in _services.Where(d => !_seen.Contains(d)))
            rows.Add(Row(late, null, "registered after UseAgntMocks; call UseAgntMocks last", null));
        return rows;
    }

    private static ServiceRow Row(ServiceDescriptor d, string? name, string? reason, ServiceMock? mock)
    {
        var impl = d.IsKeyedService
            ? d.KeyedImplementationType ?? d.KeyedImplementationInstance?.GetType()
            : d.ImplementationType ?? d.ImplementationInstance?.GetType();
        return new(name ?? TypeNames.Of(d.ServiceType), d.Lifetime.ToString().ToLowerInvariant(), impl is null ? "from a factory" : TypeNames.Of(impl),
            reason is null, reason, mock?.Created ?? 0, mock is null ? [] : mock.Members.Select(m => m.Signature).ToArray());
    }

    /// <summary>The mock with this name, or an error that says why there is none.</summary>
    public ServiceMock Find(string service)
    {
        var mocks = _registrations.Where(r => r.Mock is not null).Select(r => r.Mock!).ToList();
        if (mocks.Concat(mocks.SelectMany(m => m.Closed)).FirstOrDefault(m => m.Name == service) is { } found) return found;
        var row = List().FirstOrDefault(r => r.Service == service);
        if (row?.Reason is not null) throw new MockException($"{service} cannot be mocked: {row.Reason}");
        var several = _registrations.Where(r => r.Mock?.Name.StartsWith(service + "#", StringComparison.Ordinal) == true).Select(r => r.Mock!.Name).ToList();
        if (several.Count > 0) throw new MockException($"{service} is registered {several.Count} times; name one of {string.Join(", ", several)}");
        if (mocks.FirstOrDefault(m => m.CouldClose(service)) is { } open)
            throw new MockException($"the app has not used {service} yet, so its types are not known; open the window that uses it first. Used so far: {string.Join(", ", open.Closed.Select(c => c.Name).DefaultIfEmpty("none"))}");
        throw new MockException($"no service {service} is registered; list shows them");
    }

    public void ClearAll()
    {
        foreach (var r in _registrations)
        {
            r.Mock?.Clear(null);
            foreach (var c in r.Mock?.Closed ?? []) c.Clear(null);
        }
    }

    public void Dispose() => _connection?.Dispose();
}

/// <summary>The private key a real service is registered under. Compared by reference.</summary>
internal sealed class RealKey(string name)
{
    public override string ToString() => "agnt: the real " + name;
}

/// <summary>Something agnt asked for that cannot be done; the message goes back to agnt.</summary>
internal sealed class MockException(string message) : Exception(message);

internal static class Mockable
{
    /// <summary>Why a registration cannot be mocked, or null when it can.</summary>
    public static string? WhyNot(ServiceDescriptor d)
    {
        var t = d.ServiceType;
        if (IsFramework(t)) return "part of .NET or Microsoft.Extensions; replacing it could stop the app";
        if (d.IsKeyedService) return "keyed services are not covered by this proof";
        if (!t.IsInterface)
            return $"{TypeNames.Of(t)} is a class, and its callers are bound to it. Register an interface it implements and inject that, or mock what the class calls";
        foreach (var m in Members(t))
        {
            if (m.IsStatic && m.IsAbstract) return $"{m.Name} is a static abstract member, which no instance can stand in for";
            if (m.ReturnType.IsByRef) return $"{m.Name} returns a reference";
            if (m.GetParameters().Select(p => p.ParameterType).Append(m.ReturnType).Any(p => p.IsPointer || p.IsByRefLike || (p.HasElementType && p.GetElementType()!.IsByRefLike)))
                return $"{m.Name} takes or returns a ref struct or pointer, such as Span<T>, which cannot be forwarded";
        }
        return null;
    }

    public static IEnumerable<MethodInfo> Members(Type t) =>
        t.GetInterfaces().Prepend(t).SelectMany(i => i.GetMethods(BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance | BindingFlags.Static))
            .Where(m => m.IsVirtual || m.IsAbstract).Where(m => !m.IsPrivate && !m.IsFinal);

    private static bool IsFramework(Type t)
    {
        var name = t.Assembly.GetName().Name ?? "";
        return name is "System" or "mscorlib" or "netstandard" || name.StartsWith("System.", StringComparison.Ordinal) || name.StartsWith("Microsoft.", StringComparison.Ordinal);
    }
}

internal static class TypeNames
{
    /// <summary>A type as C# writes it with its namespace: Shop.IRepository&lt;Shop.Order&gt;.</summary>
    public static string Of(Type t)
    {
        if (t.IsGenericParameter) return t.Name;
        if (t.IsArray) return Of(t.GetElementType()!) + "[]";
        var name = (t.IsGenericType ? t.GetGenericTypeDefinition().FullName : t.FullName) ?? t.Name;
        name = System.Text.RegularExpressions.Regex.Replace(name, "`[0-9]+", "").Replace('+', '.');
        return t.IsGenericType ? $"{name}<{string.Join(", ", t.GetGenericArguments().Select(Of))}>" : name;
    }
}
