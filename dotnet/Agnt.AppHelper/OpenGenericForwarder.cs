using System.Collections.Concurrent;
using System.Reflection;
using System.Reflection.Emit;

namespace System.Runtime.CompilerServices
{
    /// <summary>The runtime knows this attribute by name; DispatchProxy uses it the same way, to implement internal interfaces.</summary>
    [AttributeUsage(AttributeTargets.Assembly, AllowMultiple = true)]
    internal sealed class IgnoresAccessChecksToAttribute(string assemblyName) : Attribute
    {
        public string AssemblyName { get; } = assemblyName;
    }
}

namespace Agnt.AppHelper
{
    /// <summary>
    /// The container only takes a type for an open generic service, never a factory.
    /// This builds that type: class Forwarder&lt;T&gt; : IService&lt;T&gt;, whose members call
    /// the Forwarder of the closed interface, made in its constructor.
    /// </summary>
    internal static class OpenGenericForwarder
    {
        private static readonly ConcurrentDictionary<int, (ServiceMock Mock, RealKey Key)> Registered = new();
        private static int _next;

        /// <summary>Called by the built types.</summary>
        internal static object CreateInner(IServiceProvider sp, int id, RuntimeTypeHandle closed)
        {
            var (mock, key) = Registered[id];
            var type = Type.GetTypeFromHandle(closed)!;
            return mock.ClosedFor(type).CreateForwarder(type, () => ServiceMockSet.Real(sp, type, key));
        }

        public static Type Build(Type service, Type implementation, ServiceMock mock, RealKey key)
        {
            var id = Interlocked.Increment(ref _next);
            Registered[id] = (mock, key);
            var assembly = AssemblyBuilder.DefineDynamicAssembly(new AssemblyName("Agnt.AppHelper.Forwarders" + id), AssemblyBuilderAccess.Run);
            var visible = service.GetInterfaces().Prepend(service).Concat(implementation.GetGenericArguments().SelectMany(p => p.GetGenericParameterConstraints()))
                .Select(t => t.Assembly).Append(typeof(OpenGenericForwarder).Assembly).Select(a => a.GetName().Name!).Distinct();
            var ignores = typeof(System.Runtime.CompilerServices.IgnoresAccessChecksToAttribute).GetConstructor([typeof(string)])!;
            foreach (var name in visible) assembly.SetCustomAttribute(new CustomAttributeBuilder(ignores, [name]));

            var parent = Forwarder.OnlyAsyncDisposable(service) ? typeof(DisposableBase) : typeof(object);
            var tb = assembly.DefineDynamicModule("m").DefineType("Forwarder`" + service.GetGenericArguments().Length, TypeAttributes.Public | TypeAttributes.Sealed, parent);
            var own = tb.DefineGenericParameters([.. service.GetGenericArguments().Select(p => p.Name)]);
            // The constraints of the implementation, which are at least the interface's:
            // the container skips a closing they rule out.
            Constrain(own, implementation.GetGenericArguments(), Map(implementation.GetGenericArguments(), own));

            var serviceMap = Map(service.GetGenericArguments(), own);
            var closed = service.MakeGenericType(own);
            tb.AddInterfaceImplementation(closed);
            var inner = tb.DefineField("inner", closed, FieldAttributes.Private);

            var ctor = tb.DefineConstructor(MethodAttributes.Public, CallingConventions.Standard, [typeof(IServiceProvider)]).GetILGenerator();
            ctor.Emit(OpCodes.Ldarg_0);
            ctor.Emit(OpCodes.Call, parent.GetConstructor([])!);
            ctor.Emit(OpCodes.Ldarg_0);
            ctor.Emit(OpCodes.Ldarg_1);
            ctor.Emit(OpCodes.Ldc_I4, id);
            ctor.Emit(OpCodes.Ldtoken, closed);
            ctor.Emit(OpCodes.Call, typeof(OpenGenericForwarder).GetMethod(nameof(CreateInner), BindingFlags.Static | BindingFlags.NonPublic)!);
            ctor.Emit(OpCodes.Castclass, closed);
            ctor.Emit(OpCodes.Stfld, inner);
            ctor.Emit(OpCodes.Ret);

            var n = 0;
            foreach (var m in Mockable.Members(service)) Forward(tb, inner, m, serviceMap, n++);
            return tb.CreateType();
        }

        private static void Forward(TypeBuilder tb, FieldInfo inner, MethodInfo m, Dictionary<Type, Type> map, int n)
        {
            var mb = tb.DefineMethod($"{m.Name}_{n}", MethodAttributes.Private | MethodAttributes.Virtual | MethodAttributes.Final | MethodAttributes.HideBySig | MethodAttributes.NewSlot);
            var generics = m.GetGenericArguments();
            GenericTypeParameterBuilder[] own = [];
            if (generics.Length > 0)
            {
                own = mb.DefineGenericParameters([.. generics.Select(g => g.Name)]);
                map = new(map);
                for (var i = 0; i < own.Length; i++) map[generics[i]] = own[i];
                Constrain(own, generics, map);
            }
            var ps = m.GetParameters();
            mb.SetSignature(Substitute(m.ReturnType, map), m.ReturnParameter.GetRequiredCustomModifiers(), m.ReturnParameter.GetOptionalCustomModifiers(),
                [.. ps.Select(p => Substitute(p.ParameterType, map))], [.. ps.Select(p => p.GetRequiredCustomModifiers())], [.. ps.Select(p => p.GetOptionalCustomModifiers())]);

            var declaring = Substitute(m.DeclaringType!, map);
            var target = m;
            if (declaring != m.DeclaringType) // an inherited interface may be closed already: IFeed<T> : IObservable<string>
            {
                var open = m.DeclaringType!.GetGenericTypeDefinition().GetMethods(BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance).Single(o => o.MetadataToken == m.MetadataToken);
                target = TypeBuilder.GetMethod(declaring, open);
            }
            var il = mb.GetILGenerator();
            il.Emit(OpCodes.Ldarg_0);
            il.Emit(OpCodes.Ldfld, inner);
            for (var i = 0; i < ps.Length; i++) il.Emit(OpCodes.Ldarg, (short)(i + 1));
            il.Emit(OpCodes.Callvirt, own.Length > 0 ? target.MakeGenericMethod(own) : target);
            il.Emit(OpCodes.Ret);
            tb.DefineMethodOverride(mb, target);
        }

        private static Dictionary<Type, Type> Map(Type[] from, GenericTypeParameterBuilder[] to) => from.Zip(to).ToDictionary(p => p.First, p => (Type)p.Second);

        private static void Constrain(GenericTypeParameterBuilder[] own, Type[] like, Dictionary<Type, Type> map)
        {
            for (var i = 0; i < own.Length; i++)
            {
                own[i].SetGenericParameterAttributes(like[i].GenericParameterAttributes & ~GenericParameterAttributes.VarianceMask);
                var constraints = like[i].GetGenericParameterConstraints();
                foreach (var c in constraints.Where(c => !c.IsInterface)) own[i].SetBaseTypeConstraint(Substitute(c, map));
                own[i].SetInterfaceConstraints([.. constraints.Where(c => c.IsInterface).Select(c => Substitute(c, map))]);
            }
        }

        private static Type Substitute(Type t, Dictionary<Type, Type> map)
        {
            if (map.TryGetValue(t, out var to)) return to;
            if (t.IsByRef) return Substitute(t.GetElementType()!, map).MakeByRefType();
            if (t.IsSZArray) return Substitute(t.GetElementType()!, map).MakeArrayType();
            if (t.IsArray) return Substitute(t.GetElementType()!, map).MakeArrayType(t.GetArrayRank());
            return t.IsGenericType ? t.GetGenericTypeDefinition().MakeGenericType([.. t.GetGenericArguments().Select(a => Substitute(a, map))]) : t;
        }
    }
}
