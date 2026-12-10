package main

import (
	"context"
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

// activateCmd is the top-level activation entry point users reach for first.
var activateCmd = &cobra.Command{
	Use:   "activate <key | file | ->",
	Short: "Install an agnt Pro license key",
	Long: `Validate a license key against the embedded public key and install it.

The argument is the base32 license blob issued for your purchase, a file
holding it (such as a seat's file from the team admin page or the team zip,
for an air-gapped machine), or "-" to read it from standard input. It is
verified offline (no network) and stored per-user under XDG state.`,
	Args: cobra.ExactArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		key, err := activationKey(args[0], os.Stdin)
		if err != nil {
			return err
		}
		return runActivate(key)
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
	RunE: func(cmd *cobra.Command, args []string) error {
		if err := license.Remove(); err != nil {
			return err
		}
		if err := license.RemoveDevice(); err != nil {
			return err
		}
		fmt.Println("License removed.")
		return nil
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
another (HTTPS, or HTTP on loopback).`,
	Args: cobra.ExactArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		p, err := license.Redeem(context.Background(), nil, license.RedeemServer(redeemServer), args[0])
		if err != nil {
			return err
		}
		fmt.Printf("Seat license installed for %s (%s).\n", p.Email, p.Plan)
		printStatus(license.Evaluate(p, time.Now()))
		return nil
	},
}

var licenseRefreshCmd = &cobra.Command{
	Use:   "refresh",
	Short: "Fetch your seat's current license from the license server",
	Long: `Ask the server this machine redeemed with for your seat's current license.

Run it after your team's subscription renews. Pro features never contact the
network on their own; this command is the only time a seat license is renewed.`,
	Args: cobra.NoArgs,
	RunE: func(cmd *cobra.Command, args []string) error {
		p, err := license.Refresh(context.Background(), nil)
		if err != nil {
			return err
		}
		fmt.Printf("License refreshed for %s (%s).\n", p.Email, p.Plan)
		printStatus(license.Evaluate(p, time.Now()))
		return nil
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
	licenseIssueCmd.Flags().StringSliceVar(&issueCaps, "caps", []string{
		string(license.CapWholeSite),
		string(license.CapAnalysisReport),
		string(license.CapComponentExtract),
		string(license.CapAdvancedTesting),
	}, "granted capability keys")

	licenseRedeemCmd.Flags().StringVar(&redeemServer, "server", "", "license server origin (default "+license.DefaultServer+")")

	licenseCmd.AddCommand(licenseStatusCmd)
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

func runActivate(key string) error {
	payload, err := license.Validate(key)
	if err != nil {
		return fmt.Errorf("invalid license key: %w", err)
	}
	if err := license.Save(key); err != nil {
		return fmt.Errorf("storing license: %w", err)
	}
	st := license.Evaluate(payload, time.Now())
	fmt.Printf("License activated for %s (%s).\n", payload.Email, payload.Plan)
	printStatus(st)
	return nil
}

func runLicenseStatus() error {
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
		fmt.Println("  EXPIRED:      Pro features are blocked. Renew and re-activate.")
	}
	// A seat license ends at the team's paid-through date; after a renewal the
	// next one is one command away (Pro never fetches it by itself).
	if st.Payload != nil && st.Payload.SeatID != "" && (st.State == license.StateGrace || st.State == license.StateExpired || st.DaysLeft <= 10) {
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
	blob, err := license.Mint(key, p)
	if err != nil {
		return fmt.Errorf("minting license: %w", err)
	}
	fmt.Println(blob)
	return nil
}
