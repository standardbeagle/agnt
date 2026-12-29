using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading.Channels;
using Agnt.ServiceMocks;

namespace Agnt.ServiceMocks
{
    // PeerCheck, shared with the service mocks, names the variable in its refusal.
    internal static class AgntConnection { public const string SocketVariable = Agnt.AppHelper.AgntLink.SocketVariable; }
}

namespace Agnt.AppHelper
{
    /// <summary>
    /// The app's connection to agnt. The app dials and never listens. What it
    /// has to say waits in a queue, so the window never waits for agnt.
    /// </summary>
    internal sealed class AgntLink
    {
        public const string SocketVariable = "AGNT_APP_SOCKET";
        public const string TokenVariable = "AGNT_APP_TOKEN";
        private const int MaxText = 8 << 10;
        private static readonly Lazy<AgntLink> One = new(() => new AgntLink());
        private readonly Channel<object> _queue = Channel.CreateBounded<object>(1000);
        private int _dropped;
        private volatile int _recordings;
        private volatile bool _recording; // the steps a person takes; off until agnt asks

        public static AgntLink Get() => One.Value;

        /// <summary>Counts the recordings begun, so that a watcher can leave out what was typed before one.</summary>
        public int Recordings => _recordings;

        private AgntLink() => _ = Task.Run(Run);

        public void Error(string source, Exception e, bool? handled) =>
            Say(new { op = "error", source, type = e.GetType().FullName, message = Cut(e.Message), stack = Cut(e.StackTrace ?? ""), handled });

        public void Error(string source, string message) => Say(new { op = "error", source, message = Cut(message) });

        public void Step(string action, string id, string name, string type, string? value = null, bool secret = false)
        {
            if (_recording) Say(new { op = "step", action, id, name = Cut(name), type, value = secret ? null : value is null ? null : Cut(value), secret });
        }

        private void Say(object message) { if (!_queue.Writer.TryWrite(message)) Interlocked.Increment(ref _dropped); }

        private static string Cut(string s) => s.Length <= MaxText ? s : s[..MaxText] + " (cut by agnt)";

        private async Task Run()
        {
            try
            {
                var path = Environment.GetEnvironmentVariable(SocketVariable)!;
                PeerCheck.Path(path);
                using var socket = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
                using (var patience = new CancellationTokenSource(TimeSpan.FromSeconds(5)))
                {
                    await socket.ConnectAsync(new UnixDomainSocketEndPoint(path), patience.Token);
                    PeerCheck.SameUser(socket); // before a byte is sent or read
                    await ExpectToken(socket, patience.Token);
                }
                await using var stream = new NetworkStream(socket);
                await Send(stream, new { op = "hello", pid = Environment.ProcessId, app = AppDomain.CurrentDomain.FriendlyName });
                _ = Task.Run(() => Listen(stream));
                await foreach (var m in _queue.Reader.ReadAllAsync())
                {
                    await Send(stream, m);
                    if (Interlocked.Exchange(ref _dropped, 0) is > 0 and var n) await Send(stream, new { op = "dropped", count = n });
                }
            }
            catch (Exception e) { Console.Error.WriteLine("agnt: the app helper is off: " + e.Message); }
            finally { _recording = false; _queue.Writer.TryComplete(); }
        }

        private static async Task Send(Stream to, object message) =>
            await to.WriteAsync((byte[])[.. JsonSerializer.SerializeToUtf8Bytes(message), (byte)'\n']);

        /// <summary>agnt proves that it started this app. A process id can be handed on; this cannot be guessed.</summary>
        private static async Task ExpectToken(Socket socket, CancellationToken patience)
        {
            var want = Encoding.ASCII.GetBytes(Environment.GetEnvironmentVariable(TokenVariable) ?? "");
            if (want.Length < 32) throw new RefusedPeerException(TokenVariable + " is missing or too short");
            var got = new byte[want.Length + 1]; // and the end of its line
            for (var n = 0; n < got.Length;)
            {
                var read = await socket.ReceiveAsync(got.AsMemory(n), patience);
                if (read == 0) throw new RefusedPeerException("the program at the other end did not know the token");
                n += read;
            }
            if (!CryptographicOperations.FixedTimeEquals(got.AsSpan(0, want.Length), want) || got[^1] != (byte)'\n')
                throw new RefusedPeerException("the program at the other end did not know the token");
        }

        /// <summary>Two words are understood. Anything else ends the connection.</summary>
        private async Task Listen(Stream from)
        {
            try
            {
                var line = new byte[64];
                var n = 0;
                while (true)
                {
                    if (n == line.Length) throw new IOException("a request was too long");
                    if (await from.ReadAsync(line.AsMemory(n, 1)) == 0) return;
                    if (line[n++] != (byte)'\n') continue;
                    var on = Encoding.ASCII.GetString(line, 0, n - 1) switch
                    {
                        "record on" => true,
                        "record off" => false,
                        _ => throw new IOException("a request was not understood"),
                    };
                    if (on) Interlocked.Increment(ref _recordings); // before the first step may be sent
                    _recording = on;
                    Say(new { op = "recording", on = _recording });
                    n = 0;
                }
            }
            catch (Exception e) { Console.Error.WriteLine("agnt: the app helper stopped listening: " + e.Message); }
            finally { _recording = false; from.Dispose(); }
        }
    }
}
