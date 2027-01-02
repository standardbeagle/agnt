using System.Net.Sockets;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Agnt.AppHelper.Tests;

/// <summary>agnt's end of the socket. It speaks the daemon's protocol, internal/mocks/app_conn.go.</summary>
public sealed class AgntStandIn : IDisposable
{
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(30); // bounds a failure, never paces a test
    private readonly Socket _listener = new(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
    private StreamReader? _reader;
    private NetworkStream? _stream;
    private int _id;

    public string SocketPath { get; }
    public string Token { get; } = Guid.NewGuid().ToString("N");

    /// <summary>What agnt puts into AGNT_SERVICE_MOCKS.</summary>
    public string Variable => $"launch-1:{Token}:{SocketPath}";

    /// <summary>The services the app listed on the latest connection.</summary>
    public JsonArray Services { get; private set; } = [];

    public AgntStandIn(string? path = null)
    {
        SocketPath = path ?? NewPath();
        _listener.Bind(new UnixDomainSocketEndPoint(SocketPath));
        _listener.Listen(1);
    }

    public static string NewPath() => Path.Combine(Path.GetTempPath(), $"agnt-{Guid.NewGuid():N}"[..16] + ".sock");

    /// <summary>True when a program has dialled in and waits to be accepted.</summary>
    public bool Dialled => _listener.Poll(0, SelectMode.SelectRead);

    /// <summary>Takes a connection and the app's hello, and says nothing yet.</summary>
    public async Task<JsonNode> AcceptHello()
    {
        HangUp();
        _stream = new NetworkStream(await _listener.AcceptAsync().WaitAsync(Patience), ownsSocket: true);
        _reader = new StreamReader(_stream);
        var line = await ReadLine() ?? throw new IOException("the app hung up");
        const string verb = "SERVICE-MOCKS;;";
        return line.StartsWith(verb) ? JsonNode.Parse(line[verb.Length..])! : throw new IOException("not the verb: " + line);
    }

    /// <summary>Takes the app's hello, sends the token, the given requests, then "ready". Returns the hello.</summary>
    public async Task<JsonNode> Accept(params object[] first)
    {
        var hello = await AcceptHello();
        Services = (await Ask(new { op = "hello", token = Token }))["services"]!.AsArray();
        foreach (var r in first) await Ask(r);
        await Ask(new { op = "ready" });
        return hello;
    }

    /// <summary>Takes the app's hello and says that there are no mocks for it.</summary>
    public async Task Refuse(string message)
    {
        await AcceptHello();
        await Send(JsonSerializer.Serialize(new { id = 0, op = "refused", message }));
    }

    /// <summary>Sends one request and returns its reply; an error reply throws.</summary>
    public async Task<JsonNode> Ask(object request)
    {
        var node = JsonSerializer.SerializeToNode(request)!.AsObject();
        node["id"] = ++_id;
        await Send(node.ToJsonString());
        var reply = await Read();
        if (reply["id"]!.GetValue<int>() != _id) throw new IOException("not the reply to this request: " + reply);
        if (reply["error"] is { } e) throw new RefusedByApp(e.GetValue<string>());
        // The daemon takes a reply only with ok, but for the list that answers its hello.
        if (reply["ok"]?.GetValue<bool>() != true && node["op"]!.GetValue<string>() != "hello") throw new IOException("neither ok nor error: " + reply);
        return reply;
    }

    public async Task Send(string line) => await _stream!.WriteAsync(System.Text.Encoding.UTF8.GetBytes(line + "\n"));
    public async Task<JsonNode> Read() => JsonNode.Parse(await ReadLine() ?? throw new IOException("the app hung up"))!;

    /// <summary>The app's next line, or null when it has hung up.</summary>
    public async Task<string?> ReadLine() => await _reader!.ReadLineAsync().WaitAsync(Patience);

    public void HangUp() { _stream?.Dispose(); _stream = null; }

    public void Dispose()
    {
        HangUp();
        _listener.Dispose();
        File.Delete(SocketPath);
    }
}

public sealed class RefusedByApp(string message) : Exception(message);
