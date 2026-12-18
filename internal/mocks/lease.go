package mocks

import (
	"errors"
	"fmt"
	"time"
)

type crawlLease struct {
	owner string
	until time.Time
}

func (s *Set) leaseError() error {
	if s.lease != nil && time.Now().Before(s.lease.until) {
		return fmt.Errorf("a crawl owns the mocks until %s", s.lease.until.UTC().Format(time.RFC3339))
	}
	return nil
}

// Lease excludes control mutations, including playbooks, but leaves the
// application's requests and the call log available. The write lock waits
// for previously admitted mutations to finish.
func (s *Set) Lease(owner string, d time.Duration) (func(), error) {
	s.leaseMu.Lock()
	defer s.leaseMu.Unlock()
	if err := s.leaseError(); err != nil {
		return nil, err
	}
	if owner == "" || d <= 0 {
		return nil, errors.New("a lease requires an owner and positive duration")
	}
	if s.State().Running != "" {
		return nil, errors.New("a playbook is running")
	}
	l := &crawlLease{owner, time.Now().Add(d)}
	s.lease = l
	return func() {
		s.leaseMu.Lock()
		defer s.leaseMu.Unlock()
		if s.lease == l {
			s.lease = nil
		}
	}, nil
}

// beginMutation holds admission until the caller returns. Only LeasedReset
// supplies an owner, and it requires a current lease.
func (s *Set) beginMutation(owner string) error {
	s.leaseMu.RLock()
	err := s.leaseError()
	if owner != "" {
		if err == nil {
			err = errors.New("no active crawl lease")
		} else if s.lease.owner == owner {
			err = nil
		}
	}
	if err != nil {
		s.leaseMu.RUnlock()
	}
	return err
}

func (s *Set) LeasedReset(owner string, seed uint64) error {
	if owner == "" {
		return errors.New("missing crawl lease owner")
	}
	return s.reset(owner, seed)
}

// OnLiveKey installs a synchronous notification of rejected keys. Only the
// public prefix is passed to the callback. The returned release only detaches this installation.
func (s *Set) OnLiveKey(f func(service, prefix string)) func() {
	if f == nil {
		s.onLiveKey.Store(nil)
		return func() {}
	}
	s.onLiveKey.Store(&f)
	return func() { s.onLiveKey.CompareAndSwap(&f, nil) }
}
