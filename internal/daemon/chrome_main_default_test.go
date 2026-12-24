//go:build !chromee2e

package daemon

// requireChrome does nothing: without the chromee2e tag no test starts Chrome.
func requireChrome() {}
