using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.Json.Serialization.Metadata;

namespace Agnt.AppHelper;

/// <summary>agnt said why it has no mocks for this app. It may have some later.</summary>
internal sealed class NoMocksException(string message) : Exception(message);

/// <summary>
/// One connection to agnt: a JSON object per line, both ways. The protocol is in
/// docs/design/2026-12-29-dotnet-service-mocks.md § 8.
/// </summary>
internal sealed class AgntLine : IDisposable
{
    private const int MaxLine = 2 << 20; // as internal/mocks
    private static readonly TimeSpan WritePatience = TimeSpan.FromSeconds(5);
    public static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        TypeInfoResolver = new DefaultJsonTypeInfoResolver(), // a project that is published trimmed has no default one, in debug builds too
    };

    private readonly NetworkStream _stream;
    private byte[] _buffer = new byte[4096];
    private int _held; // bytes in _buffer that are not read as a line yet

    /// <summary>The id of agnt's hello, which the list of services answers.</summary>
    public long HelloId { get; private set; }

    private AgntLine(Socket socket) => _stream = new NetworkStream(socket, ownsSocket: true);

    /// <summary>
    /// Connects and makes sure who is at the other end: first the operating system says
    /// whose program it is, then that program sends the token this app was started with.
    /// Until then it learns only the app's name, its process and the launch.
    /// </summary>
    public static async Task<AgntLine> Dial(AgntAddress address, CancellationToken cancel)
    {
        var socket = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
        try
        {
            await socket.ConnectAsync(address.EndPoint, cancel).ConfigureAwait(false);
            PeerCheck.SameUser(socket); // before a byte is sent or read
            var line = new AgntLine(socket);
            await line.Write("SERVICE-MOCKS;;", new { op = "hello", launch = address.Launch, pid = Environment.ProcessId, app = AppDomain.CurrentDomain.FriendlyName }, cancel).ConfigureAwait(false);
            var hello = (await line.Read(cancel).ConfigureAwait(false)).Deserialize<Request>(Json)!;
            if (hello.Op == "refused") throw new NoMocksException(hello.Message ?? "no reason given");
            if (hello.Op != "hello" || !CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(hello.Token ?? ""), Encoding.UTF8.GetBytes(address.Token)))
                throw new RefusedPeerException("the program at the other end is not the agnt that started this app: it did not send the app's token");
            line.HelloId = hello.Id;
            return line;
        }
        catch { socket.Dispose(); throw; }
    }

    public Task Write(object message, CancellationToken cancel) => Write("", message, cancel);

    private async Task Write(string verb, object message, CancellationToken cancel)
    {
        using var late = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        late.CancelAfter(WritePatience);
        try { await _stream.WriteAsync((byte[])[.. Encoding.UTF8.GetBytes(verb), .. JsonSerializer.SerializeToUtf8Bytes(message, Json), (byte)'\n'], late.Token).ConfigureAwait(false); }
        catch (OperationCanceledException) when (!cancel.IsCancellationRequested) { throw new TimeoutException($"agnt did not read for {WritePatience.TotalSeconds} s"); }
    }

    /// <summary>The next line. Whatever is not a JSON object ends the connection: a daemon that is stopping can answer in its own IPC protocol.</summary>
    public async Task<JsonElement> Read(CancellationToken cancel)
    {
        var looked = 0;
        while (true)
        {
            var end = Array.IndexOf(_buffer, (byte)'\n', looked, _held - looked);
            if (end >= 0)
            {
                try
                {
                    var line = JsonSerializer.Deserialize<JsonElement>(_buffer.AsSpan(0, end), Json);
                    return line.ValueKind == JsonValueKind.Object ? line : throw new InvalidDataException("agnt sent a line that is not a request");
                }
                catch (JsonException) { throw new InvalidDataException("agnt sent a line that is not JSON"); }
                finally
                {
                    _held -= end + 1;
                    _buffer.AsSpan(end + 1, _held).CopyTo(_buffer);
                }
            }
            looked = _held;
            if (_held > MaxLine) throw new InvalidDataException("a request from agnt was over 2 MB");
            if (_held == _buffer.Length) Array.Resize(ref _buffer, _buffer.Length * 2);
            var read = await _stream.ReadAsync(_buffer.AsMemory(_held), cancel).ConfigureAwait(false);
            if (read == 0) throw new EndOfStreamException("agnt closed it");
            _held += read;
        }
    }

    public void Dispose() => _stream.Dispose();
}
