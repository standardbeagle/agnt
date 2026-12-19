package sshclient

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/pkg/sftp"

	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

func TestServePushQueueShortBodyTimesOutWithoutQueueOrActivation(t *testing.T) {
	root, sc := newSFTPFixture(t)
	q := NewPushQueue(root, 2, nil, nil)
	q.SetSFTP(sc)
	defer q.Close()
	server, client := net.Pipe()
	done := make(chan struct{})
	go func() {
		servePushQueueConnWithLimits(server, q, 20*time.Millisecond, 8)
		close(done)
	}()
	defer client.Close()

	writeRawControlPush(t, client, "queued-short.txt", 8, "tiny")
	line, err := bufio.NewReader(client).ReadBytes('\n')
	if err != nil {
		t.Fatalf("read response: %v", err)
	}
	var response controlResponse
	if err := json.Unmarshal(line, &response); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if response.OK || response.Error == "" {
		t.Fatalf("short queue response = %+v", response)
	}
	<-done
	if q.Depth() != 0 {
		t.Fatalf("short body queued partial work: depth=%d", q.Depth())
	}
	if _, err := os.Stat(filepath.Join(root, DefaultInboxDir, "queued-short.txt")); !os.IsNotExist(err) {
		t.Fatalf("short queued file activated: %v", err)
	}
}

func TestPushQueueReconnectFlushesFIFOAndOpensSFTPLazily(t *testing.T) {
	root, initial := newSFTPFixture(t)
	var orderMu sync.Mutex
	var order []string
	q := NewPushQueue(root, 4, func(remotePath string, _ int64) error {
		orderMu.Lock()
		order = append(order, remotePath)
		orderMu.Unlock()
		return nil
	}, nil)
	q.SetSFTP(initial)
	q.Reconnecting()

	type result struct {
		path string
		err  error
	}
	results := make([]chan result, 3)
	for i, name := range []string{"one.txt", "two.txt", "three.txt"} {
		results[i] = make(chan result, 1)
		go func(i int, name string) {
			path, err := q.Push(name, "", bytes.NewBufferString(name))
			results[i] <- result{path, err}
		}(i, name)
		waitForPushQueueDepth(t, q, i+1)
	}

	var mu sync.Mutex
	opened := 0
	_, replacement := newSFTPFixture(t)
	q.Connected(func() (*sftp.Client, error) {
		mu.Lock()
		opened++
		mu.Unlock()
		return replacement, nil
	})

	for i := range results {
		select {
		case got := <-results[i]:
			if got.err != nil {
				t.Fatalf("push %d: %v", i, got.err)
			}
		case <-time.After(2 * time.Second):
			t.Fatalf("push %d did not flush", i)
		}
	}
	mu.Lock()
	if opened != 1 {
		t.Fatalf("SFTP factory opened %d times, want once", opened)
	}
	mu.Unlock()
	orderMu.Lock()
	gotOrder := append([]string(nil), order...)
	orderMu.Unlock()
	for i := range gotOrder {
		gotOrder[i] = strings.TrimSuffix(gotOrder[i], ".txt")
		if at := strings.LastIndex(gotOrder[i], "/"); at >= 0 {
			gotOrder[i] = gotOrder[i][at+1:]
		}
	}
	if strings.Join(gotOrder, ",") != "one,two,three" {
		t.Fatalf("flush order = %v, want FIFO", gotOrder)
	}
}

func TestPushQueueReconnectDoesNotOpenSFTPUntilPush(t *testing.T) {
	q := NewPushQueue("/project", 2, nil, nil)
	opened := make(chan struct{}, 1)
	q.Reconnecting()
	q.Connected(func() (*sftp.Client, error) {
		opened <- struct{}{}
		return nil, errors.New("fixture open")
	})
	select {
	case <-opened:
		t.Fatal("SFTP opened eagerly during Connected")
	default:
	}
}

func TestPushQueueLifecycleSignalsQueueAndDrainWithoutPolling(t *testing.T) {
	q := NewPushQueue("/project", 2, nil, nil)
	q.Reconnecting()
	queued := q.Queued()
	drained := q.Drained()
	result := make(chan error, 1)
	go func() {
		_, err := q.Push("event.txt", "", strings.NewReader("event"))
		result <- err
	}()
	select {
	case <-queued:
	case <-time.After(time.Second):
		t.Fatal("queued event did not fire")
	}
	if q.Depth() != 1 {
		t.Fatalf("depth after queued event = %d, want 1", q.Depth())
	}
	q.Connected(func() (*sftp.Client, error) { return nil, errors.New("fixture flush") })
	select {
	case <-drained:
	case <-time.After(time.Second):
		t.Fatal("drained event did not fire")
	}
	if q.Depth() != 0 {
		t.Fatalf("depth after drained event = %d, want 0", q.Depth())
	}
	if err := <-result; err == nil || !strings.Contains(err.Error(), "fixture flush") {
		t.Fatalf("queued result = %v", err)
	}
	firstDrained := drained
	q.Reconnecting()
	secondDrained := q.Drained()
	if firstDrained == secondDrained {
		t.Fatal("reconnect generation reused stale drained signal")
	}
	q.Connected(func() (*sftp.Client, error) { return nil, errors.New("unused") })
	select {
	case <-secondDrained:
	case <-time.After(time.Second):
		t.Fatal("empty second generation did not drain")
	}
}

func TestPushQueueOverflowFailsLoudAndEmitsEvent(t *testing.T) {
	events := make(chan string, 1)
	q := NewPushQueue("/project", 1, nil, func(msg string) { events <- msg })
	q.Reconnecting()

	first := make(chan error, 1)
	go func() {
		_, err := q.Push("one.txt", "", bytes.NewBufferString("one"))
		first <- err
	}()
	waitForPushQueueDepth(t, q, 1)

	_, err := q.Push("two.txt", "", bytes.NewBufferString("two"))
	if !errors.Is(err, ErrPushQueueFull) || !strings.Contains(err.Error(), "two.txt") {
		t.Fatalf("overflow error = %v, want loud ErrPushQueueFull naming file", err)
	}
	select {
	case msg := <-events:
		if !strings.Contains(msg, "two.txt") || !strings.Contains(msg, "queue full") {
			t.Fatalf("event = %q, want file and queue-full detail", msg)
		}
	case <-time.After(time.Second):
		t.Fatal("overflow emitted no visible event")
	}
	q.Close()
	if err := <-first; !errors.Is(err, ErrPushQueueClosed) {
		t.Fatalf("queued caller after close = %v", err)
	}
}

func TestPushQueueConnectedRaceWithReconnectEnqueuesInsteadOfDropping(t *testing.T) {
	root, initial := newSFTPFixture(t)
	q := NewPushQueue(root, 4, func(string, int64) error { return nil }, nil)
	q.SetSFTP(initial)

	// Inject a full Reconnecting() into the exact window between Push's
	// initial CONNECTED read and the execute under opMu — the TOCTOU that
	// used to null the transport and drop the push with "transport
	// unavailable".
	var once sync.Once
	q.onConnectedRace = func() { once.Do(q.Reconnecting) }

	done := make(chan error, 1)
	go func() {
		_, err := q.Push("raced.txt", "", bytes.NewBufferString("raced"))
		done <- err
	}()

	// The item must be ENQUEUED, not dropped: depth reaches 1 and Push has
	// not returned yet.
	waitForPushQueueDepth(t, q, 1)
	select {
	case err := <-done:
		t.Fatalf("push returned before flush (err=%v); reconnect race dropped the item instead of enqueueing", err)
	default:
	}

	// Completing the reconnect flushes the queued item to the replacement
	// transport.
	_, replacement := newSFTPFixture(t)
	q.Connected(func() (*sftp.Client, error) { return replacement, nil })

	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("queued push errored after flush: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("queued push never completed after reconnect flush")
	}
}

// A Reconnecting() that landed between flush popping an item and executing it
// nilled the transport, and the accepted push failed with "push transport
// unavailable". The pop now happens under opMu, so that reconnect waits for
// the in-flight item, which completes on the transport it was flushed to.
func TestPushQueueFlushRaceWithReconnectDoesNotFailPoppedItem(t *testing.T) {
	root, initial := newSFTPFixture(t)
	q := NewPushQueue(root, 4, func(string, int64) error { return nil }, nil)
	q.SetSFTP(initial)
	q.Reconnecting()

	done := make(chan error, 1)
	go func() {
		_, err := q.Push("flushed.txt", "", bytes.NewBufferString("flushed"))
		done <- err
	}()
	waitForPushQueueDepth(t, q, 1)

	// Start a reconnect in the window and give it the chance to finish before
	// the item executes. Against the old flush it finishes and the push fails;
	// now it blocks on opMu until the item is done.
	reconnected := make(chan struct{})
	var once sync.Once
	q.afterFlushPop = func() {
		once.Do(func() {
			go func() { q.Reconnecting(); close(reconnected) }()
			select {
			case <-reconnected:
			case <-time.After(200 * time.Millisecond):
			}
		})
	}

	_, replacement := newSFTPFixture(t)
	q.Connected(func() (*sftp.Client, error) { return replacement, nil })
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("popped push failed by a racing reconnect: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("push never completed")
	}
	select {
	case <-reconnected:
	case <-time.After(2 * time.Second):
		t.Fatal("racing reconnect never completed after the item finished")
	}
}

func waitForPushQueueDepth(t *testing.T, q *PushQueue, want int) {
	t.Helper()
	wait.Until(t, fmt.Sprintf("queue depth %d", want), func() bool {
		return q.Depth() == want
	}, wait.Within(time.Second), wait.Show(func() string {
		return fmt.Sprint(q.Depth())
	}))
}
