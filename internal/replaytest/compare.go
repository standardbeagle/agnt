package replaytest

import (
	"context"
	"errors"
	"fmt"
	"math"
	"sort"
	"time"
)

// MaxCompareRuns bounds compare: each run starts a browser.
const MaxCompareRuns = 20

// DefaultCompareRuns is the number of runs per lane when the caller names none.
const DefaultCompareRuns = 3

// MinCompareRuns is the fewest runs per lane compare accepts: below three, a
// median is one run's luck and a flake rate is 0 or 1.
const MinCompareRuns = 3

// CompareMethod says what compare's clock measures. It travels with every
// comparison so a reader does not take it for their own suite's time.
const CompareMethod = "Times agnt's own replay driver: every run starts a fresh headless Chrome, " +
	"drives the recorded steps, waits after each step for the requests the recording saw it start (at least 300ms), and closes the browser. " +
	"A suite runner that keeps one browser open pays the browser start once, not per test, " +
	"so read the saved seconds, not only the ratio."

// SeedRunner runs a scenario once. *Driver is the production implementation;
// tests substitute a scripted one.
type SeedRunner interface {
	RunSeed(ctx context.Context, sc *Scenario, preset string) (*Report, error)
}

// RunTiming is one measured run of a lane.
type RunTiming struct {
	Lane       string   `json:"lane"` // "live" or "replay"
	Index      int      `json:"index"`
	DurationMs int64    `json:"duration_ms"`
	Passed     bool     `json:"passed"`
	Failures   []string `json:"failures,omitempty"`
	// Notes are the run's non-failures (an unrecorded prefetch).
	Notes []string `json:"notes,omitempty"`
	// Unused are the recordings a replay run never served.
	Unused []string `json:"unused_recordings,omitempty"`
}

// LaneSummary aggregates one lane's runs.
type LaneSummary struct {
	Runs     int   `json:"runs"`
	Passes   int   `json:"passes"`
	Failures int   `json:"failures"`
	MedianMs int64 `json:"median_ms"`
	MeanMs   int64 `json:"mean_ms"`
	// TotalMs is the lane's whole measured wall time, failed runs at the
	// length they really took.
	TotalMs int64 `json:"total_ms"`
	MinMs   int64 `json:"min_ms"`
	MaxMs   int64 `json:"max_ms"`
	// FlakeRate is Failures/Runs: the same scenario against the same build,
	// so a failure is the environment's, not the code's. FlakeMeasured is
	// false below two runs, where one outcome says nothing about a rate.
	FlakeRate     float64 `json:"flake_rate"`
	FlakeMeasured bool    `json:"flake_measured"`
}

// Summarize aggregates runs. A lane with no runs is all zeros.
func Summarize(runs []RunTiming) LaneSummary {
	s := LaneSummary{Runs: len(runs)}
	if len(runs) == 0 {
		return s
	}
	ds := make([]int64, 0, len(runs))
	var total int64
	for _, r := range runs {
		if r.Passed {
			s.Passes++
		} else {
			s.Failures++
		}
		ds = append(ds, r.DurationMs)
		total += r.DurationMs
	}
	sort.Slice(ds, func(i, j int) bool { return ds[i] < ds[j] })
	if n := len(ds); n%2 == 1 {
		s.MedianMs = ds[n/2]
	} else {
		s.MedianMs = (ds[n/2-1] + ds[n/2]) / 2
	}
	s.TotalMs = total
	s.MeanMs = total / int64(len(ds))
	s.MinMs, s.MaxMs = ds[0], ds[len(ds)-1]
	s.FlakeRate = float64(s.Failures) / float64(s.Runs)
	s.FlakeMeasured = s.Runs >= 2
	return s
}

// GridInputs are the caller's numbers for the cloud-grid estimate. None has a
// default: a vendor price, a CI volume and a usable-minutes figure are all the
// caller's facts, and the output echoes them so a reader can check each one.
type GridInputs struct {
	PricePerParallelMonth   float64 `json:"price_per_parallel_month"`
	PriceSource             string  `json:"price_source"`
	RunsPerMonth            int     `json:"runs_per_month"`
	MinutesPerParallelMonth float64 `json:"minutes_per_parallel_month"`
}

// Validate reports the first missing or impossible input.
func (g GridInputs) Validate() error {
	switch {
	case !(g.PricePerParallelMonth > 0) || math.IsInf(g.PricePerParallelMonth, 0):
		return errors.New("grid.price_per_parallel_month must be a positive USD amount (from the vendor's public pricing page)")
	case g.PriceSource == "":
		return errors.New("grid.price_source is required: the pricing page URL and the date you read it")
	case g.RunsPerMonth <= 0:
		return errors.New("grid.runs_per_month must be positive: how often CI runs this suite")
	case !(g.MinutesPerParallelMonth > 0) || math.IsInf(g.MinutesPerParallelMonth, 0):
		return errors.New("grid.minutes_per_parallel_month must be positive: the minutes one parallel session gives you in your CI window")
	}
	return nil
}

// GridFormula is the estimate's arithmetic, carried in every estimate. The
// per-run minutes are the lane's measured total divided by its runs, so a
// failed run counts at the length it really took (a timeout costs its
// timeout), and each failure is rerun once at that mean.
const GridFormula = "live_mean_minutes = live_total_minutes / live_runs (failed runs at their measured length); " +
	"grid_minutes_month = live_mean_minutes × runs_per_month × (1 + live_flake_rate); " +
	"parallels_needed = ceil(grid_minutes_month / minutes_per_parallel_month); " +
	"estimated_cost_month = parallels_needed × price_per_parallel_month; " +
	"ci_minutes_saved_month = (live_mean_minutes × (1 + live_flake_rate) − replay_mean_minutes × (1 + replay_flake_rate)) × runs_per_month"

// GridCaveat travels with every estimate.
const GridCaveat = "Estimate. The minutes are agnt's driver in local headless Chrome; a grid session " +
	"also pays remote session start, so grid minutes run higher. Replay takes the backend and the " +
	"third parties out of the run (the front end is still served live); it does not replace " +
	"cross-browser or real-device coverage on a grid. The price is the caller's input, not a quote."

// GridEstimate is the cloud-grid cost of running this suite live, from
// measured minutes and the caller's inputs.
type GridEstimate struct {
	Estimate bool       `json:"estimate"` // always true: labels the numbers
	Inputs   GridInputs `json:"inputs"`
	// LiveTotalMs and LiveRuns are the measurement the per-run minutes come
	// from, echoed so the arithmetic can be checked.
	LiveTotalMs             int64   `json:"live_total_ms"`
	LiveRuns                int     `json:"live_runs"`
	LiveMinutesPerRun       float64 `json:"live_minutes_per_run"`
	ReplayMinutesPerRun     float64 `json:"replay_minutes_per_run"`
	RetryFactor             float64 `json:"retry_factor"`
	GridMinutesPerMonth     float64 `json:"grid_minutes_per_month"`
	ParallelsNeeded         int     `json:"parallels_needed"`
	EstimatedMonthlyCostUSD float64 `json:"estimated_monthly_cost_usd"`
	CIMinutesSavedPerMonth  float64 `json:"ci_minutes_saved_per_month"`
	Formula                 string  `json:"formula"`
	Caveat                  string  `json:"caveat"`
}

// EstimateGrid applies GridFormula to measured lanes. Per-run minutes are the
// lane's total over its runs, failed runs included at their real length;
// retries are one rerun per failed run, at the lane's measured flake rate.
func EstimateGrid(live, replay LaneSummary, in GridInputs) GridEstimate {
	perRun := func(s LaneSummary) float64 {
		if s.Runs == 0 {
			return 0
		}
		return float64(s.TotalMs) / float64(s.Runs) / 60000
	}
	liveMin := perRun(live)
	replayMin := perRun(replay)
	retry := 1 + live.FlakeRate
	gridMin := liveMin * float64(in.RunsPerMonth) * retry
	parallels := 0
	if gridMin > 0 {
		parallels = int(math.Ceil(gridMin / in.MinutesPerParallelMonth))
	}
	saved := (liveMin*retry - replayMin*(1+replay.FlakeRate)) * float64(in.RunsPerMonth)
	return GridEstimate{
		Estimate:                true,
		Inputs:                  in,
		LiveTotalMs:             live.TotalMs,
		LiveRuns:                live.Runs,
		LiveMinutesPerRun:       liveMin,
		ReplayMinutesPerRun:     replayMin,
		RetryFactor:             retry,
		GridMinutesPerMonth:     gridMin,
		ParallelsNeeded:         parallels,
		EstimatedMonthlyCostUSD: float64(parallels) * in.PricePerParallelMonth,
		CIMinutesSavedPerMonth:  saved,
		Formula:                 GridFormula,
		Caveat:                  GridCaveat,
	}
}

// Comparison is the result of Compare, saved as <name>.compare.json.
type Comparison struct {
	Scenario    string      `json:"scenario"`
	MeasuredAt  string      `json:"measured_at"`
	RunsPerLane int         `json:"runs_per_lane"`
	Runs        []RunTiming `json:"runs"`
	Live        LaneSummary `json:"live"`
	Replay      LaneSummary `json:"replay"`
	// Method says what the clock measures (CompareMethod).
	Method        string  `json:"method"`
	Speedup       float64 `json:"speedup"` // live median ÷ replay median
	SavedMsPerRun int64   `json:"saved_ms_per_run"`
	// MeanSpeedup is live mean ÷ replay mean: unlike the median, it carries
	// the failed runs, which on a flaky backend are most of the time.
	MeanSpeedup float64 `json:"mean_speedup"`
	// SavedMsTotal is live total − replay total over the same run count.
	SavedMsTotal int64 `json:"saved_ms_total"`
	// BaselineCaptured counts DOM signatures the replay lane recorded; the
	// caller persists the scenario when it is non-zero.
	BaselineCaptured int           `json:"baseline_captured,omitempty"`
	Grid             *GridEstimate `json:"grid,omitempty"`
	// NoValidComparison is set when a lane failed every run: a run that
	// fails early is fast for the wrong reason, so no speedup, saving or grid
	// estimate is reported. It names each lane's failure count.
	NoValidComparison string `json:"no_valid_comparison,omitempty"`
	// UnusedRecordings are the recordings no replay run served: the flow
	// the lanes timed did not reach them (unused.go).
	UnusedRecordings []string `json:"unused_recordings,omitempty"`
}

// noValidComparison returns why live and replay cannot be compared, or "":
// a lane that failed every run measured nothing comparable.
func noValidComparison(live, replay LaneSummary) string {
	if live.Passes > 0 && replay.Passes > 0 {
		return ""
	}
	return fmt.Sprintf("no valid comparison: a lane failed every run (live %d/%d failed, replay %d/%d failed); fix the failing lane and compare again",
		live.Failures, live.Runs, replay.Failures, replay.Runs)
}

// ValidateCompareRuns rejects a run count compare cannot report on: fewer
// than MinCompareRuns, or more than MaxCompareRuns. Zero means the default
// and is the caller's to substitute.
func ValidateCompareRuns(runs int) error {
	if runs < MinCompareRuns || runs > MaxCompareRuns {
		return fmt.Errorf("runs must be between %d and %d per lane (got %d): below %d a median is one run's luck and a flake rate is 0 or 1; each run starts a browser",
			MinCompareRuns, MaxCompareRuns, runs, MinCompareRuns)
	}
	return nil
}

// Compare runs the scenario runs times in each lane, interleaved (replay,
// live, replay, live, …) so drift on the machine lands on both lanes alike.
// Replay goes first so a scenario without DOM signatures gets its baseline
// from a deterministic run before any live run is compared. A run that fails
// is a measurement; an error from a runner (the browser would not start)
// aborts. grid may be nil (no estimate).
func Compare(ctx context.Context, sc *Scenario, runs int, live, replay SeedRunner, grid *GridInputs) (*Comparison, error) {
	if runs == 0 {
		runs = DefaultCompareRuns
	}
	if err := ValidateCompareRuns(runs); err != nil {
		return nil, err
	}
	if grid != nil {
		if err := grid.Validate(); err != nil {
			return nil, err
		}
	}
	c := &Comparison{Scenario: sc.Name, RunsPerLane: runs, MeasuredAt: time.Now().UTC().Format(time.RFC3339), Method: CompareMethod}
	var liveRuns, replayRuns []RunTiming
	var unusedRuns [][]string
	for i := 0; i < runs; i++ {
		for _, lane := range []struct {
			name string
			r    SeedRunner
			out  *[]RunTiming
		}{{"replay", replay, &replayRuns}, {"live", live, &liveRuns}} {
			rep, err := lane.r.RunSeed(ctx, sc, "")
			if err != nil {
				return nil, fmt.Errorf("%s run %d: %w", lane.name, i+1, err)
			}
			if len(rep.Seeds) != 1 {
				return nil, fmt.Errorf("%s run %d: expected one seed result, got %d", lane.name, i+1, len(rep.Seeds))
			}
			seed := rep.Seeds[0]
			failures := append([]string(nil), seed.Failures...)
			for _, cr := range rep.Crashes {
				failures = append(failures, "js error: "+cr.Error)
			}
			t := RunTiming{Lane: lane.name, Index: i + 1, DurationMs: seed.DurationMs, Passed: seed.Passed && len(rep.Crashes) == 0, Failures: failures, Notes: seed.Notes, Unused: seed.Unused}
			if lane.name == "replay" {
				unusedRuns = append(unusedRuns, seed.Unused)
			}
			*lane.out = append(*lane.out, t)
			c.Runs = append(c.Runs, t)
			c.BaselineCaptured += rep.BaselineCaptured
		}
	}
	c.Live, c.Replay = Summarize(liveRuns), Summarize(replayRuns)
	c.UnusedRecordings = commonUnused(unusedRuns)
	if why := noValidComparison(c.Live, c.Replay); why != "" {
		c.NoValidComparison = why
		return c, nil
	}
	if c.Replay.MedianMs > 0 {
		c.Speedup = float64(c.Live.MedianMs) / float64(c.Replay.MedianMs)
	}
	c.SavedMsPerRun = c.Live.MedianMs - c.Replay.MedianMs
	if c.Replay.MeanMs > 0 {
		c.MeanSpeedup = float64(c.Live.MeanMs) / float64(c.Replay.MeanMs)
	}
	c.SavedMsTotal = c.Live.TotalMs - c.Replay.TotalMs
	if grid != nil {
		est := EstimateGrid(c.Live, c.Replay, *grid)
		c.Grid = &est
	}
	return c, nil
}
