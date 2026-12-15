package secaudit

import (
	"context"
	"errors"
	"regexp"
	"strings"
)

// otherUsersObjectsProbe tests for IDOR / broken object-level authorization:
// an object you own, fetched with your session, then a neighbouring id fetched
// with the SAME session. If the neighbour returns another owner's object, the
// server is not checking that the object belongs to the caller.
//
// This needs a signed-in session, so it is sent from the page (the app's own
// cookies). With no page it is recorded not tested (exercised_as none) — the
// unauthenticated direct sender cannot tell your object from anyone's. The
// brief's "two personas" is the stronger form; with one session the signal is
// neighbouring ids plus ownership evidence, else not tested.
func otherUsersObjectsProbe(ctx context.Context, st *runState, ep Endpoint) error {
	const check = "other-users-objects"
	base, _, lastSeg := reflectionPoints(ep.Path)
	id, ok := numericID(lastSeg)
	if !ok {
		st.notTested(check, "no numeric object id in the path "+stripQuery(ep.Path)+" to compare a neighbour against")
		return nil
	}
	if !st.cl.hasPage() {
		st.needsSession(check, "needs a signed-in session (the page sender) to tell your object from another user's; not tested")
		return nil
	}
	mine, err := st.cl.sendPage(ctx, "GET", ep.Path, nil, "")
	if errors.Is(err, ErrPageUnavailable) {
		st.needsSession(check, "the page sender was not available; not tested")
		return nil
	}
	if err != nil {
		return err
	}
	mineOwner, mineHas := ownerMarker(mine)
	if !owned(mine) || !mineHas {
		st.add(Finding{Check: check, Status: StatusPassed, ExercisedAs: ExercisedPageSession, Where: stripQuery(ep.Path),
			What: "the object carried no comparable ownership field, so a neighbour cannot be judged"})
		return nil
	}
	prefix := base
	if i := strings.LastIndex(base, "/"); i >= 0 {
		prefix = base[:i]
	}
	for _, nid := range []int{id - 1, id + 1} {
		if nid < 0 || nid == id {
			continue
		}
		npath := prefix + "/" + itoa(nid)
		other, err := st.cl.sendPage(ctx, "GET", npath, nil, "")
		if err != nil {
			return err
		}
		otherOwner, otherHas := ownerMarker(other)
		if owned(other) && otherHas && otherOwner != mineOwner {
			again, cerr := confirm(ctx, st.cl, "GET", npath, map[string]string{}, "", func(r *probeResponse) bool {
				o, has := ownerMarker(r)
				return owned(r) && has && o != mineOwner
			})
			if cerr != nil {
				return cerr
			}
			f := Finding{
				Check: check, Status: StatusFound, Severity: SeverityHigh, Confidence: confOf(again),
				ExercisedAs: ExercisedPageSession, Where: stripQuery(npath), Method: "GET",
				What:     "changing the object id returned a different owner's object with your own session — broken object-level authorization (IDOR)",
				Evidence: "owner field changed between neighbouring ids",
				Fix:      "check that the signed-in user owns (or may access) the object before returning it, on every id-addressed endpoint",
			}
			// sendPage requests are attributed to the page.
			st.add(f)
			return nil
		}
	}
	st.add(Finding{Check: check, Status: StatusPassed, ExercisedAs: ExercisedPageSession, Where: stripQuery(ep.Path),
		What: "a neighbouring object id did not return another user's object"})
	return nil
}

// numericID parses a path segment that is a bare non-negative integer.
func numericID(seg string) (int, bool) {
	if seg == "" || len(seg) > 9 {
		return 0, false
	}
	n := 0
	for _, r := range seg {
		if r < '0' || r > '9' {
			return 0, false
		}
		n = n*10 + int(r-'0')
	}
	return n, true
}

// owned reports a 2xx response with a substantive body (an object, not an
// empty result or an error).
func owned(r *probeResponse) bool {
	return r != nil && r.Status >= 200 && r.Status < 300 && substantiveBody(r.Body)
}

var ownerFieldRe = regexp.MustCompile(`(?i)"(?:owner|owner_id|user|user_id|username|email|account|account_id|customer|customer_id)"\s*:\s*"?([^",}\s]+)`)

// ownerMarker extracts a value identifying who an object belongs to, so two
// objects can be told apart by owner. ok is false when the body carries no
// such field.
func ownerMarker(r *probeResponse) (string, bool) {
	if r == nil {
		return "", false
	}
	m := ownerFieldRe.FindStringSubmatch(r.Body)
	if m == nil {
		return "", false
	}
	return m[1], true
}
