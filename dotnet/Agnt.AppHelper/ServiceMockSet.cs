using System.Collections.Concurrent;
using System.Reflection;
using Microsoft.Extensions.DependencyInjection;

namespace Agnt.AppHelper;

/// <summary>One row of the list: a registered service, and why it cannot be mocked when it cannot.</summary>
internal sealed record ServiceRow(string Service, string Lifetime, string Implementation, bool Mockable, string? Reason, int Created, string[] Members);

/// <summary>The mocks of one service collection: puts a forwarder before every mockable registration.</summary>
internal sealed class ServiceMockSet : IDisposable
{
    private sealed record Registration(string Name, ServiceDescriptor Original, ServiceMock? Mock, string? Reason);

    private readonly IServiceCollection _services;
    private readonly Type[] _leaveOut;
    private readonly AgntConnection _connection;
    private readonly List<Registration> _registrations = [];
    private readonly HashSet<ServiceDescriptor> _seen = new(ReferenceEqualityComparer.Instance);

    public CallLog Log { get; } = new();

    private ServiceMockSet(IServiceCollection services, Type[] leaveOut, AgntConnection connection) => (_services, _leaveOut, _connection) = (services, leaveOut, connection);

    /// <param name="variable">What agnt put into AGNT_SERVICE_MOCKS.</param>
    /// <param name="pause">How the connection waits before it dials again; the tests replace it.</param>
    public static ServiceMockSet Install(IServiceCollection services, string variable, Type[] leaveOut, Func<TimeSpan, CancellationToken, Task>? pause = null)
    {
        // Dial first: a program that is not this app's agnt leaves the collection untouched.
        var connection = AgntConnection.Open(AgntAddress.Parse(variable), pause ?? Task.Delay);
        var set = new ServiceMockSet(services, leaveOut, connection);
        try
        {
            set.Wrap();
            // Returns when agnt's mocks are in place, before any service is created.
            connection.Serve(set);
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
        foreach (var t in _leaveOut.Where(t => !_services.Any(d => LeftOut(d.ServiceType, t))))
            Console.Error.WriteLine($"agnt: leaveOut names {TypeNames.Of(t)}, which is not registered under that type, so it leaves nothing out");

        var count = _services.GroupBy(NameOf).ToDictionary(g => g.Key, g => g.Count());
        var closed = _services.Where(d => !d.ServiceType.IsGenericTypeDefinition).Select(NameOf).ToHashSet();
        var nth = new Dictionary<string, int>();
        // Built aside and put in place at the end: a failure leaves the app's own registrations.
        var wrapped = new List<ServiceDescriptor>();
        foreach (var d in _services)
        {
            var name = NameOf(d);
            if (count[name] > 1) name += "#" + (nth[name] = nth.GetValueOrDefault(name) + 1);
            var reason = _leaveOut.Any(t => LeftOut(d.ServiceType, t)) ? "left out by the app, in its call of UseAgntMocks" : Mockable.WhyNot(d);
            if (reason is not null)
            {
                _registrations.Add(new(name, d, null, reason));
                wrapped.Add(d);
                continue;
            }
            var mock = new ServiceMock(name, d.ServiceType, Log, closed);
            try
            {
                wrapped.AddRange(InFront(d, mock));
                _registrations.Add(new(name, d, mock, null));
            }
            catch (Exception e) // one odd interface must not cost the app its other mocks
            {
                _registrations.Add(new(name, d, null, "a forwarder for it could not be built: " + e.Message));
                wrapped.Add(d);
            }
        }
        _services.Clear();
        foreach (var d in wrapped) { _services.Add(d); _seen.Add(d); }
    }

    /// <summary>The forwarder's registration, and the original under a private key, where the container still creates, injects, scopes and disposes it.</summary>
    private static IEnumerable<ServiceDescriptor> InFront(ServiceDescriptor d, ServiceMock mock)
    {
        var type = d.ServiceType;
        if (!type.IsGenericTypeDefinition) Forwarder.Create(type, mock, new(() => throw new InvalidOperationException())); // fails now if it ever would
        if ((d.IsKeyedService ? d.KeyedImplementationInstance : d.ImplementationInstance) is { } instance)
        {
            // The container never disposes an instance it was given, so the
            // forwarder is registered as an instance too, and the original not at all.
            var forwarder = mock.CreateForwarder(type, () => instance);
            return [d.IsKeyedService ? new ServiceDescriptor(type, d.ServiceKey, forwarder) : new ServiceDescriptor(type, forwarder)];
        }

        var key = new RealKey(mock.Name);
        if (d.IsKeyedService)
        {
            var (ownKey, make) = (d.ServiceKey, d.KeyedImplementationFactory!); // Mockable.WhyNot refused a type
            return [ServiceDescriptor.DescribeKeyed(type, ownKey, (sp, _) => mock.CreateForwarder(type, () => Real(sp, type, key)), d.Lifetime),
                ServiceDescriptor.DescribeKeyed(type, key, (sp, _) => make(sp, ownKey), d.Lifetime)];
        }
        return [type.IsGenericTypeDefinition
                ? ServiceDescriptor.Describe(type, OpenGenericForwarder.Build(type, d.ImplementationType!, mock, key), d.Lifetime)
                : ServiceDescriptor.Describe(type, sp => mock.CreateForwarder(type, () => Real(sp, type, key)), d.Lifetime),
            d.ImplementationFactory is { } factory
                ? ServiceDescriptor.DescribeKeyed(type, key, (sp, _) => factory(sp), d.Lifetime)
                : ServiceDescriptor.DescribeKeyed(type, key, d.ImplementationType!, d.Lifetime)];
    }

    private static bool LeftOut(Type service, Type leaveOut) => service == leaveOut || (leaveOut.IsGenericTypeDefinition && service.IsGenericType && service.GetGenericTypeDefinition() == leaveOut);

    /// <summary>Shop.IPayment, or Shop.IPayment[card] when it is registered under a key.</summary>
    private static string NameOf(ServiceDescriptor d) => TypeNames.Of(d.ServiceType) + (d.IsKeyedService ? $"[{d.ServiceKey}]" : "");

    internal static object Real(IServiceProvider sp, Type type, RealKey key) => sp.GetRequiredKeyedService(type, key);

    public IReadOnlyList<ServiceRow> List()
    {
        var rows = new List<ServiceRow>();
        foreach (var r in _registrations)
        {
            rows.Add(Row(r.Original, r.Name, r.Reason, r.Mock));
            if (r.Mock is not null)
                rows.AddRange(r.Mock.Closed.Select(c => Row(r.Original, c.Name, null, c)));
        }
        foreach (var late in _services.Where(d => !_seen.Contains(d)))
            rows.Add(Row(late, NameOf(late), "registered after UseAgntMocks; call UseAgntMocks last", null));
        return rows;
    }

    private static ServiceRow Row(ServiceDescriptor d, string name, string? reason, ServiceMock? mock)
    {
        var impl = d.IsKeyedService
            ? d.KeyedImplementationType ?? d.KeyedImplementationInstance?.GetType()
            : d.ImplementationType ?? d.ImplementationInstance?.GetType();
        return new(name, d.Lifetime.ToString().ToLowerInvariant(), impl is null ? "from a factory" : TypeNames.Of(impl),
            reason is null, reason, mock?.Created ?? 0, mock is null ? [] : mock.Members.Select(m => m.Signature).ToArray());
    }

    /// <summary>The mock with this name, or an error that says why there is none.</summary>
    public ServiceMock Find(string service)
    {
        var mocks = _registrations.Where(r => r.Mock is not null).Select(r => r.Mock!).ToList();
        if (mocks.Concat(mocks.SelectMany(m => m.Closed)).FirstOrDefault(m => m.Name == service) is { } found) return found;
        var row = List().FirstOrDefault(r => r.Service == service);
        if (row?.Reason is not null) throw new MockException($"{service} cannot be mocked: {row.Reason}");
        var several = _registrations.Where(r => r.Name.StartsWith(service + "#", StringComparison.Ordinal)).Select(r => r.Name).ToList();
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

    public void Dispose() => _connection.Dispose();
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
        if (!t.IsInterface)
            return $"{TypeNames.Of(t)} is a class, and its callers are bound to it. Register an interface it implements and inject that, or mock what the class calls";
        if (d.IsKeyedService && d.ServiceKey == KeyedService.AnyKey) return "it is registered for any key; register it under each key the app uses";
        if (d.IsKeyedService && d.KeyedImplementationType is not null)
            return "it is registered under a key by its type, and its constructor could be given agnt's key in place of its own. Register it with a factory: (services, key) => new ...";
        if (!d.IsKeyedService && d.ImplementationType is { } type && TakesItsKey(type))
            return $"the constructor of {TypeNames.Of(type)} takes the key it is registered under, and would be given agnt's. Register it with a factory";
        foreach (var m in Members(t))
        {
            if (m.IsStatic) return $"{m.Name} is a static abstract or virtual member, which no instance can stand in for";
            if (m.ReturnType.IsByRef) return $"{m.Name} returns a reference";
            if (m.GetParameters().Select(p => p.ParameterType).Append(m.ReturnType).Any(p => p.IsPointer || p.IsByRefLike || (p.HasElementType && p.GetElementType()!.IsByRefLike)))
                return $"{m.Name} takes or returns a ref struct or pointer, such as Span<T>, which cannot be forwarded";
        }
        return null;
    }

    /// <summary>[ServiceKey], or [FromKeyedServices] with no key, which from .NET 10 on means the same one.</summary>
    private static bool TakesItsKey(Type type) => type.GetConstructors().SelectMany(c => c.GetParameters()).SelectMany(p => p.GetCustomAttributesData())
        .Any(a => a.AttributeType == typeof(ServiceKeyAttribute) || (a.AttributeType == typeof(FromKeyedServicesAttribute) && a.ConstructorArguments.Count == 0));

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
