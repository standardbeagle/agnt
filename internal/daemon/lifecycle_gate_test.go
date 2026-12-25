package daemon

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestLifecycleGates_TryLockTakesOnlyAFreeGate(t *testing.T) {
	var gates sessionLifecycleGates

	unlock := gates.lock("a")
	_, free := gates.tryLock("a")
	assert.False(t, free, "held by lock")
	unlockB, free := gates.tryLock("b")
	require.True(t, free, "another key is free")
	unlockB()
	unlock()

	unlock, free = gates.tryLock("a")
	require.True(t, free, "free again")
	_, free = gates.tryLock("a")
	assert.False(t, free, "held by tryLock")
	unlock()
	gates.lock("a")()
	assert.Empty(t, gates.gates, "a key nobody holds has no entry")
}
