using System.Net.Sockets;

namespace Agnt.AppHelper;

/// <summary>Where agnt waits for this app, from the variable agnt started it with: launch, token and socket path.</summary>
internal sealed class AgntAddress
{
    public const string Variable = "AGNT_SERVICE_MOCKS";

    /// <summary>Names the process agnt started. No secret.</summary>
    public string Launch { get; }

    /// <summary>The secret only the agnt that started this app can send. Never in a message.</summary>
    public string Token { get; }

    public UnixDomainSocketEndPoint EndPoint { get; }

    private AgntAddress(string launch, string token, string path) => (Launch, Token, EndPoint) = (launch, token, new(path));

    public static AgntAddress Parse(string variable)
    {
        var parts = variable.Split(':', 3); // only the path can hold a colon
        if (parts.Length != 3 || parts[0] == "" || parts[1] == "") throw new RefusedPeerException($"{Variable} is not <launch>:<token>:<socket path>, as agnt sets it");
        PeerCheck.Path(parts[2]);
        return new(parts[0], parts[1], parts[2]);
    }
}
