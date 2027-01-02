using System.Diagnostics;
using Agnt.AppHelper;

namespace Microsoft.Extensions.DependencyInjection;

public static class AgntMocksServiceCollectionExtensions
{
    /// <summary>What the one call in this process set up. agnt knows an app by its process, so there can be no second.</summary>
    internal static ServiceMockSet? Installed;

    /// <summary>
    /// Lets agnt mock this app's injected services while it runs. Call it last,
    /// just before the container is built.
    /// </summary>
    /// <param name="services">The app's services.</param>
    /// <param name="leaveOut">
    /// Services agnt must not touch, such as one the app casts to its implementation.
    /// An open generic, typeof(IRepository&lt;&gt;), leaves out its closed registrations too.
    /// </param>
    /// <remarks>
    /// The compiler removes the call from a build that does not define DEBUG. The
    /// symbol is read where the call is compiled, in the app; a published package
    /// is itself a release build, so "#if DEBUG" in here would never be true.
    /// In a debug build it still does nothing unless agnt started the app.
    /// </remarks>
    [Conditional("DEBUG")]
    public static void UseAgntMocks(this IServiceCollection services, params Type[] leaveOut)
    {
        var variable = Environment.GetEnvironmentVariable(AgntAddress.Variable);
        if (string.IsNullOrEmpty(variable)) return;
        try
        {
            if (Installed is not null) throw new InvalidOperationException("UseAgntMocks was called before in this app, and only the first call's services can be mocked");
            Installed = ServiceMockSet.Install(services, variable, leaveOut);
        }
        catch (Exception e)
        {
            // Whatever went wrong here is agnt's, and the app must start all the same,
            // but never silently.
            Console.Error.WriteLine($"agnt: the mocks are off for these services, the real ones answer: {e.Message}");
        }
    }
}
