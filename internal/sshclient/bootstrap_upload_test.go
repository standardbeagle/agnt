package sshclient

import (
	"bytes"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// errAfterReader returns n bytes of data then a non-EOF error, simulating
// an aborted upload (dropped connection, local read failure) rather than a
// clean end of input.
type errAfterReader struct {
	data []byte
	n    int
	err  error
}

func (r *errAfterReader) Read(p []byte) (int, error) {
	if r.n <= 0 {
		return 0, r.err
	}
	take := r.n
	if take > len(p) {
		take = len(p)
	}
	if take > len(r.data) {
		take = len(r.data)
	}
	copy(p, r.data[:take])
	r.data = r.data[take:]
	r.n -= take
	return take, nil
}

var errSimulatedAbort = errors.New("simulated upload abort")

func TestUploadFile_SuccessfulUploadIsAtomicAndVerified(t *testing.T) {
	remoteHome := t.TempDir()
	fixture := newFixtureServer(t)
	fixture.onSession = execFixtureHandler(t, remoteHome)
	stop := fixture.serve(t)
	defer stop()

	client := dialFixtureClient(t, fixture).SSH

	content := []byte("#!/bin/sh\necho fake-agnt-binary\n")
	finalPath := filepath.Join(remoteHome, ".local", "bin", "agnt")

	if err := UploadFile(client, strings.NewReader(string(content)), finalPath, 0o755); err != nil {
		t.Fatalf("UploadFile: %v", err)
	}

	got, err := os.ReadFile(finalPath)
	if err != nil {
		t.Fatalf("reading uploaded file: %v", err)
	}
	if string(got) != string(content) {
		t.Errorf("uploaded content = %q, want %q", got, content)
	}

	info, err := os.Stat(finalPath)
	if err != nil {
		t.Fatalf("stat uploaded file: %v", err)
	}
	if info.Mode().Perm() != 0o755 {
		t.Errorf("uploaded file mode = %o, want 0755", info.Mode().Perm())
	}

	// No leftover temp files at the final directory.
	entries, err := os.ReadDir(filepath.Dir(finalPath))
	if err != nil {
		t.Fatalf("reading dir: %v", err)
	}
	if len(entries) != 1 || entries[0].Name() != "agnt" {
		names := make([]string, len(entries))
		for i, e := range entries {
			names[i] = e.Name()
		}
		t.Errorf("expected exactly one file 'agnt' in target dir, got %v", names)
	}
}

func TestWriteUploadTemp_ClosesSessionExactlyOnce(t *testing.T) {
	cases := []struct {
		name    string
		session *closeSpyUploadSession
		src     io.Reader
	}{
		{"success", &closeSpyUploadSession{}, strings.NewReader("content")},
		{"start error", &closeSpyUploadSession{startErr: errors.New("start")}, strings.NewReader("content")},
		{"wait error", &closeSpyUploadSession{waitErr: errors.New("wait")}, strings.NewReader("content")},
		{"source error", &closeSpyUploadSession{}, &errAfterReader{data: []byte("partial"), n: 3, err: errSimulatedAbort}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, _, _ = writeUploadTemp(tc.session, tc.src, "write")
			if tc.session.closeCount != 1 {
				t.Fatalf("Close calls = %d, want 1", tc.session.closeCount)
			}
		})
	}
}

type closeSpyUploadSession struct {
	stdin             bytes.Buffer
	startErr, waitErr error
	closeCount        int
	waitCount         int
}

func (s *closeSpyUploadSession) StdinPipe() (io.WriteCloser, error) {
	return nopWriteCloser{&s.stdin}, nil
}
func (s *closeSpyUploadSession) Start(string) error  { return s.startErr }
func (s *closeSpyUploadSession) Wait() error         { s.waitCount++; return s.waitErr }
func (s *closeSpyUploadSession) Close() error        { s.closeCount++; return nil }
func (s *closeSpyUploadSession) setStderr(io.Writer) {}

// TestWriteUploadTemp_SourceErrorWaitsForRemoteWrite: an aborted source read
// still waits for the remote `cat > tmp` to finish before returning, so the
// caller's `rm -f tmp` cannot run before cat creates the file. Returning at
// once left partial upload temp files behind (seen as a TempDir cleanup
// "directory not empty" on macOS CI).
func TestWriteUploadTemp_SourceErrorWaitsForRemoteWrite(t *testing.T) {
	session := &closeSpyUploadSession{}
	_, _, err := writeUploadTemp(session, &errAfterReader{data: []byte("partial"), n: 3, err: errSimulatedAbort}, "write")
	if !errors.Is(err, errSimulatedAbort) {
		t.Fatalf("err = %v, want the source error", err)
	}
	if session.waitCount != 1 {
		t.Fatalf("Wait calls = %d, want 1: the remote write must finish before cleanup", session.waitCount)
	}
}

type nopWriteCloser struct{ io.Writer }

func (nopWriteCloser) Close() error { return nil }

// TestUploadFile_AbortedUploadLeavesNoPartialBinary pins acceptance
// criterion 3: if the source read fails partway through (simulating a
// dropped connection or local I/O error), UploadFile must return an error
// and the FINAL path must never come into existence — proving the
// temp-name-then-rename design actually avoids partial writes, not just
// that it happens to usually work.
func TestUploadFile_AbortedUploadLeavesNoPartialBinary(t *testing.T) {
	remoteHome := t.TempDir()
	fixture := newFixtureServer(t)
	fixture.onSession = execFixtureHandler(t, remoteHome)
	stop := fixture.serve(t)
	defer stop()

	client := dialFixtureClient(t, fixture).SSH

	// A reader that yields some bytes, then errors instead of hitting EOF.
	src := &errAfterReader{
		data: []byte("this looks like the start of a real binary......."),
		n:    16,
		err:  errSimulatedAbort,
	}
	finalPath := filepath.Join(remoteHome, ".local", "bin", "agnt")

	err := UploadFile(client, src, finalPath, 0o755)
	if err == nil {
		t.Fatal("expected UploadFile to fail for an aborted source read, got nil error")
	}
	if !errors.Is(err, errSimulatedAbort) {
		t.Errorf("expected error chain to include the simulated abort cause, got: %v", err)
	}

	if _, statErr := os.Stat(finalPath); !os.IsNotExist(statErr) {
		t.Fatalf("final path %s must not exist after an aborted upload, stat err: %v", finalPath, statErr)
	}

	// The parent dir may or may not exist (mkdir -p ran before the abort),
	// but if it does, it must not contain the final filename under any
	// name that would pass as the installed binary.
	if entries, readErr := os.ReadDir(filepath.Dir(finalPath)); readErr == nil {
		for _, e := range entries {
			if e.Name() == "agnt" {
				t.Errorf("found a file literally named 'agnt' after aborted upload: %v", e.Name())
			}
			if strings.HasPrefix(e.Name(), "agnt.upload.") {
				t.Errorf("aborted upload left its temp file behind: %v", e.Name())
			}
		}
	}
}

func TestUploadFile_RemoteWriteFailureLeavesNoPartialBinary(t *testing.T) {
	// A directory that can't be created (parent is unwritable) forces the
	// remote "mkdir -p && cat >" step itself to fail, exercising the
	// writeSession.Wait() error path distinctly from the read-abort path
	// above.
	remoteHome := t.TempDir()
	fixture := newFixtureServer(t)
	fixture.onSession = execFixtureHandler(t, remoteHome)
	stop := fixture.serve(t)
	defer stop()

	client := dialFixtureClient(t, fixture).SSH

	unwritableParent := filepath.Join(remoteHome, "unwritable")
	if err := os.Mkdir(unwritableParent, 0o500); err != nil {
		t.Fatalf("setting up unwritable dir: %v", err)
	}
	t.Cleanup(func() { os.Chmod(unwritableParent, 0o700) })

	finalPath := filepath.Join(unwritableParent, "nested", "agnt")
	err := UploadFile(client, strings.NewReader("content"), finalPath, 0o755)
	if err == nil {
		t.Fatal("expected UploadFile to fail when the remote mkdir/write step fails")
	}
	if _, statErr := os.Stat(finalPath); !os.IsNotExist(statErr) {
		t.Fatalf("final path must not exist after a failed remote write, stat err: %v", statErr)
	}
}

var _ io.Reader = (*errAfterReader)(nil)
