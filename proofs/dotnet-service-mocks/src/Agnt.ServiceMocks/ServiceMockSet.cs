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
        var names = _services.Where(d => !d.IsKeyedService).GroupBy(d => d.ServiceType).ToDictionary(g => g.Key, g => g.Count());
        var nth = new Dictionary<Type, int>();
        for (var i = 0; i < _services.Count; i++)
        {
            var d = _services[i];
            var reason = Mockable.WhyNot(d);
            if (reason is not null)
            {
                _registrations.Add(new(d, null, reason));
                _seen.Add(d);
                continue;
            }
            var name = TypeNames.Of(d.ServiceType);
            if (names[d.ServiceType] > 1) name += "#" + (nth[d.ServiceType] = nth.GetValueOrDefault(d.ServiceType) + 1);
            var mock = new ServiceMock(name, d.ServiceType, Log);
            _registrations.Add(new(d, mock, null));

            if (d.ImplementationInstance is { } instance)
            {
                // The container never disposes an instance it was given, so the
                // forwarder is registered as an instance too.
                _services[i] = new ServiceDescriptor(d.ServiceType, mock.CreateForwarder(d.ServiceType, () => instance));
                _seen.Add(_services[i]);
                continue;
            }

            // The original moves to a private key. The container still creates it,
            // injects it, scopes it and disposes it, exactly as before.
            var key = new RealKey(name);
            var type = d.ServiceType;
            ServiceDescriptor real;
            if (d.ImplementationFactory is { } factory)
            {
                real = ServiceDescriptor.DescribeKeyed(type, key, (sp, _) => factory(sp), d.Lifetime);
                _services[i] = ServiceDescriptor.Describe(type, sp => mock.CreateForwarder(type, () => Real(sp, type, key)), d.Lifetime);
            }
            else if (type.IsGenericTypeDefinition)
            {
                real = ServiceDescriptor.DescribeKeyed(type, key, d.ImplementationType!, d.Lifetime);
                _services[i] = ServiceDescriptor.Describe(type, OpenGenericForwarder.Build(type, d.ImplementationType!, mock, key), d.Lifetime);
            }
            else
            {
                real = ServiceDescriptor.DescribeKeyed(type, key, d.ImplementationType!, d.Lifetime);
                _services[i] = ServiceDescriptor.Describe(type, sp => mock.CreateForwarder(type, () => Real(sp, type, key)), d.Lifetime);
            }
            _seen.Add(_services[i]);
            _services.Insert(++i, real);
            _seen.Add(real);
        }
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
        foreach (var r in _registrations)
        {
            if (r.Mock is null) continue;
            if (r.Mock.Name == service) return r.Mock;
            if (r.Mock.ClosedNamed(service) is { } closed) return closed;
        }
        var row = List().FirstOrDefault(r => r.Service == service);
        if (row?.Reason is not null) throw new MockException($"{service} cannot be mocked: {row.Reason}");
        var several = _registrations.Where(r => r.Mock?.Name.StartsWith(service + "#", StringComparison.Ordinal) == true).Select(r => r.Mock!.Name).ToList();
        if (several.Count > 0) throw new MockException($"{service} is registered {several.Count} times; name one of {string.Join(", ", several)}");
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
