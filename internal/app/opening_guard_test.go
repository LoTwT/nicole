package app

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestOpeningGuardLifecycleAndTokenOrdering(t *testing.T) {
	dir := t.TempDir()
	guard := newOpeningGuard(filepath.Join(dir, openingGuardFileName))

	// Fresh startup has no interrupted record.
	got, err := guard.TakeInterrupted()
	if err != nil || got != nil {
		t.Fatalf("initial TakeInterrupted() = (%+v, %v), want (nil, nil)", got, err)
	}

	// Recording and completing with matching token leaves no leftover marker.
	t1, err := guard.Begin("workspace", "/notes", "chapter.md")
	if err != nil || t1 <= 0 {
		t.Fatalf("Begin() = (%d, %v)", t1, err)
	}
	if err := guard.Complete(t1); err != nil {
		t.Fatalf("Complete() = %v", err)
	}
	got, err = guard.TakeInterrupted()
	if err != nil || got != nil {
		t.Fatalf("after Complete TakeInterrupted() = (%+v, %v), want (nil, nil)", got, err)
	}

	// Stale token Complete must NOT clear a newer Begin marker.
	t2, err := guard.Begin("workspace", "/notes", "first.md")
	if err != nil {
		t.Fatalf("Begin(first) = %v", err)
	}
	t3, err := guard.Begin("workspace", "/notes", "huge.md")
	if err != nil {
		t.Fatalf("Begin(huge) = %v", err)
	}
	if err := guard.Complete(t2); err != nil {
		t.Fatalf("Complete(stale) = %v", err)
	}
	got, err = guard.TakeInterrupted()
	if err != nil {
		t.Fatalf("TakeInterrupted() = %v", err)
	}
	if got == nil || got.Kind != "workspace" || got.Root != "/notes" || got.Path != "huge.md" {
		t.Fatalf("TakeInterrupted() = %+v, want workspace /notes huge.md", got)
	}
	// Consuming once leaves nothing behind.
	second, err := guard.TakeInterrupted()
	if err != nil || second != nil {
		t.Fatalf("second TakeInterrupted() = (%+v, %v), want (nil, nil)", second, err)
	}
	// Force cleanup (token 0) clears any active marker.
	if _, err := guard.Begin("workspace", "/notes", "clean.md"); err != nil {
		t.Fatal(err)
	}
	if err := guard.Complete(0); err != nil {
		t.Fatal(err)
	}
	if got, err := guard.TakeInterrupted(); err != nil || got != nil {
		t.Fatalf("after Complete(0) TakeInterrupted() = (%+v, %v), want (nil, nil)", got, err)
	}
	_ = t3
}

func TestOpeningGuardRejectsInvalidInputsAndConsumesCorruptFile(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, openingGuardFileName)
	guard := newOpeningGuard(path)

	if _, err := guard.Begin("single", "/notes", "a.md"); err == nil {
		t.Error("Begin accepted non-workspace kind")
	}
	if _, err := guard.Begin("workspace", "/notes", "  "); err == nil {
		t.Error("Begin accepted empty path")
	}
	if _, err := guard.Begin("workspace", "/notes", strings.Repeat("a", maxOpeningFieldBytes+1)); err == nil {
		t.Error("Begin accepted oversized path")
	}

	if err := os.WriteFile(path, []byte("{corrupt"), 0o600); err != nil {
		t.Fatal(err)
	}
	got, err := guard.TakeInterrupted()
	if err != nil || got != nil {
		t.Fatalf("TakeInterrupted(corrupt) = (%+v, %v), want (nil, nil)", got, err)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("corrupt marker was not removed: %v", err)
	}
}
