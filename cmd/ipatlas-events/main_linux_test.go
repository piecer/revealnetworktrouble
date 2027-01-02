package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

const (
	columns = "scope_id\tvrf\tsource\tevidence_type\tip"
	assets  = columns + "\nbranch-1\tblue\tswitch-1\tARP\t10.4.0.8\nbranch-1\tblue\tswitch-1\tARP\t10.4.0.9\n"
	fields  = columns + "\tobserved_at\trecord_id\n"
	seen    = "branch-1\tblue\tswitch-1\tARP\t10.4.0.8\t2026-05-17T10:30:00.123456+09:00\tentry-1\n"
)

var reference = time.Date(2026, 5, 18, 0, 0, 0, 0, time.UTC)

func inputs(t *testing.T, addresses, rows string) []string {
	t.Helper()
	dir := t.TempDir()
	args := []string{"export", filepath.Join(dir, "approved.tsv"), filepath.Join(dir, "observations.tsv"), filepath.Join(dir, "events.jsonl")}
	for i, body := range []string{addresses, rows} {
		if err := os.WriteFile(args[i+1], []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	return args
}

func TestIPAtlasEvents(t *testing.T) {
	args := inputs(t, assets, fields+seen)
	var summary, diag bytes.Buffer
	if code := run(args, reference, &summary, &diag); code != 0 {
		t.Fatalf("exit %d: %s", code, &diag)
	}
	body, err := os.ReadFile(args[3])
	if err != nil {
		t.Fatal(err)
	}
	var row map[string]any
	if json.Unmarshal(body, &row) != nil || len(row) != 8 || row["vrf"] != "blue" || row["scope_id"] != "branch-1" ||
		row["evidence_type"] != "ARP" || row["source"] != "switch-1" || row["ip"] != "10.4.0.8" ||
		row["schema_version"] != float64(1) || row["observed_at"] != "2026-05-17T01:30:00.123456Z" ||
		row["event_id"] != fmt.Sprintf("cn1:%x", sha256.Sum256([]byte("switch-1\x00entry-1"))) {
		t.Fatalf("unexpected event %q", body)
	}
	if bytes.Count(body, []byte{'\n'}) != 1 || !bytes.HasSuffix(body, []byte{'\n'}) || bytes.Contains(body, []byte("entry-1")) {
		t.Fatal("expected one complete line without raw source record id")
	}
	want := fmt.Sprintf(`{"approved":2,"observed":1,"unknown":1,"records":1,"events":1,"duplicates":0,"sha256":"%x"}`, sha256.Sum256(body))
	if strings.TrimSpace(summary.String()) != want || diag.Len() != 0 {
		t.Fatalf("unexpected summary or error: %s %s", &summary, &diag)
	}
}

func TestPreviewLeaseReplaysAndRetainsHistory(t *testing.T) {
	lease := func(s string) string { return strings.ReplaceAll(s, "ARP", "LEASE") }
	same := strings.Replace(seen, "10:30:00.123456+09:00", "01:30:00.123456Z", 1)
	older := strings.NewReplacer("entry-1", "entry-2", "2026-05", "2026-01").Replace(seen)
	args := inputs(t, lease(assets), lease(fields+seen+same+older))
	var preview, exported, diag bytes.Buffer
	if run([]string{"check", args[1], args[2]}, reference, &preview, &diag) != 0 {
		t.Fatalf("preview: %s", &diag)
	}
	if _, err := os.Lstat(args[3]); !os.IsNotExist(err) {
		t.Fatal("preview must not publish")
	}
	if run(args, reference, &exported, &diag) != 0 || !bytes.Equal(preview.Bytes(), exported.Bytes()) {
		t.Fatalf("preview and export differ: %s %s %s", &preview, &exported, &diag)
	}
	body, err := os.ReadFile(args[3])
	if err != nil {
		t.Fatal(err)
	}
	want := fmt.Sprintf(`{"approved":2,"observed":1,"unknown":1,"records":3,"events":2,"duplicates":1,"sha256":"%x"}`, sha256.Sum256(body))
	if strings.TrimSpace(exported.String()) != want || bytes.Count(body, []byte(`"evidence_type":"LEASE"`)) != 2 ||
		!bytes.Contains(body, []byte("2026-01-17T01:30:00.123456Z")) || bytes.Count(body, []byte{'\n'}) != 2 {
		t.Fatalf("unexpected summary or normalized rows: %s %s", &exported, body)
	}
}

func TestRejectWholeBatch(t *testing.T) {
	for _, test := range []struct{ name, approved, records string }{
		{"scope", assets, fields + seen + strings.Replace(seen, "branch-1", "branch-2", 1)},
		{"other VRF", assets, fields + seen + strings.Replace(seen, "blue", "red", 1)},
		{"other source", assets, fields + seen + strings.Replace(seen, "switch-1", "switch-2", 1)},
		{"other evidence", assets, fields + seen + strings.Replace(seen, "ARP", "LEASE", 1)},
		{"unapproved", assets, fields + seen + strings.Replace(seen, "10.4.0.8", "10.4.0.7", 1)},
		{"conflicting address", assets, fields + seen + strings.Replace(seen, "10.4.0.8", "10.4.0.9", 1)},
		{"conflicting time", assets, fields + seen + strings.Replace(seen, "10:30", "10:31", 1)},
		{"missing address", columns + "\n", fields + seen},
		{"duplicate approval", strings.Replace(assets, "10.4.0.9", "10.4.0.8", 1), fields + seen},
		{"mixed approval", strings.Replace(assets, "blue", "red", 1), fields + seen},
		{"prefix", strings.Replace(assets, "10.4.0.9", "10.4.0.0/24", 1), fields + seen},
		{"public address", strings.Replace(assets, "10.4.0.9", "192.0.2.1", 1), fields + seen},
		{"ipv6", strings.Replace(assets, "10.4.0.9", "fd00::1", 1), fields + seen},
		{"date zero", assets, fields + strings.Replace(seen, "2026-05-17T10:30:00.123456+09:00", "0000-12-31T23:30:00-08:00", 1)},
		{"extra precision", assets, fields + strings.Replace(seen, "123456", "1234567", 1)},
		{"future", assets, fields + strings.Replace(seen, "2026", "2027", 1)},
		{"bad zone", assets, fields + strings.Replace(seen, "+09:00", "+24:00", 1)},
		{"unknown record", assets, fields + strings.Replace(seen, "entry-1", "", 1)},
		{"unapproved field", assets, fields + seen + strings.Replace(seen, "entry-1", "entry-2	private-extra", 1)},
		{"empty", assets, fields},
		{"empty line", assets, fields + seen + "\n"},
		{"oversized row", assets, fields + seen + strings.Repeat("A", 4097)},
		{"row limit", assets, fields + strings.Repeat(seen, 10001)},
	} {
		t.Run(test.name, func(t *testing.T) {
			args := inputs(t, test.approved, test.records)
			var summary, diag bytes.Buffer
			if code := run(args, reference, &summary, &diag); code != 1 || diag.Len() == 0 || summary.Len() != 0 {
				t.Fatalf("expected rejection without summary; exit=%d", code)
			}
			if _, err := os.Lstat(args[3]); !os.IsNotExist(err) {
				t.Fatal("published a partial batch")
			}
			for _, value := range []string{"blue", "10.4.", "switch-1", "entry-1", "private-extra", args[2]} {
				if strings.Contains(diag.String(), value) {
					t.Fatal("diagnostic echoed input")
				}
			}
		})
	}
}

func TestOwnedFiles(t *testing.T) {
	args := inputs(t, assets, fields+seen)
	var out, diag bytes.Buffer
	if run(args, reference, &out, &diag) != 0 {
		t.Fatal(&diag)
	}
	info, err := os.Stat(args[3])
	if err != nil || info.Mode().Perm()&0077 != 0 {
		t.Fatal("output is not private")
	}
	for _, path := range args[1:] {
		previous, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if run([]string{"export", args[1], args[2], path}, reference, &out, &diag) != 1 {
			t.Fatal("accepted an existing destination")
		}
		if current, err := os.ReadFile(path); err != nil || !bytes.Equal(previous, current) {
			t.Fatal("replaced an existing file")
		}
	}
	dir := filepath.Dir(args[1])
	if names, err := os.ReadDir(dir); err != nil || len(names) != 3 {
		t.Fatal("temporary file left behind")
	}
	link, pipe := filepath.Join(dir, "link"), filepath.Join(dir, "pipe")
	if err := os.Symlink(args[2], link); err != nil {
		t.Fatal(err)
	}
	if err := syscall.Mkfifo(pipe, 0600); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{link, pipe, dir} {
		if run([]string{"check", args[1], path}, reference, &out, &diag) != 1 {
			t.Fatal("accepted a non-regular input")
		}
	}
}

func TestMaximumBatch(t *testing.T) {
	var a, r strings.Builder
	a.WriteString(columns + "\r\n")
	r.WriteString(fields)
	for i := 0; i < 10000; i++ {
		row := fmt.Sprintf("branch-1	blue	switch-1	ARP	10.4.%d.%d", i/250, i%250+1)
		a.WriteString(row + "\r\n")
		fmt.Fprintf(&r, "%s	2026-05-18T00:00:00Z	entry-%d\n", row, i)
	}
	args := inputs(t, a.String(), r.String())
	data, stats, err := convert(args[1], args[2], reference)
	if err != nil || stats.Approved != 10000 || stats.Observed != 10000 || stats.Unknown != 0 ||
		stats.Events != 10000 || bytes.Count(data, []byte{'\n'}) != 10000 || len(data) > 8<<20 {
		t.Fatalf("maximum batch: %+v %v", stats, err)
	}
	if err := os.Truncate(args[2], (8<<20)+1); err != nil {
		t.Fatal(err)
	}
	if run(args, reference, io.Discard, io.Discard) != 1 {
		t.Fatal("accepted oversized file")
	}
}

func TestRejectChangedInput(t *testing.T) {
	args := inputs(t, assets, fields+seen)
	visited := false
	err := readRows(args[2], "observations", fields[:len(fields)-1], func(row []string) error {
		visited = true
		if err := os.Rename(args[1], args[2]); err != nil {
			t.Fatal(err)
		}
		return nil
	})
	if !visited || err == nil {
		t.Fatal("did not detect input replacement during validation")
	}
}

func TestExampleAndUsage(t *testing.T) {
	var out, diag bytes.Buffer
	args := []string{"check", "testdata/approved.tsv", "testdata/observations.tsv"}
	if run(args, reference, &out, &diag) != 0 || !strings.Contains(out.String(), `"events":1,"duplicates":1`) {
		t.Fatalf("example: %s %s", &out, &diag)
	}
	for _, bad := range [][]string{nil, {"export"}, append(args, "extra"), {"other", args[1], args[2]}} {
		if run(bad, reference, io.Discard, io.Discard) != 2 {
			t.Fatal("expected usage error")
		}
	}
}
