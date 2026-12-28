// Package pypiinstall tests the PyPI package's download of the agnt binary.
package pypiinstall

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// fakeRelease runs get_binary_path against a stub of httpx, the package's one
// dependency, that serves a release from memory.
const fakeRelease = `
import hashlib, os, sys, types

class HTTPError(Exception):
    pass

BINARY = b"the binary"
CASE = os.environ["AGNT_TEST_CASE"]

class Response:
    def __init__(self, content):
        self.content = content
    @property
    def text(self):
        return self.content.decode()
    def raise_for_status(self):
        if self.content is None:
            raise HTTPError("404 Not Found")

class Client:
    def __init__(self, **kwargs):
        pass
    def __enter__(self):
        return self
    def __exit__(self, *args):
        return False
    def get(self, url):
        name = url.rsplit("/", 1)[1]
        if name != "SHA256SUMS":
            return Response(BINARY)
        digest = hashlib.sha256(BINARY).hexdigest()
        return Response({
            "match": f"{digest}  {asset}".encode(),
            "mismatch": f"{'0' * 64}  {asset}".encode(),
            "unlisted": f"{digest}  another-asset".encode(),
            "missing": None,
        }[CASE])

sys.modules["httpx"] = types.SimpleNamespace(HTTPError=HTTPError, Client=Client)
import agnt
asset = agnt.get_download_url().rsplit("/", 1)[1]
print(agnt.get_binary_path())
`

func TestDownloadMustMatchSHA256SUMS(t *testing.T) {
	python, err := exec.LookPath("python3")
	if err != nil {
		t.Skip("python3 not on PATH")
	}
	src, err := filepath.Abs(filepath.Join("..", "..", "packaging", "python", "agnt", "src"))
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ name, refusal string }{
		{name: "match"},
		{name: "mismatch", refusal: "Checksum mismatch"},
		{name: "unlisted", refusal: "SHA256SUMS lists no"},
		{name: "missing", refusal: "Cannot verify the download"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			home := t.TempDir()
			cmd := exec.Command(python, "-c", fakeRelease)
			cmd.Env = append(os.Environ(), "AGNT_TEST_CASE="+tc.name, "PYTHONPATH="+src, "PYTHONDONTWRITEBYTECODE=1",
				"HOME="+home, "XDG_CACHE_HOME="+home, "LOCALAPPDATA="+home)
			out, err := cmd.CombinedOutput()
			var files []string
			if werr := filepath.WalkDir(home, func(p string, d os.DirEntry, err error) error {
				if err == nil && !d.IsDir() {
					files = append(files, p)
				}
				return err
			}); werr != nil {
				t.Fatal(werr)
			}
			if tc.refusal == "" {
				if err != nil || len(files) != 1 {
					t.Fatalf("a matching download must install: err=%v files=%v\n%s", err, files, out)
				}
				return
			}
			if err == nil || !strings.Contains(string(out), tc.refusal) {
				t.Fatalf("want a refusal with %q, got err=%v\n%s", tc.refusal, err, out)
			}
			if len(files) != 0 {
				t.Fatalf("a refused download left %v", files)
			}
		})
	}
}
