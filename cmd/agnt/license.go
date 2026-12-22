package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"time"

	"github.com/spf13/cobra"
	"github.com/standardbeagle/agnt/internal/license"
)

// getEnvSigningKey reads the signing private key from the environment, used by
// `agnt license issue` when --key is not given (server/CI flow).
func getEnvSigningKey() string {
	return strings.TrimSpace(os.Getenv("AGNT_LICENSE_SIGNING_KEY"))
}

var activateReplace bool

// activateCmd is the top-level activation entry point users reach for first.
var activateCmd = &cobra.Command{
	Use:   "activate <key | file | ->",
	Short: "Install an agnt Pro license key",
	Long: `Validate a license key against the embedded public key and install it.

The argument is the base32 license blob issued for your purchase, a file
holding it (such as a seat's file from the team admin page or the team zip,
for an air-gapped machine), or "-" to read it from standard input. It is
verified offline (no network) and stored per-user under XDG state.

A better license already installed (it runs longer, or grants something this
one does not) stays in use, and the new one is saved beside it; --replace uses
the new one anyway. No license is lost: ` + "`agnt license status`" + ` lists the
saved ones and ` + "`agnt license use <id>`" + ` switches.`,
	Args: cobra.ExactArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		key, err := activationKey(args[0], os.Stdin)
		if err != nil {
			return err
		}
		return runActivate(key, activateReplace)
	},
}

// licenseCmd groups status / deactivate / issue / keygen.
var licenseCmd = &cobra.Command{
	Use:   "license",
	Short: "Manage the agnt Pro license",
}

var licenseStatusCmd = &cobra.Command{
	Use:   "status",
	Short: "Show the installed license status",
	RunE: func(cmd *cobra.Command, args []string) error {
		return runLicenseStatus()
	},
}

var licenseDeactivateCmd = &cobra.Command{
	Use:   "deactivate",
	Short: "Remove the installed license",
	Long: `Remove the installed license and its device record from this machine.

Licenses saved beside it stay; --all removes them too.`,
	Args: cobra.NoArgs,
	RunE: func(cmd *cobra.Command, args []string) error {
		if err := license.Deactivate(deactivateAll); err != nil {
			return err
		}
		fmt.Println("License removed.")
		return printSaved()
	},
}

var deactivateAll bool

var licenseUseCmd = &cobra.Command{
	Use:   "use <id>",
	Short: "Switch to a license saved on this machine",
	Long: `Put a saved license in use. The one it replaces is saved in turn.

` + "`agnt license status`" + ` lists the saved licenses and their ids.`,
	Args: cobra.ExactArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		out, err := license.Use(args[0])
		if err != nil {
			return err
		}
		return printOutcome(out, fmt.Sprintf("Now using the license for %s (%s).", out.Email, out.Plan))
	},
}

var redeemServer string

var licenseRedeemCmd = &cobra.Command{
	Use:   "redeem <code>",
	Short: "Install your team seat's license with the code from your claim link",
	Long: `Exchange the one-time code from your claim link for your seat's license.

The license is verified offline before it is installed. A device token is saved
beside it so ` + "`agnt license refresh`" + ` can fetch the next one; refresh only ever
talks to the server you redeemed with.

The server is ` + license.DefaultServer + ` unless --server or ` + license.ServerEnv + ` names
another (HTTPS, or HTTP on loopback).

A better license already installed stays in use: the seat's license is then
saved beside it, and ` + "`agnt license use <id>`" + ` switches to it.`,
	Args: cobra.ExactArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		out, err := license.Redeem(context.Background(), nil, license.RedeemServer(redeemServer), args[0])
		if err != nil {
			return err
		}
		return printOutcome(out, fmt.Sprintf("Seat license installed for %s (%s).", out.Email, out.Plan))
	},
}

var licenseRefreshCmd = &cobra.Command{
	Use:   "refresh [id]",
	Short: "Fetch your seat's current license from the license server",
	Long: `Ask the server this machine redeemed with for your seat's current license.

Run it after your team's subscription renews. Pro features never contact the
network on their own; this command is the only time a seat license is renewed.

Without an id it refreshes the seat in use, or the one redeemed last; with the
id of a saved license or a seat (` + "`agnt license status`" + ` lists them), that one.`,
	Args: cobra.MaximumNArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		ref := ""
		if len(args) == 1 {
			ref = args[0]
		}
		out, err := license.Refresh(context.Background(), nil, ref)
		if err != nil {
			return err
		}
		return printOutcome(out, fmt.Sprintf("License refreshed for %s (%s).", out.Email, out.Plan))
	},
}

var (
	issueKey     string
	issueKeyFile string
	issueEmail   string
	issueCust    string
	issuePlan    string
	issueDays    int
	issueCaps    []string
	issueGrace   int
)

var licenseIssueCmd = &cobra.Command{
	Use:   "issue",
	Short: "Mint a license blob with a signing private key (server/admin use)",
	Long: `Sign a license payload into a distributable blob.

This signs offline with the root key, for the cases the license service
(agnt-license) does not cover. The signing private key must be kept secret
and is never embedded in the client binary. Pass it in a file (--key-file)
or AGNT_LICENSE_SIGNING_KEY; --key puts it on the command line, where other
users can see it in the process list and it lands in shell history.`,
	RunE: func(cmd *cobra.Command, args []string) error {
		return runLicenseIssue()
	},
}

var licenseKeygenCmd = &cobra.Command{
	Use:   "keygen",
	Short: "Generate a new signing keypair (server/admin setup)",
	Long: `Print a fresh ECDSA keypair. Embed the public key in the client
(internal/license/pubkey.b32) and keep the private key secret on the signing
server. Run once per signing identity.`,
	RunE: func(cmd *cobra.Command, args []string) error {
		priv, pub, err := license.GenerateKeypair()
		if err != nil {
			return err
		}
		fmt.Println("PRIVATE (keep secret, server-side only):")
		fmt.Println(priv)
		fmt.Println()
		fmt.Println("PUBLIC (embed in internal/license/pubkey.b32):")
		fmt.Println(pub)
		return nil
	},
}

func init() {
	licenseIssueCmd.Flags().StringVar(&issueKey, "key", "", "signing private key (base32; visible in the process list, prefer --key-file)")
	licenseIssueCmd.Flags().StringVar(&issueKeyFile, "key-file", "", "file holding the signing private key (base32); else AGNT_LICENSE_SIGNING_KEY")
	licenseIssueCmd.Flags().StringVar(&issueEmail, "email", "", "licensee email (required)")
	licenseIssueCmd.Flags().StringVar(&issueCust, "customer-id", "", "upstream customer id")
	licenseIssueCmd.Flags().StringVar(&issuePlan, "plan", "team", "plan label")
	licenseIssueCmd.Flags().IntVar(&issueDays, "days", 365, "days until expiry")
	licenseIssueCmd.Flags().IntVar(&issueGrace, "grace-days", -1, "days Pro keeps working after the expiry, 0 to 14 (default 14, or 0 for plan trial)")
	licenseIssueCmd.Flags().StringSliceVar(&issueCaps, "caps", []string{
		string(license.CapWholeSite),
		string(license.CapAnalysisReport),
		string(license.CapComponentExtract),
		string(license.CapAdvancedTesting),
	}, "granted capability keys")

	licenseRedeemCmd.Flags().StringVar(&redeemServer, "server", "", "license server origin (default "+license.DefaultServer+")")

	activateCmd.Flags().BoolVar(&activateReplace, "replace", false, "use this license even when the installed one is better")
	licenseDeactivateCmd.Flags().BoolVar(&deactivateAll, "all", false, "also remove the licenses saved on this machine")

	licenseCmd.AddCommand(licenseStatusCmd)
	licenseCmd.AddCommand(licenseUseCmd)
	licenseCmd.AddCommand(licenseRedeemCmd)
	licenseCmd.AddCommand(licenseRefreshCmd)
	licenseCmd.AddCommand(licenseDeactivateCmd)
	licenseCmd.AddCommand(licenseIssueCmd)
	licenseCmd.AddCommand(licenseKeygenCmd)

	rootCmd.AddCommand(activateCmd)
	rootCmd.AddCommand(licenseCmd)
}

// maxLicenseFile bounds what activate reads from a file or stdin; a license
// blob is a few hundred bytes.
const maxLicenseFile = 64 << 10

// activationKey resolves activate's argument: "-" reads stdin, an existing
// regular file is read, anything else is the key itself. A license blob is
// base32 and never names a file, so the two cannot be confused.
func activationKey(arg string, stdin io.Reader) (string, error) {
	var r io.Reader
	switch {
	case arg == "-":
		r = stdin
	default:
		info, err := os.Stat(arg)
		if err != nil || !info.Mode().IsRegular() {
			return strings.TrimSpace(arg), nil
		}
		f, err := os.Open(arg)
		if err != nil {
			return "", fmt.Errorf("reading license file: %w", err)
		}
		defer f.Close()
		r = f
	}
	b, err := io.ReadAll(io.LimitReader(r, maxLicenseFile+1))
	if err != nil {
		return "", fmt.Errorf("reading license: %w", err)
	}
	if len(b) > maxLicenseFile {
		return "", fmt.Errorf("license input is larger than %d bytes; is this the right file?", maxLicenseFile)
	}
	key := strings.TrimSpace(string(b))
	if key == "" {
		return "", fmt.Errorf("no license in the input")
	}
	return key, nil
}

func runActivate(key string, replace bool) error {
	out, err := license.Activate(key, replace)
	var revoked *license.RevokedError
	if errors.As(err, &revoked) {
		return revoked
	}
	if errors.Is(err, license.ErrInvalidLicense) {
		return fmt.Errorf("invalid license key: %w", err)
	}
	if err != nil {
		return err
	}
	return printOutcome(out, fmt.Sprintf("License activated for %s (%s).", out.Email, out.Plan))
}

// printOutcome says which license is in use after an install, and how to
// choose the other one. done is the sentence for the plain case.
func printOutcome(out *license.Outcome, done string) error {
	defer func() {
		if out.Withdrawn != nil {
			fmt.Printf("The license that was in use no longer works: %s.\n", out.Withdrawn)
		}
		if out.Warning != "" {
			fmt.Printf("Warning: %s\n", out.Warning)
		}
	}()
	if out.InUse {
		fmt.Println(done)
		printStatus(license.Evaluate(out.Payload, time.Now()))
		if len(out.Lost) > 0 {
			fmt.Printf("It does not include %s, which the license before it did.\n", strings.Join(out.Lost, ", "))
		}
		if out.SavedID != "" {
			fmt.Printf("The license it replaced%s is saved. To switch back: `agnt license use %s`\n", describeLicense(out.Other), out.SavedID)
		}
		return nil
	}
	fmt.Printf("Kept the license already in use%s: %s.\n", describeLicense(out.Other), out.Kept)
	fmt.Printf("The new license%s is saved. To use it instead: `agnt license use %s`\n", describeLicense(out.Payload), out.SavedID)
	return nil
}

// describeLicense is " (plan, works until date)", grace included, or nothing for a license this version
// cannot read.
func describeLicense(p *license.Payload) string {
	if p == nil {
		return ""
	}
	return fmt.Sprintf(" (%s, works until %s)", p.Plan, p.ServesUntil().UTC().Format(time.DateOnly))
}

// printSaved lists the licenses set aside on this machine, if any.
func printSaved() error {
	saved, err := license.List()
	if err != nil {
		return fmt.Errorf("listing the saved licenses: %w", err)
	}
	if len(saved) == 0 {
		return nil
	}
	fmt.Println("Saved on this machine, not in use (`agnt license use <id>` switches):")
	for _, s := range saved {
		what := "does not verify on this version of agnt"
		var revoked *license.RevokedError
		switch p := s.Status.Payload; {
		case s.Err != nil:
			what = "cannot be read: " + s.Err.Error()
		case errors.As(s.Status.Problem, &revoked):
			what = revoked.Error()
		case p != nil:
			what = fmt.Sprintf("%s, %s, works until %s, %s", p.Email, p.Plan, p.ServesUntil().UTC().Format(time.DateOnly), s.Status.State)
		case s.Status.State == license.StateMissing:
			what = fmt.Sprintf("a redeemed seat without a license: `agnt license refresh %s` fetches it", s.ID)
		}
		fmt.Printf("  %s  %s\n", s.ID, what)
	}
	return nil
}

func runLicenseStatus() error {
	if err := printInstalled(); err != nil {
		return err
	}
	return printSaved()
}

func printInstalled() error {
	if license.DevTrust {
		fmt.Println("Dev build: also accepts dev licenses (scripts/dev-license.sh). Release builds do not.")
	}
	blob, err := license.Load()
	if err == license.ErrNoLicense {
		fmt.Println("No license installed. Run `agnt activate <key>` to enable Pro features.")
		return nil
	}
	if err != nil {
		return err
	}
	payload, key, err := license.ValidateKey(blob)
	var revoked *license.RevokedError
	if errors.As(err, &revoked) {
		fmt.Printf("Installed license no longer works: %s.\n", revoked)
		return nil
	}
	if err != nil {
		fmt.Println("Installed license is INVALID — re-run `agnt activate <key>` with a valid key.")
		return nil
	}
	printStatus(license.Evaluate(payload, time.Now()))
	if key == license.DevKeyName {
		fmt.Println("  Signed by:    the dev key (works only in dev builds)")
	}
	return nil
}

func printStatus(st license.Status) {
	if st.Payload != nil {
		fmt.Printf("  Email:        %s\n", st.Payload.Email)
		fmt.Printf("  Plan:         %s\n", st.Payload.Plan)
		if st.Payload.SeatID != "" {
			fmt.Printf("  Team seat:    %s (team %s)\n", st.Payload.SeatID, st.Payload.TeamID)
		}
		fmt.Printf("  Expiry:       %s\n", st.Payload.Expiry.Format("2006-01-02"))
		fmt.Printf("  Capabilities: %s\n", strings.Join(st.Payload.Capabilities, ", "))
	}
	fmt.Printf("  State:        %s\n", st.State)
	switch st.State {
	case license.StateValid:
		fmt.Printf("  Days left:    %d\n", st.DaysLeft)
	case license.StateGrace:
		fmt.Printf("  GRACE:        expired; Pro works for %d more day(s). Renew soon.\n", st.DaysLeft)
	case license.StateExpired:
		if st.Payload != nil && st.Payload.Trial() {
			fmt.Println("  EXPIRED:      the free trial has ended; Pro features are blocked.")
		} else {
			fmt.Println("  EXPIRED:      Pro features are blocked. Renew and re-activate.")
		}
	}
	// A seat license ends at the team's paid-through date; after a renewal the
	// next one is one command away (Pro never fetches it by itself).
	if st.Payload != nil && st.Payload.SeatID != "" && !st.Payload.Trial() && (st.State == license.StateGrace || st.State == license.StateExpired || st.DaysLeft <= 10) {
		fmt.Println("  Renewed?      Run `agnt license refresh` to fetch your seat's next license.")
	}
}

func runLicenseIssue() error {
	key := issueKey
	if key == "" && issueKeyFile != "" {
		k, err := activationKey(issueKeyFile, nil)
		if err != nil {
			return fmt.Errorf("read --key-file: %w", err)
		}
		if k == strings.TrimSpace(issueKeyFile) {
			return fmt.Errorf("read --key-file: %s is not a readable file", issueKeyFile)
		}
		key = k
	}
	if key == "" {
		key = getEnvSigningKey()
	}
	if key == "" {
		return fmt.Errorf("no signing key: pass --key-file or set AGNT_LICENSE_SIGNING_KEY")
	}
	if issueEmail == "" {
		return fmt.Errorf("--email is required")
	}
	nowT := time.Now().UTC()
	p := &license.Payload{
		Email:        issueEmail,
		CustomerID:   issueCust,
		Plan:         issuePlan,
		IssuedAt:     nowT,
		Expiry:       nowT.Add(time.Duration(issueDays) * 24 * time.Hour),
		Capabilities: issueCaps,
	}
	if issueGrace >= 0 {
		p.GraceDays = &issueGrace
	}
	blob, err := license.Mint(key, p)
	if err != nil {
		return fmt.Errorf("minting license: %w", err)
	}
	fmt.Println(blob)
	return nil
}
