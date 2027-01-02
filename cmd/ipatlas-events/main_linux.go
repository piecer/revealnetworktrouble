// Command ipatlas-events converts operator-supplied, positive observations of
// approved assets. It does not query interfaces, send traffic or access a DB.
package main

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/netip"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"
)

const (
	maxBytes    = 8 << 20
	maxLine     = 4096
	maxRows     = 10000
	assetHeader = "scope_id\tvrf\tsource\tevidence_type\tip"
	eventHeader = assetHeader + "\tobserved_at\trecord_id"
)

var (
	label = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$`)
	vrfID = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,31}$`)
	stamp = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$`)
)

type event struct {
	Version  int    `json:"schema_version"`
	Scope    string `json:"scope_id"`
	VRF      string `json:"vrf"`
	Source   string `json:"source"`
	Evidence string `json:"evidence_type"`
	IP       string `json:"ip"`
	Observed string `json:"observed_at"`
	ID       string `json:"event_id"`
}

type summary struct {
	Approved   int    `json:"approved"`
	Observed   int    `json:"observed"`
	Unknown    int    `json:"unknown"`
	Records    int    `json:"records"`
	Events     int    `json:"events"`
	Duplicates int    `json:"duplicates"`
	SHA256     string `json:"sha256"`
}

func main() {
	os.Exit(run(os.Args[1:], time.Now(), os.Stdout, os.Stderr))
}

func run(args []string, now time.Time, out, diag io.Writer) int {
	check := len(args) == 3 && args[0] == "check"
	export := len(args) == 4 && args[0] == "export"
	if !check && !export {
		fmt.Fprintln(diag, "usage: ipatlas-events check approved.tsv observations.tsv")
		fmt.Fprintln(diag, "       ipatlas-events export approved.tsv observations.tsv events.jsonl")
		return 2
	}
	data, stats, err := convert(args[1], args[2], now)
	if err != nil {
		fmt.Fprintln(diag, err)
		return 1
	}
	if export && publish(args[3], data) != nil {
		fmt.Fprintln(diag, "cannot publish new event file")
		return 1
	}
	if err := json.NewEncoder(out).Encode(stats); err != nil {
		fmt.Fprintln(diag, "summary write failed; check destination before retrying an export")
		return 1
	}
	return 0
}

func convert(approved, records string, now time.Time) ([]byte, summary, error) {
	var stats summary
	var scope [4]string
	observed := make(map[string]bool)
	err := readRows(approved, "approved", assetHeader, func(row []string) error {
		key := [4]string(row[:4])
		if len(observed) == 0 {
			scope = key
		}
		if key != scope || !label.MatchString(key[0]) || !vrfID.MatchString(key[1]) || !label.MatchString(key[2]) ||
			(key[3] != "ARP" && key[3] != "LEASE") {
			return errors.New("invalid or mixed scope")
		}
		ip, err := netip.ParseAddr(row[4])
		if err != nil || !ip.Is4() || !ip.IsPrivate() {
			return errors.New("expected private IPv4")
		}
		if _, exists := observed[row[4]]; exists {
			return errors.New("duplicate address")
		}
		observed[row[4]] = false
		return nil
	})
	if err != nil {
		return nil, stats, err
	}
	stats.Approved = len(observed)
	// Match IPAtlas replay semantics: identity belongs to the source, not to
	// the address or timestamp. A changed value for that ID is a conflict.
	seen := make(map[string]event)
	var data bytes.Buffer
	encoder := json.NewEncoder(&data)
	err = readRows(records, "observations", eventHeader, func(row []string) error {
		ip := row[4]
		found, ok := observed[ip]
		if !ok || [4]string(row[:4]) != scope {
			return errors.New("not approved for this scope")
		}
		at, err := time.ParseInLocation(time.RFC3339, row[5], time.UTC)
		if err != nil || !stamp.MatchString(row[5]) || at.Year() < 1 || at.UTC().Year() < 1 || at.After(now) || !label.MatchString(row[6]) {
			return errors.New("invalid observation time or record id")
		}
		id := fmt.Sprintf("cn1:%x", sha256.Sum256([]byte(scope[2]+"\x00"+row[6])))
		e := event{
			Version: 1, Scope: scope[0], VRF: scope[1], Source: scope[2], Evidence: scope[3],
			IP: ip, Observed: at.UTC().Format(time.RFC3339Nano), ID: id,
		}
		stats.Records++
		if prior, exists := seen[id]; exists {
			if e != prior {
				return errors.New("conflicting record id")
			}
			stats.Duplicates++
			return nil
		}
		seen[id] = e
		if !found {
			stats.Observed++
			observed[ip] = true
		}
		start := data.Len()
		if err := encoder.Encode(e); err != nil || data.Len()-start-1 > maxLine || data.Len() > maxBytes {
			return errors.New("event output limit exceeded")
		}
		stats.Events++
		return nil
	})
	if err != nil {
		return nil, stats, err
	}
	stats.Unknown = stats.Approved - stats.Observed
	stats.SHA256 = fmt.Sprintf("%x", sha256.Sum256(data.Bytes()))
	return data.Bytes(), stats, nil
}

// Only finished local files are inputs. Check the opened identity as well as
// the pathname, and never wait for a writer on a substituted FIFO.
func readRows(path, kind, header string, visit func([]string) error) error {
	failed := fmt.Errorf("%s: expected stable regular file within size limit", kind)
	before, err := os.Lstat(path)
	if err != nil || !before.Mode().IsRegular() || before.Size() > maxBytes {
		return failed
	}
	f, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK|syscall.O_NOCTTY, 0)
	if err != nil {
		return failed
	}
	defer f.Close()
	same := func(info os.FileInfo, err error) bool {
		return err == nil && os.SameFile(before, info) && info.Mode().IsRegular() && info.Size() == before.Size() &&
			info.ModTime() == before.ModTime() && info.Sys().(*syscall.Stat_t).Ctim == before.Sys().(*syscall.Stat_t).Ctim
	}
	if !same(f.Stat()) {
		return failed
	}
	input := &io.LimitedReader{R: f, N: maxBytes + 1}
	s := bufio.NewScanner(input)
	s.Buffer(make([]byte, maxLine+2), maxLine+2)
	width := strings.Count(header, "\t") + 1
	line := 0
	for s.Scan() {
		line++
		if line == 1 {
			if s.Text() != header {
				return fmt.Errorf("%s: invalid header", kind)
			}
			continue
		}
		if line > maxRows+1 || len(s.Bytes()) > maxLine || bytes.Count(s.Bytes(), []byte{'\t'}) != width-1 {
			return fmt.Errorf("%s line %d: invalid row or limit exceeded", kind, line)
		}
		if err := visit(strings.Split(s.Text(), "\t")); err != nil {
			return fmt.Errorf("%s line %d: %w", kind, line, err)
		}
	}
	if s.Err() != nil || maxBytes+1-input.N != before.Size() || !same(f.Stat()) || !same(os.Lstat(path)) {
		return failed
	}
	if line < 2 {
		return fmt.Errorf("%s: no data rows", kind)
	}
	return nil
}

// Publish a complete file in a trusted private directory without replacing a
// previous batch. The temporary name and destination share one filesystem.
func publish(path string, data []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".ip-atlas-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Link(f.Name(), path)
}
