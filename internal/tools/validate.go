package tools

import (
	"fmt"
	"strings"

	"github.com/standardbeagle/agnt/internal/finding"
	"github.com/standardbeagle/agnt/internal/proxy"
)

// Field size limits for MCP tool inputs. Generous enough for normal usage,
// bounded enough to prevent denial-of-service via oversized payloads.
const (
	maxIDLength      = 256
	maxPathLength    = 4096
	maxURLLength     = 8192
	maxCodeLength    = 1 << 20 // 1MB for JS code execution
	maxMessageLength = 1 << 16 // 64KB for messages
	maxStringField   = 1024    // Generic string fields
	maxGrepPattern   = 4096
	maxArrayElements = 100
	maxChaosRules    = 50
	maxLimit         = 10000
	maxPort          = 65535
	maxTimeoutMs     = 300000 // 5 minutes
)

// validateStringLen checks a string field does not exceed maxLen.
func validateStringLen(field, value string, maxLen int) error {
	if len(value) > maxLen {
		return fmt.Errorf("%s too long: %d bytes (max %d)", field, len(value), maxLen)
	}
	return nil
}

// validateToken checks a value that becomes one whitespace-delimited token of
// the daemon IPC line. The protocol writer rejects whitespace and control
// characters after the request is already on the shared connection, which
// tears the connection down and drops the session binding with it.
func validateToken(field, value string) error {
	for _, r := range value {
		if r <= ' ' || r == 0x7f {
			return fmt.Errorf("%s must not contain whitespace or control characters", field)
		}
	}
	return nil
}

// validateArrayLen checks a slice does not exceed maxLen elements.
func validateArrayLen[T any](field string, arr []T, maxLen int) error {
	if len(arr) > maxLen {
		return fmt.Errorf("%s too many elements: %d (max %d)", field, len(arr), maxLen)
	}
	return nil
}

// validatePort checks a port number is in valid range (0 means unset).
func validatePort(field string, port int) error {
	if port < 0 || port > maxPort {
		return fmt.Errorf("%s out of range: %d (must be 0-%d)", field, port, maxPort)
	}
	return nil
}

// validatePositiveLimit checks a limit is non-negative and bounded.
func validatePositiveLimit(field string, value, max int) error {
	if value < 0 || value > max {
		return fmt.Errorf("%s out of range: %d (must be 0-%d)", field, value, max)
	}
	return nil
}

// validateRunInput validates RunInput fields.
func validateRunInput(input RunInput) error {
	checks := []error{
		validateStringLen("path", input.Path, maxPathLength),
		validateStringLen("script_name", input.ScriptName, maxIDLength),
		validateStringLen("command", input.Command, maxPathLength),
		validateStringLen("id", input.ID, maxIDLength),
		validateStringLen("mode", string(input.Mode), maxIDLength),
		validateArrayLen("args", input.Args, maxArrayElements),
	}
	for _, err := range checks {
		if err != nil {
			return err
		}
	}
	for i, arg := range input.Args {
		if err := validateStringLen(fmt.Sprintf("args[%d]", i), arg, maxPathLength); err != nil {
			return err
		}
	}
	return nil
}

// validateProcInput validates ProcInput fields.
func validateProcInput(input ProcInput) error {
	checks := []error{
		validateStringLen("action", input.Action, maxIDLength),
		validateStringLen("process_id", input.ProcessID, maxIDLength),
		validateToken("process_id", input.ProcessID),
		validateStringLen("script_name", input.ScriptName, maxIDLength),
		validateStringLen("stream", input.Stream, maxIDLength),
		validateStringLen("grep", input.Grep, maxGrepPattern),
		validateStringLen("what", input.What, maxIDLength),
		validateStringLen("signal", input.Signal, maxIDLength),
		validatePort("port", input.Port),
		validatePositiveLimit("tail", input.Tail, maxLimit),
		validatePositiveLimit("head", input.Head, maxLimit),
		validatePositiveLimit("max_restarts", input.MaxRestarts, maxLimit),
		validatePositiveLimit("timeout", input.TimeoutMs, maxTimeoutMs),
		validatePositiveLimit("poll_ms", input.PollMs, maxTimeoutMs),
		validateArrayLen("process_ids", input.ProcessIDs, maxArrayElements),
		validateArrayLen("extract", input.Extract, maxArrayElements),
		validateArrayLen("signals", input.Signals, maxArrayElements),
	}
	for _, err := range checks {
		if err != nil {
			return err
		}
	}
	for i, id := range input.ProcessIDs {
		if err := validateStringLen(fmt.Sprintf("process_ids[%d]", i), id, maxIDLength); err != nil {
			return err
		}
	}
	for i, ex := range input.Extract {
		if err := validateStringLen(fmt.Sprintf("extract[%d]", i), ex, maxIDLength); err != nil {
			return err
		}
	}
	for i, sg := range input.Signals {
		if err := validateStringLen(fmt.Sprintf("signals[%d]", i), sg, maxIDLength); err != nil {
			return err
		}
	}
	return nil
}

// validateProxyInput validates ProxyInput fields.
func validateProxyInput(input ProxyInput) error {
	checks := []error{
		validateStringLen("action", input.Action, maxIDLength),
		validateStringLen("id", input.ID, maxIDLength),
		validateToken("id", input.ID),
		validateStringLen("target_url", input.TargetURL, maxURLLength),
		validateStringLen("bind_address", input.BindAddress, maxStringField),
		validateStringLen("public_url", input.PublicURL, maxURLLength),
		validateStringLen("code", input.Code, maxCodeLength),
		validateStringLen("describe", input.Describe, maxIDLength),
		validateStringLen("target", input.Target, maxIDLength),
		validateStringLen("direction", input.Direction, maxIDLength),
		validatePositiveLimit("width", input.Width, 100000),
		validatePositiveLimit("height", input.Height, 100000),
		validateStringLen("search", input.Search, maxStringField),
		validateStringLen("category", input.Category, maxIDLength),
		validateStringLen("toast_type", input.ToastType, maxIDLength),
		validateStringLen("toast_title", input.ToastTitle, maxStringField),
		validateStringLen("toast_message", input.ToastMessage, maxMessageLength),
		validateStringLen("chaos_operation", input.ChaosOperation, maxIDLength),
		validateStringLen("chaos_preset", input.ChaosPreset, maxIDLength),
		validateStringLen("chaos_rule_id", input.ChaosRuleID, maxIDLength),
		validatePort("port", input.Port),
		validatePositiveLimit("toast_duration", input.ToastDuration, maxTimeoutMs),
		validateArrayLen("chaos_rules", input.ChaosRules, maxChaosRules),
	}
	if input.ChaosConfig != nil {
		checks = append(checks, validateArrayLen("chaos_config.rules", input.ChaosConfig.Rules, maxChaosRules))
	}
	for _, err := range checks {
		if err != nil {
			return err
		}
	}
	for i, rule := range input.ChaosRules {
		if err := validateChaosRuleInput(fmt.Sprintf("chaos_rules[%d]", i), rule); err != nil {
			return err
		}
	}
	if input.ChaosConfig != nil {
		for i, rule := range input.ChaosConfig.Rules {
			if err := validateChaosRuleInput(fmt.Sprintf("chaos_config.rules[%d]", i), rule); err != nil {
				return err
			}
		}
	}
	if input.ChaosRule != nil {
		if err := validateChaosRuleInput("chaos_rule", *input.ChaosRule); err != nil {
			return err
		}
	}
	return nil
}

// validateChaosRuleInput validates a single ChaosRuleInput.
func validateChaosRuleInput(prefix string, rule ChaosRuleInput) error {
	checks := []error{
		validateStringLen(prefix+".id", rule.ID, maxIDLength),
		validateStringLen(prefix+".name", rule.Name, maxIDLength),
		validateStringLen(prefix+".type", rule.Type, maxIDLength),
		validateStringLen(prefix+".url_pattern", rule.URLPattern, maxURLLength),
		validateStringLen(prefix+".body_pattern", rule.BodyPattern, maxURLLength),
		validateStringLen(prefix+".graphql_operation", rule.GraphQLOperation, maxIDLength),
		validateStringLen(prefix+".error_message", rule.ErrorMessage, maxStringField),
		validateArrayLen(prefix+".methods", rule.Methods, maxArrayElements),
		validateArrayLen(prefix+".error_codes", rule.ErrorCodes, maxArrayElements),
	}
	for _, err := range checks {
		if err != nil {
			return err
		}
	}
	return nil
}

// validateProxyLogInput validates ProxyLogInput fields.
func validateProxyLogInput(input ProxyLogInput) error {
	checks := []error{
		validateStringLen("proxy_id", input.ProxyID, maxIDLength),
		validateStringLen("action", input.Action, maxIDLength),
		validateStringLen("url_pattern", input.URLPattern, maxURLLength),
		validateStringLen("since", input.Since, maxStringField),
		validateStringLen("until", input.Until, maxStringField),
		validateArrayLen("types", input.Types, maxArrayElements),
		validateArrayLen("methods", input.Methods, maxArrayElements),
		validateArrayLen("status_codes", input.StatusCodes, maxArrayElements),
		validateArrayLen("detail", input.Detail, maxArrayElements),
		validateArrayLen("diagnostic_levels", input.DiagnosticLevels, maxArrayElements),
		validateArrayLen("interaction_types", input.InteractionTypes, maxArrayElements),
		validateArrayLen("mutation_types", input.MutationTypes, maxArrayElements),
		validateArrayLen("frames", input.Frames, maxArrayElements),
		validateStringLen("message_pattern", input.MessagePattern, maxStringField),
		validatePositiveLimit("limit", input.Limit, maxLimit),
	}
	for _, err := range checks {
		if err != nil {
			return err
		}
	}
	// Reject unknown log types loudly. An unrecognised type would otherwise pass
	// straight through the filter and match nothing, indistinguishable from "no
	// entries of this type" — a silent no-op the agent cannot detect.
	for _, tp := range input.Types {
		if !proxy.IsValidLogType(tp) {
			return fmt.Errorf("unknown log type %q (valid: %s)", tp, strings.Join(proxy.LogTypeNames(), ", "))
		}
	}
	return nil
}

// validateCurrentPageInput validates CurrentPageInput fields.
func validateCurrentPageInput(input CurrentPageInput) error {
	checks := []error{
		validateStringLen("proxy_id", input.ProxyID, maxIDLength),
		validateStringLen("action", input.Action, maxIDLength),
		validateStringLen("session_id", input.SessionID, maxIDLength),
		validateArrayLen("detail", input.Detail, maxArrayElements),
		validatePositiveLimit("limit", input.Limit, maxLimit),
	}
	for _, err := range checks {
		if err != nil {
			return err
		}
	}
	return nil
}

// validateDetectInput validates DetectInput fields.
func validateDetectInput(input DetectInput) error {
	return validateStringLen("path", input.Path, maxPathLength)
}

// validateGetIncidentsInput validates GetIncidentsInput fields. It inherits the
// bounds get_errors enforced: retiring that tool must not leave its successor
// as the one unbounded query surface.
func validateGetIncidentsInput(input GetIncidentsInput) error {
	checks := []error{
		validateStringLen("action", input.Action, maxIDLength),
		validateStringLen("error_id", input.ErrorID, maxIDLength),
		validateStringLen("tag", input.Tag, maxStringField),
		validateStringLen("process_id", input.ProcessID, maxIDLength),
		validateStringLen("proxy_id", input.ProxyID, maxIDLength),
		validateStringLen("since", input.Since, maxStringField),
		validateStringLen("detail", input.Detail, maxIDLength),
		validatePositiveLimit("limit", input.Limit, maxLimit),
	}
	for _, err := range checks {
		if err != nil {
			return err
		}
	}
	if input.Profile != "" {
		if _, err := finding.ParseProfile(input.Profile); err != nil {
			return err
		}
	}
	return nil
}

// validateSnapshotInput validates SnapshotInput fields.
func validateSnapshotInput(input SnapshotInput) error {
	checks := []error{
		validateStringLen("action", input.Action, maxIDLength),
		validateStringLen("name", input.Name, maxIDLength),
		validateStringLen("baseline", input.Baseline, maxIDLength),
		validateStringLen("proxy_id", input.ProxyID, maxIDLength),
		validateStringLen("selector", input.Selector, maxStringField),
		validateArrayLen("pages", input.Pages, maxArrayElements),
	}
	for _, err := range checks {
		if err != nil {
			return err
		}
	}
	return nil
}

// validateBrowserInput validates BrowserInput fields.
func validateBrowserInput(input BrowserInput) error {
	checks := []error{
		validateStringLen("action", input.Action, maxIDLength),
		validateStringLen("id", input.ID, maxIDLength),
		validateStringLen("url", input.URL, maxURLLength),
		validateStringLen("proxy_id", input.ProxyID, maxIDLength),
		validateStringLen("binary_path", input.BinaryPath, maxPathLength),
	}
	for _, err := range checks {
		if err != nil {
			return err
		}
	}
	return nil
}

// validateAutomationInput validates AutomationInput fields.
func validateAutomationInput(input AutomationInput) error {
	checks := []error{
		validateStringLen("action", input.Action, maxIDLength),
		validateStringLen("id", input.ID, maxIDLength),
		validateStringLen("url", input.URL, maxURLLength),
		validateStringLen("proxy_id", input.ProxyID, maxIDLength),
		validateStringLen("type", input.Type, maxIDLength),
		validateStringLen("label", input.Label, maxIDLength),
		validateStringLen("selector", input.Selector, maxStringField),
		validateStringLen("viewport", input.Viewport, maxIDLength),
		validateStringLen("script", input.Script, maxCodeLength),
		validateStringLen("session_id", input.SessionID, maxIDLength),
	}
	for _, err := range checks {
		if err != nil {
			return err
		}
	}
	return nil
}

// validateTunnelInput validates TunnelInput fields.
func validateTunnelInput(input TunnelInput) error {
	checks := []error{
		validateStringLen("action", input.Action, maxIDLength),
		validateStringLen("id", input.ID, maxIDLength),
		validateStringLen("provider", input.Provider, maxIDLength),
		validateStringLen("local_host", input.LocalHost, maxStringField),
		validateStringLen("binary_path", input.BinaryPath, maxPathLength),
		validateStringLen("proxy_id", input.ProxyID, maxIDLength),
		validateToken("proxy_id", input.ProxyID),
		validateToken("id", input.ID),
		validatePort("local_port", input.LocalPort),
	}
	for _, err := range checks {
		if err != nil {
			return err
		}
	}
	return nil
}

// validateDaemonInput validates DaemonInput fields.
func validateDaemonInput(input DaemonInput) error {
	return validateStringLen("action", input.Action, maxIDLength)
}

// validateSessionInput validates SessionInput fields.
func validateSessionInput(input SessionInput) error {
	checks := []error{
		validateStringLen("action", input.Action, maxIDLength),
		validateStringLen("code", input.Code, maxIDLength),
		validateStringLen("message", input.Message, maxMessageLength),
		validateStringLen("duration", input.Duration, maxIDLength),
		validateStringLen("task_id", input.TaskID, maxIDLength),
	}
	for _, err := range checks {
		if err != nil {
			return err
		}
	}
	return nil
}

// validateStoreInput validates StoreInput fields.
func validateStoreInput(input StoreInput) error {
	checks := []error{
		validateStringLen("action", input.Action, maxIDLength),
		validateStringLen("scope", input.Scope, maxIDLength),
		validateStringLen("scope_key", input.ScopeKey, maxURLLength),
		validateStringLen("key", input.Key, maxStringField),
	}
	for _, err := range checks {
		if err != nil {
			return err
		}
	}
	// Validate metadata keys/values if present
	if err := validateArrayLen("metadata", mapKeys(input.Metadata), maxArrayElements); err != nil {
		return err
	}
	for k := range input.Metadata {
		if err := validateStringLen("metadata key", k, maxStringField); err != nil {
			return err
		}
	}
	return nil
}

// validateResponsiveAuditInputSize validates size limits for ResponsiveAuditInput.
// This complements the existing validateResponsiveAuditInput which validates semantics.
func validateResponsiveAuditInputSize(input ResponsiveAuditInput) error {
	checks := []error{
		validateStringLen("proxy_id", input.ProxyID, maxIDLength),
		validateArrayLen("viewports", input.Viewports, maxArrayElements),
		validateArrayLen("checks", input.Checks, maxArrayElements),
		validatePositiveLimit("timeout", input.Timeout, maxTimeoutMs),
	}
	for _, err := range checks {
		if err != nil {
			return err
		}
	}
	for i, vp := range input.Viewports {
		if err := validateStringLen(fmt.Sprintf("viewports[%d].name", i), vp.Name, maxIDLength); err != nil {
			return err
		}
	}
	for i, check := range input.Checks {
		if err := validateStringLen(fmt.Sprintf("checks[%d]", i), check, maxIDLength); err != nil {
			return err
		}
	}
	return nil
}

// mapKeys returns the keys of a map as a slice.
func mapKeys(m map[string]any) []string {
	if m == nil {
		return nil
	}
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	return keys
}

// validationError formats a validation error with the tool context.
func validationError(toolName string, err error) string {
	return fmt.Sprintf("invalid %s input: %s", toolName, strings.TrimSpace(err.Error()))
}
