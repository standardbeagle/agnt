package replaytest

import (
	"context"
	"errors"
	"fmt"
	"strings"
)

// ReplayOptions is what a caller decides about one replay of a stored scenario.
type ReplayOptions struct {
	// Preset is the fuzz preset to run after the baseline; "" runs the
	// baseline only.
	Preset string
	// Runner builds the runner for the loaded scenario, and the credentials
	// it was given (nil when none), which are kept out of the run's errors.
	Runner func(sc *Scenario) (SeedRunner, *Auth, error)
	// Finish ends the work on the scenario: it refuses a scenario that changed
	// while the replay ran, and saves sc when save is set (the baseline run
	// filled in DOM skeletons). saved is false when it kept the file as it is.
	Finish func(sc *Scenario, loaded Content, save bool) (saved bool, err error)
}

// ReplayResult is a replay that ran to the end, passed or failed.
type ReplayResult struct {
	Scenario *Scenario
	Report   *Report
	// ReportJSON is the report as saved.
	ReportJSON []byte
	// OtherBaselines is set when this run captured DOM baselines and Finish
	// did not save them.
	OtherBaselines bool
}

// Replay runs the baseline seed lane (and an optional preset) of the named
// scenario, aggregates the seeds into one report and saves it as
// <name>.report.json. An error means the replay could not run to the end; the
// saved report then holds what ran and that error, or, when the scenario did
// not load, is removed, so it is never an older run's.
func (s *Store) Replay(ctx context.Context, name string, o ReplayOptions) (*ReplayResult, error) {
	sc, loaded, err := s.LoadScenarioContent(name)
	if err != nil {
		// No run happened: an older report must not read as this one's.
		msg := "failed to load scenario: " + err.Error()
		if cerr := s.ClearReport(name); cerr != nil {
			msg += "; the previous report could not be removed: " + cerr.Error()
		}
		return nil, errors.New(msg)
	}
	res := &ReplayResult{Scenario: sc, Report: NewReport(sc.Name)}
	if err := res.runSeeds(ctx, loaded, o); err != nil {
		msg := err.Error()
		res.Report.Error = msg
		if data, jerr := res.Report.JSON(); jerr == nil {
			if serr := s.SaveReport(sc.Name, data); serr != nil {
				msg += "; the report could not be saved: " + serr.Error()
			}
		}
		return nil, errors.New(msg)
	}
	if res.ReportJSON, err = res.Report.JSON(); err != nil {
		return nil, fmt.Errorf("failed to encode report: %w", err)
	}
	if err := s.SaveReport(sc.Name, res.ReportJSON); err != nil {
		return nil, fmt.Errorf("failed to save report: %w", err)
	}
	return res, nil
}

// runSeeds runs the seeds into res.Report and finishes the work on the
// scenario.
func (res *ReplayResult) runSeeds(ctx context.Context, loaded Content, o ReplayOptions) error {
	sc, agg := res.Scenario, res.Report
	// Always run the baseline; add the requested preset when set. Running all
	// presets on every call is heavy, so it is opt-in.
	presets := []string{""}
	if o.Preset != "" {
		if _, ok := Preset(o.Preset); !ok {
			return fmt.Errorf("unknown preset %q; available: %s", o.Preset, strings.Join(PresetNames(), ", "))
		}
		presets = append(presets, o.Preset)
	}
	runner, auth, err := o.Runner(sc)
	if err != nil {
		return err
	}
	for _, p := range presets {
		rep, err := runner.RunSeed(ctx, sc, p)
		if err != nil {
			return errors.New("replay failed: " + auth.Redact(err.Error()))
		}
		agg.Seeds = append(agg.Seeds, rep.Seeds...)
		agg.Crashes = append(agg.Crashes, rep.Crashes...)
		agg.BaselineCaptured += rep.BaselineCaptured
		agg.BaselineWithheld += rep.BaselineWithheld
		if rep.StaticAssets != nil {
			if agg.StaticAssets == nil {
				agg.StaticAssets = &StaticAssetOutcome{}
			}
			agg.StaticAssets.Add(*rep.StaticAssets)
		}
		if p == "" {
			agg.UnusedRecordings = rep.UnusedRecordings
		}
	}
	// The baseline run filled in DOM skeletons the scenario did not have yet;
	// persist them so later replays compare against this run.
	saved, err := o.Finish(sc, loaded, agg.BaselineCaptured > 0)
	res.OtherBaselines = agg.BaselineCaptured > 0 && !saved
	if !saved {
		agg.BaselineCaptured = 0
	}
	return err
}
