package app

import (
	"path/filepath"
	"strings"
	"testing"
)

func TestOpeningGuardLifecycleValidationAndCorruption(t *testing.T) {
	p := filepath.Join(t.TempDir(), openingGuardFileName)
	guard := newOpeningGuard(p)
	requireTrue(t, must2(guard.TakeInterrupted())(t) == nil, "initial non-nil")

	t1 := must2(guard.Begin("workspace", "/notes", "chapter.md"))(t)
	requireTrue(t, t1 > 0, "t1 = %d", t1)
	requireNoErr(t, guard.Complete(t1))
	requireTrue(t, must2(guard.TakeInterrupted())(t) == nil, "after Complete non-nil")

	t2 := must2(guard.Begin("workspace", "/notes", "first.md"))(t)
	_ = must2(guard.Begin("workspace", "/notes", "huge.md"))(t)
	requireNoErr(t, guard.Complete(t2))
	got := must2(guard.TakeInterrupted())(t)
	requireTrue(t, got != nil && got.Kind == "workspace" && got.Root == "/notes" && got.Path == "huge.md", "got = %+v", got)
	requireTrue(t, must2(guard.TakeInterrupted())(t) == nil, "second TakeInterrupted non-nil")

	must2(guard.Begin("workspace", "/notes", "clean.md"))(t)
	requireNoErr(t, guard.Complete(0))
	requireTrue(t, must2(guard.TakeInterrupted())(t) == nil, "after Complete(0) non-nil")

	for _, tc := range []struct{ kind, path string }{
		{"single", "a.md"},
		{"workspace", "  "},
		{"workspace", strings.Repeat("a", maxOpeningFieldBytes+1)},
	} {
		_, err := guard.Begin(tc.kind, "/notes", tc.path)
		requireErr(t, err)
	}

	mustWriteText(t, p, "{corrupt")
	requireTrue(t, must2(guard.TakeInterrupted())(t) == nil, "corrupt non-nil")
	requireNotExist(t, p)
}
