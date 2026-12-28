package main

import (
	"os/exec"
	"path/filepath"
	"testing"
)

func TestVerifyReleaseRealGateFakeSuite(t *testing.T) {
	cmd := exec.Command("python3", filepath.Join("scripts", "verify_release_real_test_test.py"))
	cmd.Dir = filepath.Join("..", "..")
	output, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("real release gate fake suite failed: %v\n%s", err, output)
	}
}
