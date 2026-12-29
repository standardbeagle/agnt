using System.Diagnostics;
using Agnt.ServiceMocks;

namespace Microsoft.Extensions.DependencyInjection;

public static class ServiceMocksExtensions
{
    /// <summary>
    /// Lets agnt mock this app's injected services while it runs. Call it last,
    /// just before the container is built.
    /// </summary>
    /// <remarks>
    /// The compiler removes the call from a build that does not define DEBUG. The
    /// symbol is read where the call is compiled, in the app; a published package
    /// is itself a release build, so "#if DEBUG" in here would never be true.
    /// In a debug build it still does nothing unless agnt started the app.
    /// </remarks>
    [Conditional("DEBUG")]
    public static void UseAgntMocks(this IServiceCollection services)
    {
        var socket = Environment.GetEnvironmentVariable(AgntConnection.SocketVariable);
        if (string.IsNullOrEmpty(socket)) return;
        try
        {
            ServiceMockSet.Install(services, socket);
        }
        catch (Exception e) when (e is RefusedPeerException or IOException or System.Net.Sockets.SocketException or TimeoutException)
        {
            // The app must start without agnt, but never silently.
            Console.Error.WriteLine($"agnt: service mocks are off, the real services answer: {e.Message}");
        }
    }
}
