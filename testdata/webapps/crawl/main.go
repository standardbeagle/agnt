// Disposable loopback shop for the crawl integration tests.
package main

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"time"
)

const member = "member@example.com"

// A single atomically replaced JSON file gives the SQLite reset/checksum
// semantics without adding a SQLite driver to agnt's vendored dependencies.
type database struct {
	Email, Verification, Token string
	SID, SignedInAs            string
	Order                      *order
}

type order struct {
	ID, Email, Status string
	Lines             []string
	Total             int
	Intent, Challenge string
	EarlySuccess      bool
}

func dbPath() string {
	if p := os.Getenv("DB"); p != "" {
		return p
	}
	return "db.json"
}

func replace(path string, b []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".crawl-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(b)
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), path)
}

func (d database) save() error {
	b, err := json.Marshal(d)
	if err != nil {
		return err
	}
	return replace(dbPath(), b)
}

func readDB() (database, error) {
	var d database
	b, err := os.ReadFile(dbPath())
	if os.IsNotExist(err) {
		return d, nil
	}
	if err != nil {
		return d, err
	}
	err = json.Unmarshal(b, &d)
	return d, err
}

func run(args []string, out io.Writer) error {
	switch {
	case len(args) == 1 && args[0] == "serve":
		ln, err := net.Listen("tcp4", "127.0.0.1:"+os.Getenv("PORT"))
		if err != nil {
			return err
		}
		defer ln.Close()
		if err := replace("port", []byte(strconv.Itoa(ln.Addr().(*net.TCPAddr).Port))); err != nil {
			return err
		}
		srv := http.Server{Handler: handler(), ReadTimeout: 10 * time.Second, WriteTimeout: 25 * time.Second, IdleTimeout: 30 * time.Second}
		return srv.Serve(ln)
	case len(args) == 2 && args[0] == "seed" && args[1] == "one-cart-item":
		seed := database{
			Email: member, Verification: "unverified",
			Order: &order{ID: "o1", Email: member, Status: "Draft", Lines: []string{"Canvas bag"}, Total: 4200},
		}
		if err := seed.save(); err != nil {
			return err
		}
		return checksum(io.Discard, "seeds.log")
	case len(args) == 1 && (args[0] == "reset" || args[0] == "checksum"):
		if args[0] == "reset" {
			if err := (database{}).save(); err != nil {
				return err
			}
			return checksum(out, "resets.log")
		}
		return checksum(out, "")
	default:
		return fmt.Errorf("usage: crawl serve | seed one-cart-item | reset | checksum")
	}
}

func checksum(out io.Writer, logName string) error {
	b, err := os.ReadFile(dbPath())
	if err != nil {
		return err
	}
	if logName != "" {
		f, err := os.OpenFile(filepath.Join(filepath.Dir(dbPath()), logName), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0600)
		if err != nil {
			return err
		}
		defer f.Close()
		out = io.MultiWriter(out, f)
	}
	_, err = fmt.Fprintf(out, "sha256 %x\n", sha256.Sum256(b))
	return err
}

func main() {
	if err := run(os.Args[1:], os.Stdout); err != nil {
		log.Fatal(err)
	}
}
