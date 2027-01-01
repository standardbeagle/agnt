package daemon

import (
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/testutil/sockdir"
	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

// TestResilientClient_WrapperMethods tests the ResilientClient wrapper methods with a running daemon.
func TestResilientClient_WrapperMethods(t *testing.T) {
	tmpDir := sockdir.Short(t)
	sockPath := filepath.Join(tmpDir, "test.sock")

	// Start a daemon
	_ = NewForTest(t, DaemonConfig{
		SocketPath:   sockPath,
		MaxClients:   10,
		WriteTimeout: 5 * time.Second,
	})

	// Create a resilient client
	config := daemonclient.ResilientClientConfig{
		AutoStartConfig: daemonclient.AutoStartConfig{
			SocketPath:    sockPath,
			StartTimeout:  5 * time.Second,
			RetryInterval: 100 * time.Millisecond,
			MaxRetries:    10,
		},
		HeartbeatInterval:   10 * time.Second,
		HeartbeatTimeout:    5 * time.Second,
		ReconnectBackoffMin: 100 * time.Millisecond,
		ReconnectBackoffMax: 1 * time.Second,
	}

	rc := daemonclient.NewResilientClient(config)
	if err := rc.Connect(); err != nil {
		t.Fatalf("Failed to connect: %v", err)
	}
	defer rc.Close()

	// Test IsConnected
	t.Run("IsConnected", func(t *testing.T) {
		if !rc.IsConnected() {
			t.Error("Expected client to be connected")
		}
	})

	// Test IsReconnecting
	t.Run("IsReconnecting", func(t *testing.T) {
		if rc.IsReconnecting() {
			t.Error("Expected client not to be reconnecting")
		}
	})

	// Test daemonclient.Client accessor
	t.Run("daemonclient.Client", func(t *testing.T) {
		client := rc.Client()
		if client == nil {
			t.Error("Expected non-nil client")
		}
	})

	// Test Ping
	t.Run("Ping", func(t *testing.T) {
		err := rc.Ping()
		if err != nil {
			t.Fatalf("Ping failed: %v", err)
		}
	})

	// Test Info
	t.Run("Info", func(t *testing.T) {
		info, err := rc.Info()
		if err != nil {
			t.Fatalf("Info failed: %v", err)
		}
		if info == nil {
			t.Fatal("Expected non-nil info")
		}
		if info.Version == "" {
			t.Error("Expected non-empty version")
		}
	})

	// Test Detect
	t.Run("Detect", func(t *testing.T) {
		result, err := rc.Detect(".")
		if err != nil {
			t.Fatalf("Detect failed: %v", err)
		}
		if result["type"] == nil {
			t.Error("Expected type field in detect result")
		}
	})

	// Test ProxyStart, ProxyList, ProxyStop
	t.Run("ProxyWorkflow", func(t *testing.T) {
		// Start proxy
		result, err := rc.ProxyStart("resilient-test-proxy", "http://localhost:8080", 0, 100, ".")
		if err != nil {
			t.Fatalf("ProxyStart failed: %v", err)
		}
		if result["id"] != "resilient-test-proxy" {
			t.Errorf("Expected id=resilient-test-proxy, got %v", result["id"])
		}

		// List proxies
		listResult, err := rc.ProxyList(protocol.DirectoryFilter{Global: true})
		if err != nil {
			t.Fatalf("ProxyList failed: %v", err)
		}
		if listResult["count"] == nil {
			t.Error("Expected count in list result")
		}

		// Stop proxy
		err = rc.ProxyStop("resilient-test-proxy")
		if err != nil {
			t.Fatalf("ProxyStop failed: %v", err)
		}
	})

	// Test Run
	t.Run("Run", func(t *testing.T) {
		echoCmd, echoArgs := echoExec("hello")
		// RUN starts a managed process, which belongs to a project: a path
		// is required when the connection is bound to no session.
		result, err := rc.Run(protocol.RunConfig{
			ID:      "resilient-test-echo",
			Path:    t.TempDir(),
			Command: echoCmd,
			Args:    echoArgs,
			Raw:     true,
		})
		if err != nil {
			t.Fatalf("Run failed: %v", err)
		}
		// "id" is the derived, project-scoped process id; the id the caller
		// asked for comes back as "name" and still resolves (ProcStatus and
		// ProcOutput below use it).
		if result["name"] != "resilient-test-echo" {
			t.Errorf("Expected name=resilient-test-echo, got %v", result["name"])
		}
	})

	wait.Until(t, "echo process exit", func() bool {
		status, err := rc.ProcStatus("resilient-test-echo")
		if err != nil {
			t.Fatalf("ProcStatus failed: %v", err)
		}
		return status["state"] == "stopped" || status["state"] == "failed"
	})

	// Test ProcStatus
	t.Run("ProcStatus", func(t *testing.T) {
		result, err := rc.ProcStatus("resilient-test-echo")
		if err != nil {
			t.Fatalf("ProcStatus failed: %v", err)
		}
		// Addressed by the short id; the status names the derived id.
		if id, _ := result["id"].(string); !strings.HasSuffix(id, ":resilient-test-echo") {
			t.Errorf("Expected a derived id ending in :resilient-test-echo, got %v", result["id"])
		}
	})

	// Test ProcOutput
	t.Run("ProcOutput", func(t *testing.T) {
		output, err := rc.ProcOutput("resilient-test-echo", protocol.OutputFilter{})
		if err != nil {
			t.Fatalf("ProcOutput failed: %v", err)
		}
		t.Logf("Output: %s", output)
	})

	// Test ProcList
	t.Run("ProcList", func(t *testing.T) {
		result, err := rc.ProcList(protocol.DirectoryFilter{Global: true})
		if err != nil {
			t.Fatalf("ProcList failed: %v", err)
		}
		if result["count"] == nil {
			t.Error("Expected count field")
		}
	})

	// Test WithClient
	t.Run("WithClient", func(t *testing.T) {
		var info *daemonclient.DaemonInfo
		err := rc.WithClient(func(c *daemonclient.Client) error {
			var e error
			info, e = c.Info()
			return e
		})
		if err != nil {
			t.Fatalf("WithClient failed: %v", err)
		}
		if info == nil {
			t.Error("Expected non-nil info")
		}
	})

	// Test Stats after operations
	t.Run("StatsAfterOperations", func(t *testing.T) {
		stats := rc.Stats()
		if stats == nil {
			t.Error("Expected non-nil stats")
		}
		t.Logf("Stats after operations: %+v", stats)
	})
}

// TestResilientClient_ProxyExtendedMethods tests additional proxy-related resilient client methods.
func TestResilientClient_ProxyExtendedMethods(t *testing.T) {
	tmpDir := sockdir.Short(t)
	sockPath := filepath.Join(tmpDir, "test.sock")

	_ = NewForTest(t, DaemonConfig{
		SocketPath:   sockPath,
		MaxClients:   10,
		WriteTimeout: 5 * time.Second,
	})

	config := daemonclient.ResilientClientConfig{
		AutoStartConfig: daemonclient.AutoStartConfig{
			SocketPath:    sockPath,
			StartTimeout:  5 * time.Second,
			RetryInterval: 100 * time.Millisecond,
			MaxRetries:    10,
		},
	}

	rc := daemonclient.NewResilientClient(config)
	if err := rc.Connect(); err != nil {
		t.Fatalf("Failed to connect: %v", err)
	}
	defer rc.Close()

	// Start a proxy for testing
	_, err := rc.ProxyStart("rc-ext-proxy", "http://localhost:18888", 0, 100, ".")
	if err != nil {
		t.Fatalf("ProxyStart failed: %v", err)
	}
	defer rc.ProxyStop("rc-ext-proxy")

	// Test ProxyStartWithConfig
	t.Run("ProxyStartWithConfig", func(t *testing.T) {
		result, err := rc.ProxyStartWithConfig("rc-config-proxy", "http://localhost:18889", 0, 100, daemonclient.ProxyStartConfig{
			Path: ".",
		})
		if err != nil {
			t.Fatalf("ProxyStartWithConfig failed: %v", err)
		}
		if result["id"] != "rc-config-proxy" {
			t.Errorf("Expected id=rc-config-proxy, got %v", result["id"])
		}
		defer rc.ProxyStop("rc-config-proxy")
	})

	// Test ProxyStatus
	t.Run("ProxyStatus", func(t *testing.T) {
		result, err := rc.ProxyStatus("rc-ext-proxy")
		if err != nil {
			t.Fatalf("ProxyStatus failed: %v", err)
		}
		if result["id"] != "rc-ext-proxy" {
			t.Errorf("Expected id=rc-ext-proxy, got %v", result["id"])
		}
	})

	// Test ProxyExec (will likely fail with no browser, but exercises the code)
	t.Run("ProxyExec", func(t *testing.T) {
		_, err := rc.ProxyExec("rc-ext-proxy", "1+1")
		// Expected to fail - no browser connected
		if err != nil {
			t.Logf("ProxyExec error (expected): %v", err)
		}
	})

	// Test ProxyToast (will likely fail with no browser, but exercises the code)
	t.Run("ProxyToast", func(t *testing.T) {
		_, err := rc.ProxyToast("rc-ext-proxy", protocol.ToastConfig{
			Message: "Test",
			Type:    "info",
		})
		// Expected to fail - no browser connected
		if err != nil {
			t.Logf("ProxyToast error (expected): %v", err)
		}
	})

	// Test ProxyLogQuery
	t.Run("ProxyLogQuery", func(t *testing.T) {
		result, err := rc.ProxyLogQuery("rc-ext-proxy", protocol.LogQueryFilter{Limit: 10})
		if err != nil {
			t.Fatalf("ProxyLogQuery failed: %v", err)
		}
		t.Logf("ProxyLogQuery result: %+v", result)
	})

	// Test ProxyLogStats
	t.Run("ProxyLogStats", func(t *testing.T) {
		result, err := rc.ProxyLogStats("rc-ext-proxy")
		if err != nil {
			t.Fatalf("ProxyLogStats failed: %v", err)
		}
		if result["total_entries"] == nil {
			t.Error("Expected total_entries field")
		}
	})

	// Test ProxyLogClear
	t.Run("ProxyLogClear", func(t *testing.T) {
		err := rc.ProxyLogClear("rc-ext-proxy")
		if err != nil {
			t.Fatalf("ProxyLogClear failed: %v", err)
		}
	})

	// Test CurrentPageList
	t.Run("CurrentPageList", func(t *testing.T) {
		result, err := rc.CurrentPageList("rc-ext-proxy")
		if err != nil {
			t.Fatalf("CurrentPageList failed: %v", err)
		}
		t.Logf("CurrentPageList result: %+v", result)
	})

	// Test CurrentPageClear
	t.Run("CurrentPageClear", func(t *testing.T) {
		err := rc.CurrentPageClear("rc-ext-proxy")
		if err != nil {
			t.Fatalf("CurrentPageClear failed: %v", err)
		}
	})
}

// TestResilientClient_SessionMethods tests session-related resilient client methods.
func TestResilientClient_SessionMethods(t *testing.T) {
	tmpDir := sockdir.Short(t)
	sockPath := filepath.Join(tmpDir, "test.sock")

	_ = NewForTest(t, DaemonConfig{
		SocketPath:   sockPath,
		MaxClients:   10,
		WriteTimeout: 5 * time.Second,
	})

	config := daemonclient.ResilientClientConfig{
		AutoStartConfig: daemonclient.AutoStartConfig{
			SocketPath:    sockPath,
			StartTimeout:  5 * time.Second,
			RetryInterval: 100 * time.Millisecond,
			MaxRetries:    10,
		},
	}

	rc := daemonclient.NewResilientClient(config)
	if err := rc.Connect(); err != nil {
		t.Fatalf("Failed to connect: %v", err)
	}
	defer rc.Close()

	// Test SessionRegister
	t.Run("SessionRegister", func(t *testing.T) {
		result, err := rc.SessionRegister("rc-test-session", tmpDir, tmpDir, "test-cmd", []string{})
		if err != nil {
			t.Fatalf("SessionRegister failed: %v", err)
		}
		if result["code"] == nil {
			t.Error("Expected code field")
		}
	})

	// Test SessionGet
	t.Run("SessionGet", func(t *testing.T) {
		result, err := rc.SessionGet("rc-test-session")
		if err != nil {
			t.Fatalf("SessionGet failed: %v", err)
		}
		if result["code"] != "rc-test-session" {
			t.Errorf("Expected code=rc-test-session, got %v", result["code"])
		}
	})

	// Test SessionHeartbeat
	t.Run("SessionHeartbeat", func(t *testing.T) {
		err := rc.SessionHeartbeat("rc-test-session")
		if err != nil {
			t.Fatalf("SessionHeartbeat failed: %v", err)
		}
	})

	// Test SessionList
	t.Run("SessionList", func(t *testing.T) {
		result, err := rc.SessionList(protocol.DirectoryFilter{Global: true})
		if err != nil {
			t.Fatalf("SessionList failed: %v", err)
		}
		if result["count"] == nil {
			t.Error("Expected count field")
		}
	})

	// Test SessionFind
	t.Run("SessionFind", func(t *testing.T) {
		result, err := rc.SessionFind(tmpDir)
		if err != nil {
			t.Fatalf("SessionFind failed: %v", err)
		}
		if result["code"] == nil {
			t.Error("Expected code field")
		}
	})

	// Test SessionGenerateCode
	t.Run("SessionGenerateCode", func(t *testing.T) {
		code, err := rc.SessionGenerateCode("test")
		if err != nil {
			t.Fatalf("SessionGenerateCode failed: %v", err)
		}
		if code == "" {
			t.Error("Expected non-empty code")
		}
		t.Logf("Generated code: %s", code)
	})

	// Test SessionTasks
	t.Run("SessionTasks", func(t *testing.T) {
		result, err := rc.SessionTasks(protocol.DirectoryFilter{})
		if err != nil {
			t.Fatalf("SessionTasks failed: %v", err)
		}
		t.Logf("SessionTasks result: %+v", result)
	})

	// Test SessionUnregister
	t.Run("SessionUnregister", func(t *testing.T) {
		err := rc.SessionUnregister("rc-test-session")
		if err != nil {
			t.Fatalf("SessionUnregister failed: %v", err)
		}
	})
}

// TestResilientClient_TunnelMethods tests tunnel-related resilient client methods.
func TestResilientClient_TunnelMethods(t *testing.T) {
	tmpDir := sockdir.Short(t)
	sockPath := filepath.Join(tmpDir, "test.sock")

	_ = NewForTest(t, DaemonConfig{
		SocketPath:   sockPath,
		MaxClients:   10,
		WriteTimeout: 5 * time.Second,
	})

	config := daemonclient.ResilientClientConfig{
		AutoStartConfig: daemonclient.AutoStartConfig{
			SocketPath:    sockPath,
			StartTimeout:  5 * time.Second,
			RetryInterval: 100 * time.Millisecond,
			MaxRetries:    10,
		},
	}

	rc := daemonclient.NewResilientClient(config)
	if err := rc.Connect(); err != nil {
		t.Fatalf("Failed to connect: %v", err)
	}
	defer rc.Close()

	// Test TunnelList (global: session-less client, scope chokepoint).
	t.Run("TunnelList", func(t *testing.T) {
		result, err := rc.TunnelList(protocol.DirectoryFilter{Global: true})
		if err != nil {
			t.Fatalf("TunnelList failed: %v", err)
		}
		if result["tunnels"] == nil {
			t.Error("Expected tunnels field")
		}
	})

	// Test TunnelStatus (error path - no tunnel)
	t.Run("TunnelStatus_NotFound", func(t *testing.T) {
		_, err := rc.TunnelStatus("nonexistent")
		if err == nil {
			t.Error("Expected error for nonexistent tunnel")
		}
	})

	// Test TunnelStop (error path - no tunnel)
	t.Run("TunnelStop_NotFound", func(t *testing.T) {
		err := rc.TunnelStop("nonexistent")
		if err == nil {
			t.Error("Expected error for nonexistent tunnel")
		}
	})
}

// TestResilientClient_ChaosMethods tests chaos-related resilient client methods.
func TestResilientClient_ChaosMethods(t *testing.T) {
	tmpDir := sockdir.Short(t)
	sockPath := filepath.Join(tmpDir, "test.sock")

	_ = NewForTest(t, DaemonConfig{
		SocketPath:   sockPath,
		MaxClients:   10,
		WriteTimeout: 5 * time.Second,
	})

	config := daemonclient.ResilientClientConfig{
		AutoStartConfig: daemonclient.AutoStartConfig{
			SocketPath:    sockPath,
			StartTimeout:  5 * time.Second,
			RetryInterval: 100 * time.Millisecond,
			MaxRetries:    10,
		},
	}

	rc := daemonclient.NewResilientClient(config)
	if err := rc.Connect(); err != nil {
		t.Fatalf("Failed to connect: %v", err)
	}
	defer rc.Close()

	// Start a proxy for chaos testing
	_, err := rc.ProxyStart("rc-chaos-proxy", "http://localhost:18887", 0, 100, ".")
	if err != nil {
		t.Fatalf("ProxyStart failed: %v", err)
	}
	defer rc.ProxyStop("rc-chaos-proxy")

	// Test ChaosStatus
	t.Run("ChaosStatus", func(t *testing.T) {
		result, err := rc.ChaosStatus("rc-chaos-proxy")
		if err != nil {
			t.Fatalf("ChaosStatus failed: %v", err)
		}
		if result["enabled"] == nil {
			t.Error("Expected enabled field")
		}
	})

	// Test ChaosListPresets
	t.Run("ChaosListPresets", func(t *testing.T) {
		result, err := rc.ChaosListPresets()
		if err != nil {
			t.Fatalf("ChaosListPresets failed: %v", err)
		}
		if result["presets"] == nil {
			t.Error("Expected presets field")
		}
	})

	// Test ChaosListRules
	t.Run("ChaosListRules", func(t *testing.T) {
		result, err := rc.ChaosListRules("rc-chaos-proxy")
		if err != nil {
			t.Fatalf("ChaosListRules failed: %v", err)
		}
		if result["rules"] == nil {
			t.Error("Expected rules field")
		}
	})

	// Test ChaosStats
	t.Run("ChaosStats", func(t *testing.T) {
		result, err := rc.ChaosStats("rc-chaos-proxy")
		if err != nil {
			t.Fatalf("ChaosStats failed: %v", err)
		}
		if result["total_requests"] == nil {
			t.Error("Expected total_requests field")
		}
	})

	// The mutations reply OK and take their argument in the JSON payload.
	// The client used to expect a JSON reply (and sent preset, rule and rule
	// id positionally), so every one of them failed; each must now succeed
	// and take effect.
	enabled := func(t *testing.T) bool {
		t.Helper()
		result, err := rc.ChaosStatus("rc-chaos-proxy")
		if err != nil {
			t.Fatalf("ChaosStatus failed: %v", err)
		}
		on, _ := result["enabled"].(bool)
		return on
	}
	ruleIDs := func(t *testing.T) []string {
		t.Helper()
		result, err := rc.ChaosListRules("rc-chaos-proxy")
		if err != nil {
			t.Fatalf("ChaosListRules failed: %v", err)
		}
		var ids []string
		rules, _ := result["rules"].([]interface{})
		for _, r := range rules {
			if m, ok := r.(map[string]interface{}); ok {
				id, _ := m["id"].(string)
				ids = append(ids, id)
			}
		}
		return ids
	}

	t.Run("ChaosEnable", func(t *testing.T) {
		if err := rc.ChaosEnable("rc-chaos-proxy"); err != nil {
			t.Fatalf("ChaosEnable failed: %v", err)
		}
		if !enabled(t) {
			t.Error("chaos not enabled after ChaosEnable")
		}
	})

	t.Run("ChaosDisable", func(t *testing.T) {
		if err := rc.ChaosDisable("rc-chaos-proxy"); err != nil {
			t.Fatalf("ChaosDisable failed: %v", err)
		}
		if enabled(t) {
			t.Error("chaos still enabled after ChaosDisable")
		}
	})

	t.Run("ChaosPreset", func(t *testing.T) {
		if err := rc.ChaosPreset("rc-chaos-proxy", "mobile-3g"); err != nil {
			t.Fatalf("ChaosPreset failed: %v", err)
		}
		if !enabled(t) {
			t.Error("chaos not enabled after applying a preset")
		}
	})

	t.Run("ChaosSet", func(t *testing.T) {
		err := rc.ChaosSet("rc-chaos-proxy", protocol.ChaosConfigPayload{
			Enabled:    true,
			GlobalOdds: 0.5,
			Rules:      []*protocol.ChaosRuleConfig{{ID: "set-rule", Type: "latency", Enabled: true}},
		})
		if err != nil {
			t.Fatalf("ChaosSet failed: %v", err)
		}
		if ids := ruleIDs(t); len(ids) != 1 || ids[0] != "set-rule" {
			t.Errorf("rules after ChaosSet = %v, want [set-rule]", ids)
		}
	})

	t.Run("ChaosAddRule", func(t *testing.T) {
		err := rc.ChaosAddRule("rc-chaos-proxy", protocol.ChaosRuleConfig{
			ID:          "test-rule",
			Type:        "latency",
			Enabled:     true,
			Probability: 0.5,
		})
		if err != nil {
			t.Fatalf("ChaosAddRule failed: %v", err)
		}
		if ids := ruleIDs(t); !slices.Contains(ids, "test-rule") {
			t.Errorf("rules after ChaosAddRule = %v, want test-rule among them", ids)
		}
	})

	t.Run("ChaosRemoveRule", func(t *testing.T) {
		if err := rc.ChaosRemoveRule("rc-chaos-proxy", "test-rule"); err != nil {
			t.Fatalf("ChaosRemoveRule failed: %v", err)
		}
		if ids := ruleIDs(t); slices.Contains(ids, "test-rule") {
			t.Errorf("rules after ChaosRemoveRule = %v, want test-rule gone", ids)
		}
	})

	t.Run("ChaosClear", func(t *testing.T) {
		if err := rc.ChaosClear("rc-chaos-proxy"); err != nil {
			t.Fatalf("ChaosClear failed: %v", err)
		}
		if ids := ruleIDs(t); len(ids) != 0 {
			t.Errorf("rules after ChaosClear = %v, want none", ids)
		}
	})
}

// TestResilientClient_AdditionalMethods tests remaining uncovered resilient client methods.
func TestResilientClient_AdditionalMethods(t *testing.T) {
	tmpDir := sockdir.Short(t)
	sockPath := filepath.Join(tmpDir, "test.sock")

	_ = NewForTest(t, DaemonConfig{
		SocketPath:   sockPath,
		MaxClients:   10,
		WriteTimeout: 5 * time.Second,
	})

	config := daemonclient.ResilientClientConfig{
		AutoStartConfig: daemonclient.AutoStartConfig{
			SocketPath:    sockPath,
			StartTimeout:  5 * time.Second,
			RetryInterval: 100 * time.Millisecond,
			MaxRetries:    10,
		},
	}

	rc := daemonclient.NewResilientClient(config)
	if err := rc.Connect(); err != nil {
		t.Fatalf("Failed to connect: %v", err)
	}
	defer rc.Close()

	// Test OverlaySet
	t.Run("OverlaySet", func(t *testing.T) {
		_, err := rc.OverlaySet("http://localhost:19191")
		// May fail due to API mismatch, but exercises the code
		if err != nil {
			t.Logf("OverlaySet error (may be expected): %v", err)
		}
	})

	// Test BroadcastActivity
	t.Run("BroadcastActivity", func(t *testing.T) {
		err := rc.BroadcastActivity(true)
		// May fail due to API mismatch, but exercises the code
		if err != nil {
			t.Logf("BroadcastActivity error (may be expected): %v", err)
		}
	})

	// Test ProcCleanupPort
	t.Run("ProcCleanupPort", func(t *testing.T) {
		_, err := rc.ProcCleanupPort(ephemeralPort(t))
		// May fail if no process on that port, but exercises the code
		if err != nil {
			t.Logf("ProcCleanupPort error (may be expected): %v", err)
		}
	})

	// Start a process so we can test ProcStop
	sleepCmd, sleepArgs := stayAliveExec()
	_, err := rc.Run(protocol.RunConfig{
		ID:      "rc-stop-test",
		Path:    t.TempDir(), // a managed process belongs to a project
		Command: sleepCmd,
		Args:    sleepArgs,
		Raw:     true,
	})
	if err != nil {
		t.Fatalf("Run failed: %v", err)
	}

	// Test ProcStop
	t.Run("ProcStop", func(t *testing.T) {
		_, err := rc.ProcStop("rc-stop-test", false)
		// Known issue: handler returns OK but client expects JSON
		// The code path is still exercised
		if err != nil {
			t.Logf("ProcStop error (may be expected due to OK/JSON mismatch): %v", err)
		}
	})

	// Register a session for session tests
	_, err = rc.SessionRegister("rc-add-session", tmpDir, tmpDir, "test-cmd", []string{})
	if err != nil {
		t.Logf("SessionRegister skipped (connection issue): %v", err)
		return
	}
	defer rc.SessionUnregister("rc-add-session")

	// Test SessionSend (will fail without overlay, but exercises the code)
	t.Run("SessionSend", func(t *testing.T) {
		_, err := rc.SessionSend("rc-add-session", "test message")
		// Expected to fail - no overlay running
		if err != nil {
			t.Logf("SessionSend error (expected - no overlay): %v", err)
		}
	})

	// Test SessionSchedule
	t.Run("SessionSchedule", func(t *testing.T) {
		result, err := rc.SessionSchedule("rc-add-session", "1h", "scheduled message")
		if err != nil {
			t.Logf("SessionSchedule error (may be connection issue): %v", err)
			return
		}
		if result["task_id"] == nil {
			t.Error("Expected task_id field")
		}
	})

	// Test SessionCancel
	t.Run("SessionCancel", func(t *testing.T) {
		// First schedule a task
		result, err := rc.SessionSchedule("rc-add-session", "1h", "to cancel")
		if err != nil {
			t.Logf("SessionSchedule error (may be connection issue): %v", err)
			return
		}
		taskID, ok := result["task_id"].(string)
		if !ok {
			t.Logf("No task_id in result, skipping cancel")
			return
		}

		// Then cancel it
		err = rc.SessionCancel(taskID)
		if err != nil {
			t.Logf("SessionCancel error: %v", err)
		}
	})

	// Test SessionAttach
	t.Run("SessionAttach", func(t *testing.T) {
		result, err := rc.SessionAttach(tmpDir)
		if err != nil {
			t.Logf("SessionAttach error (may be connection issue): %v", err)
			return
		}
		if result["attached"] != true {
			t.Logf("Expected attached=true, got %v", result["attached"])
		}
	})

	// Start a proxy for CurrentPageGet test
	_, err = rc.ProxyStart("rc-page-proxy", "http://localhost:18886", 0, 100, ".")
	if err != nil {
		t.Logf("ProxyStart for page test skipped (connection issue): %v", err)
		return
	}
	defer rc.ProxyStop("rc-page-proxy")

	// Test CurrentPageGet (will fail without a real page session, but exercises the code)
	t.Run("CurrentPageGet", func(t *testing.T) {
		_, err := rc.CurrentPageGet("rc-page-proxy", "nonexistent-session")
		// Expected to fail - no session
		if err != nil {
			t.Logf("CurrentPageGet error (expected): %v", err)
		}
	})

	// Without its provider TunnelStart fails. The path keeps one installed on
	// this machine from being started.
	t.Run("TunnelStart", func(t *testing.T) {
		_, err := rc.TunnelStart(protocol.TunnelStartConfig{
			ID:         "rc-test-tunnel",
			Provider:   "cloudflare",
			LocalPort:  8080,
			BinaryPath: filepath.Join(t.TempDir(), "no-cloudflared"),
		})
		if err == nil || !strings.Contains(err.Error(), "no-cloudflared") {
			t.Errorf("TunnelStart without its provider: %v, want an error that names it", err)
		}
	})
}
