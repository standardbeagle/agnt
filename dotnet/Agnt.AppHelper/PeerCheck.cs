using System.ComponentModel;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Security.Principal;
using Microsoft.Win32.SafeHandles;

namespace Agnt.AppHelper;

/// <summary>agnt's end of the socket was refused; nothing was read from it.</summary>
internal sealed class RefusedPeerException(string message) : Exception(message);

/// <summary>Only an agnt of the same user, at the same elevation, on this machine, may change this app.</summary>
internal static partial class PeerCheck
{
    /// <summary>A Unix domain socket never leaves the machine; this keeps the path to it from doing so.</summary>
    public static void Path(string path)
    {
        // Windows takes either slash in either place for the start of a network path, and has others, \??\UNC\. There only C:\ will do.
        if (!System.IO.Path.IsPathFullyQualified(path) || path[0] == '\\' || (path[0] == '/' && (OperatingSystem.IsWindows() || (path.Length > 1 && path[1] is '/' or '\\'))))
            throw new RefusedPeerException($"the socket in {AgntAddress.Variable} must be a full path on this machine");
    }

    /// <summary>Asks the operating system who holds the other end. Any doubt is a refusal.</summary>
    public static void SameUser(Socket socket)
    {
        if (OperatingSystem.IsWindows()) Windows(socket);
        else if (OperatingSystem.IsLinux()) Linux(socket);
        else if (OperatingSystem.IsMacOS()) MacOS(socket);
        else throw new RefusedPeerException("who is at the other end of the socket can be checked only on Windows, Linux and macOS");
    }

    private static void Linux(Socket socket)
    {
        var cred = new byte[12]; // struct ucred: pid, uid, gid
        const int SOL_SOCKET = 1, SO_PEERCRED = 17;
        if (socket.GetRawSocketOption(SOL_SOCKET, SO_PEERCRED, cred) != cred.Length) throw new RefusedPeerException("the other end of the socket could not be identified");
        if (BitConverter.ToUInt32(cred, 4) != geteuid()) throw new RefusedPeerException("the socket belongs to another user");
    }

    private static void MacOS(Socket socket)
    {
        // The user who called listen(), as the kernel noted it (LOCAL_PEERCRED).
        if (getpeereid(socket.SafeHandle, out var user, out _) != 0) throw new RefusedPeerException("the other end of the socket could not be identified: " + new Win32Exception(Marshal.GetLastPInvokeError()).Message);
        if (user != geteuid()) throw new RefusedPeerException("the socket belongs to another user");
    }

    [SupportedOSPlatform("windows")]
    private static void Windows(Socket socket)
    {
        const int SIO_AF_UNIX_GETPEERPID = 0x58000100; // afunix.h
        var pid = new byte[4];
        try { socket.IOControl(SIO_AF_UNIX_GETPEERPID, null, pid); }
        catch (SocketException e) { throw new RefusedPeerException("the other end of the socket could not be identified: " + e.Message); }

        using var process = OpenProcess(0x1000 /* PROCESS_QUERY_LIMITED_INFORMATION */, false, BitConverter.ToUInt32(pid));
        if (process.IsInvalid || !OpenProcessToken(process, 0x0008 | 0x0002 /* TOKEN_QUERY | TOKEN_DUPLICATE */, out var token))
            throw new RefusedPeerException("the program at the other end belongs to another user or runs elevated: " + new Win32Exception(Marshal.GetLastPInvokeError()).Message);
        using (token)
        using (var peer = new WindowsIdentity(token.DangerousGetHandle()))
        using (var me = WindowsIdentity.GetCurrent())
        {
            if (peer.User is null || peer.User != me.User) throw new RefusedPeerException("the socket belongs to another user");
            if (Elevated(peer) != Elevated(me)) throw new RefusedPeerException("agnt and the app must both run elevated, or neither");
        }
    }

    [SupportedOSPlatform("windows")]
    private static bool Elevated(WindowsIdentity who) => new WindowsPrincipal(who).IsInRole(WindowsBuiltInRole.Administrator);

    [LibraryImport("libc")]
    private static partial uint geteuid();

    [LibraryImport("libc", SetLastError = true)]
    private static partial int getpeereid(SafeHandle socket, out uint user, out uint group);

    [LibraryImport("kernel32", SetLastError = true)]
    private static partial SafeProcessHandle OpenProcess(uint access, [MarshalAs(UnmanagedType.Bool)] bool inherit, uint pid);

    [LibraryImport("advapi32", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool OpenProcessToken(SafeProcessHandle process, uint access, out SafeAccessTokenHandle token);
}
