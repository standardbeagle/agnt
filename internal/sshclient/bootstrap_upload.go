package sshclient

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"github.com/standardbeagle/agnt/internal/platform"
	"io"
	"os"
	"path"
	"strconv"
	"strings"
	"time"

	"golang.org/x/crypto/ssh"
)

// UploadFile streams src to remotePath on client, avoiding partial writes
// per the repo-wide "collect modifications, write atomically" standard:
// bytes land at a temp name first, get sha256-verified against what was
// actually sent, and only THEN get chmod'd and renamed onto remotePath (a
// same-filesystem 'mv', atomic on POSIX). If anything fails before the
// rename step — a read error from src, a transport error, or a sha256
// mismatch — remotePath is never created; a best-effort cleanup removes the
// temp file so it doesn't accumulate, but even if that cleanup itself
// fails, the caller's invariant (no partial binary at the final path) still
// holds.
//
// This uses the ssh exec channel (mkdir/cat/sha256sum/chmod/mv over a
// session) rather than SFTP: internal/sshclient has no SFTP client
// dependency, and every remote agnt/install.sh target already ships these
// POSIX coreutils, so adding github.com/pkg/sftp would be new surface for
// no capability gain (see task brief's minimal-code guidance).
func UploadFile(client *ssh.Client, src io.Reader, remotePath string, mode os.FileMode) error {
	tmpPath := fmt.Sprintf("%s.upload.%d.%d", remotePath, os.Getpid(), time.Now().UnixNano())
	remoteDir := path.Dir(remotePath)

	writeSession, err := client.NewSession()
	if err != nil {
		return fmt.Errorf("sshclient: opening upload session: %w", err)
	}
	localSum, writeStderr, err := writeUploadTemp(&sshUploadWriteSession{Session: writeSession}, src,
		fmt.Sprintf("mkdir -p %s && cat > %s", platform.ShellQuote(remoteDir), platform.ShellQuote(tmpPath)))
	if err != nil {
		cleanupRemotePath(client, tmpPath)
		if strings.Contains(err.Error(), "remote write failed") {
			return fmt.Errorf("%w (stderr: %s)", err, strings.TrimSpace(writeStderr))
		}
		return err
	}

	remoteSum, err := remoteSHA256(client, tmpPath)
	if err != nil {
		cleanupRemotePath(client, tmpPath)
		return fmt.Errorf("sshclient: remote integrity check: %w", err)
	}
	if remoteSum != localSum {
		cleanupRemotePath(client, tmpPath)
		return fmt.Errorf("sshclient: upload integrity check failed: local sha256 %s != remote %s", localSum, remoteSum)
	}

	// Only past this point — content verified byte-for-byte — do we chmod
	// and atomically rename onto the final path.
	finalizeSession, err := client.NewSession()
	if err != nil {
		cleanupRemotePath(client, tmpPath)
		return fmt.Errorf("sshclient: opening finalize session: %w", err)
	}
	defer finalizeSession.Close()
	var finalizeStderr bytes.Buffer
	finalizeSession.Stderr = &finalizeStderr

	finalizeCmd := fmt.Sprintf("chmod %s %s && mv %s %s",
		modeOctal(mode), platform.ShellQuote(tmpPath), platform.ShellQuote(tmpPath), platform.ShellQuote(remotePath))
	if err := finalizeSession.Run(finalizeCmd); err != nil {
		cleanupRemotePath(client, tmpPath)
		return fmt.Errorf("sshclient: finalizing upload (chmod+rename): %w (stderr: %s)", err, strings.TrimSpace(finalizeStderr.String()))
	}
	return nil
}

type uploadWriteSession interface {
	StdinPipe() (io.WriteCloser, error)
	Start(string) error
	Wait() error
	Close() error
	setStderr(io.Writer)
}

type sshUploadWriteSession struct{ *ssh.Session }

func (s *sshUploadWriteSession) setStderr(w io.Writer) { s.Stderr = w }

func writeUploadTemp(session uploadWriteSession, src io.Reader, writeCmd string) (string, string, error) {
	var writeStderr bytes.Buffer
	defer session.Close()
	stdin, err := session.StdinPipe()
	if err != nil {
		return "", "", fmt.Errorf("sshclient: opening upload stdin pipe: %w", err)
	}
	session.setStderr(&writeStderr)
	if err := session.Start(writeCmd); err != nil {
		return "", "", fmt.Errorf("sshclient: starting remote write: %w", err)
	}
	hasher := sha256.New()
	_, copyErr := io.Copy(stdin, io.TeeReader(src, hasher))
	closeErr := stdin.Close()
	if copyErr != nil {
		// Let the remote write finish before the caller removes its temp
		// file. The remote `mkdir -p && cat > tmp` may not have created tmp
		// yet; returning at once let the cleanup's `rm -f` run first and the
		// late `cat` leave a partial upload behind. With stdin closed, cat
		// sees EOF and exits, so the wait is short. A failed close means the
		// channel is already broken and there is nothing to wait for.
		if closeErr == nil {
			_ = session.Wait()
		}
		return "", "", fmt.Errorf("sshclient: reading upload source: %w", copyErr)
	}
	if closeErr != nil {
		return "", "", fmt.Errorf("sshclient: closing upload stdin: %w", closeErr)
	}
	if err := session.Wait(); err != nil {
		return "", writeStderr.String(), fmt.Errorf("sshclient: remote write failed: %w", err)
	}
	return hex.EncodeToString(hasher.Sum(nil)), writeStderr.String(), nil
}

// remoteSHA256Command is the shell command that prints remotePath's SHA-256.
//
// sha256sum is GNU coreutils and is not installed on macOS, which is a
// supported bootstrap target; macOS ships `shasum` (Perl) instead. Both print
// "<hex digest>  <path>", so the caller reads the first field either way.
// When neither exists the command fails with a message naming both, which
// reaches the caller as the integrity-check error, and nothing is activated.
func remoteSHA256Command(remotePath string) string {
	q := platform.ShellQuote(remotePath)
	return "if command -v sha256sum >/dev/null 2>&1; then sha256sum " + q +
		"; elif command -v shasum >/dev/null 2>&1; then shasum -a 256 " + q +
		"; else echo 'neither sha256sum nor shasum is installed on the remote host; install coreutils or perl to let agnt verify the binary' >&2; exit 127; fi"
}

// remoteSHA256 hashes remotePath on the remote host and returns the hex digest.
func remoteSHA256(client *ssh.Client, remotePath string) (string, error) {
	session, err := client.NewSession()
	if err != nil {
		return "", err
	}
	defer session.Close()

	var stdout, stderr bytes.Buffer
	session.Stdout = &stdout
	session.Stderr = &stderr
	if err := session.Run(remoteSHA256Command(remotePath)); err != nil {
		return "", fmt.Errorf("%w (stderr: %s)", err, strings.TrimSpace(stderr.String()))
	}

	fields := strings.Fields(stdout.String())
	if len(fields) == 0 {
		return "", fmt.Errorf("sshclient: empty sha256sum output for %s", remotePath)
	}
	return fields[0], nil
}

// cleanupRemotePath best-effort removes a leftover temp file after a failed
// upload. Its own failure is not surfaced — the caller's invariant is only
// ever "the FINAL path was never created," not "the temp file is gone."
func cleanupRemotePath(client *ssh.Client, remotePath string) {
	session, err := client.NewSession()
	if err != nil {
		return
	}
	defer session.Close()
	_ = session.Run("rm -f " + platform.ShellQuote(remotePath))
}

// modeOctal formats a permission mode as the 3-digit octal string chmod
// expects (e.g. 0o755 -> "755").
func modeOctal(mode os.FileMode) string {
	return strconv.FormatUint(uint64(mode.Perm()), 8)
}
