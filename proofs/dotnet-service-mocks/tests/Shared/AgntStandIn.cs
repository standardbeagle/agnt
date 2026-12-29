using System.IO;
using System.Net.Sockets;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Agnt.ServiceMocks.Tests;

/// <summary>agnt's end of the socket, for the proof: the daemon does not speak this yet.</summary>
public sealed class AgntStandIn : IDisposable
{
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(30); // bounds a failure, never paces a test
    private readonly Socket _listener = new(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
    private StreamReader? _reader;
    private NetworkStream? _stream;
    private int _id;

    public string SocketPath { get; } = Path.Combine(Path.GetTempPath(), $"agnt-{Guid.NewGuid():N}"[..16] + ".sock");

    public AgntStandIn()
    {
        _listener.Bind(new UnixDomainSocketEndPoint(SocketPath));
        _listener.Listen(1);
    }

    /// <summary>True when a program has dialled in and waits to be accepted.</summary>
    public bool Dialled => _listener.Poll(0, SelectMode.SelectRead);

    /// <summary>Takes the app's hello, sends the given requests, then "ready". Returns the hello.</summary>
    public async Task<JsonNode> Accept(params object[] first)
    {
        _stream = new NetworkStream(await _listener.AcceptAsync().WaitAsync(Patience), ownsSocket: true);
        _reader = new StreamReader(_stream);
        var hello = await Read();
        foreach (var r in first) await Ask(r);
        await Ask(new { op = "ready" });
        return hello;
    }

    /// <summary>Sends one request and returns its reply; an error reply throws.</summary>
    public async Task<JsonNode> Ask(object request)
    {
        var node = JsonSerializer.SerializeToNode(request)!.AsObject();
        node["id"] = ++_id;
        await Send(node.ToJsonString());
        var reply = await Read();
        if (reply["error"] is { } e) throw new RefusedByApp(e.GetValue<string>());
        return reply;
    }

    public async Task Send(string line) => await _stream!.WriteAsync(System.Text.Encoding.UTF8.GetBytes(line + "\n"));
    public async Task<JsonNode> Read() => JsonNode.Parse(await _reader!.ReadLineAsync().WaitAsync(Patience) ?? throw new IOException("the app hung up"))!;

    public void HangUp() { _stream?.Dispose(); _stream = null; }

    public void Dispose()
    {
        HangUp();
        _listener.Dispose();
        File.Delete(SocketPath);
    }
}

public sealed class RefusedByApp(string message) : Exception(message);
