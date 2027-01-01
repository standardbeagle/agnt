package bubble

import (
	"io"
	"net/http"
	"testing"
	"time"
)

func slowServer() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		time.Sleep(time.Hour)
		io.WriteString(w, "done")
	})
}

// An hour passes on both sides of a connection, and the test does not wait.
func TestServersWaitNoTime(t *testing.T) {
	real := time.Now()
	Test(t, func(t *testing.T) {
		if d := time.Since(real); d < 0 || d > time.Minute {
			t.Errorf("the bubble starts %s from the real time", d)
		}
		began := time.Now()
		resp, err := (&http.Client{Transport: Transport(t)}).Get(Serve(t, slowServer()).URL)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		if b, _ := io.ReadAll(resp.Body); string(b) != "done" || time.Since(began) != time.Hour {
			t.Errorf("%q after %s, want done after 1h", b, time.Since(began))
		}
	})
	if d := time.Since(real); d > time.Minute {
		t.Errorf("the hour took %s", d)
	}
}

func TestTimeoutsAndRefusals(t *testing.T) {
	Test(t, func(t *testing.T) {
		srv := Serve(t, slowServer())
		c := &http.Client{Transport: Transport(t), Timeout: time.Minute}
		if _, err := c.Get(srv.URL); err == nil {
			t.Error("an answer after an hour arrived within a minute")
		}
		srv.Close()
		if _, err := c.Get(srv.URL); err == nil {
			t.Error("a closed server answered")
		}
	})
}

// A lock held across a wait lets time move for the one that waits for it.
func TestMutexLetsTimeMove(t *testing.T) {
	Test(t, func(t *testing.T) {
		m := NewMutex()
		m.Lock()
		go func() { time.Sleep(time.Hour); m.Unlock() }()
		m.Lock()
		m.Unlock()
	})
}

func TestOutsideABubbleItIsTheRealNetwork(t *testing.T) {
	if Listen(t) != nil || Dial(t) != nil {
		t.Error("a test outside a bubble got an in-memory network")
	}
	srv := Serve(t, http.NotFoundHandler())
	resp, err := http.Get(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
}
