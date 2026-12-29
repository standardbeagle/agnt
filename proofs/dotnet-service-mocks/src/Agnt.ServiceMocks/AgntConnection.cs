using System.Net.Sockets;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Agnt.ServiceMocks;

/// <summary>One request from agnt. Data only: no field names code to load or run.</summary>
internal sealed record Request(int Id, string Op, string? Service = null, string? Member = null, Answer[]? Responses = null, FaultSpec? Fault = null, string? FaultId = null);

/// <summary>
/// The app's connection to agnt. The app dials and never listens, so there is no
/// port or pipe for anyone to reach it by. One JSON object per line, both ways.
/// </summary>
internal sealed class AgntConnection : IDisposable
{
    public const string SocketVariable = "AGNT_SERVICE_MOCKS";
    private const int MaxLine = 2 << 20; // as internal/mocks
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(5);
    private static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
    };

    private readonly NetworkStream _stream;
    private readonly TaskCompletionSource _ready = new(TaskCreationOptions.RunContinuationsAsynchronously);

    private AgntConnection(Socket socket) => _stream = new NetworkStream(socket, ownsSocket: true);

    public static AgntConnection Open(string path)
    {
        PeerCheck.Path(path);
        var socket = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
        try
        {
            socket.Connect(new UnixDomainSocketEndPoint(path));
            PeerCheck.SameUser(socket); // before a byte is sent or read
            return new AgntConnection(socket);
        }
        catch { socket.Dispose(); throw; }
    }

    /// <summary>Says hello, takes requests from then on, and returns when agnt has said "ready".</summary>
    public void Start(ServiceMockSet set)
    {
        _stream.WriteTimeout = (int)Patience.TotalMilliseconds;
        Send(new { op = "hello", pid = Environment.ProcessId, app = AppDomain.CurrentDomain.FriendlyName, services = set.List() });
        _ = Task.Run(() => Listen(set));
        if (!_ready.Task.Wait(Patience))
            Console.Error.WriteLine("agnt: agnt did not say it was ready in 5 s; the app goes on, and mocks may come later");
    }

    private void Send(object message) => _stream.Write([.. JsonSerializer.SerializeToUtf8Bytes(message, Json), (byte)'\n']);

    private async Task Listen(ServiceMockSet set)
    {
        try
        {
            var buffer = new byte[4096];
            var held = 0; // bytes of a line whose end has not come yet
            int read;
            while ((read = await _stream.ReadAsync(buffer.AsMemory(held)).ConfigureAwait(false)) > 0)
            {
                var end = held + read;
                var start = 0;
                for (var i = held; i < end; i++)
                {
                    if (buffer[i] != (byte)'\n') continue;
                    Send(Handle(set, buffer.AsSpan(start, i - start)));
                    start = i + 1;
                }
                held = end - start;
                buffer.AsSpan(start, held).CopyTo(buffer);
                if (held < buffer.Length) continue;
                if (held >= MaxLine) throw new IOException("a request from agnt was over 2 MB");
                Array.Resize(ref buffer, buffer.Length * 2);
            }
            Console.Error.WriteLine("agnt: agnt has gone; the mocks stay as they are until the app restarts");
        }
        // Going back to the real services here could send what a mock was holding back.
        catch (ObjectDisposedException) { }
        catch (Exception e) { Console.Error.WriteLine($"agnt: the connection to agnt ended, the mocks stay as they are: {e.Message}"); Dispose(); }
        finally { _ready.TrySetResult(); }
    }

    private object Handle(ServiceMockSet set, ReadOnlySpan<byte> line)
    {
        Request r;
        try { r = JsonSerializer.Deserialize<Request>(line, Json) ?? throw new JsonException("null"); }
        catch (JsonException e) { return new { id = 0, error = "not a request: " + e.Message }; }
        try
        {
            switch (r.Op)
            {
                case "ready": _ready.TrySetResult(); return Ok();
                case "list": return new { id = r.Id, services = set.List() };
                case "log": return new { id = r.Id, calls = set.Log.Calls() };
                case "answer": Mock().SetAnswers(r.Member ?? throw new MockException("answer needs member"), r.Responses ?? []); return Ok();
                case "fault": return new { id = r.Id, fault_id = Mock().AddFault(r.Member, r.Fault ?? throw new MockException("fault needs fault")) };
                case "clear" when r.Service is null && r.FaultId is null: set.ClearAll(); return Ok();
                case "clear": Mock().Clear(r.FaultId); return Ok();
                default: throw new MockException($"unknown op {r.Op}");
            }
        }
        catch (MockException e) { return new { id = r.Id, error = e.Message }; }
        // An app type can throw anything from its constructor or converter.
        catch (Exception e) { return new { id = r.Id, error = $"{e.GetType().Name}: {e.Message}" }; }

        object Ok() => new { id = r.Id, ok = true };
        ServiceMock Mock() => set.Find(r.Service ?? throw new MockException($"{r.Op} needs service"));
    }

    public void Dispose() => _stream.Dispose();
}
