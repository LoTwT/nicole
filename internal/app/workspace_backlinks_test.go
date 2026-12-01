package app

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
)

func TestBacklinkCandidatesRequireWorkspaceAndMatchingGeneration(t *testing.T) {
	workspace := NewWorkspace()
	if _, err := workspace.ReadBacklinkCandidates(1); !errors.Is(err, errNoWorkspace) {
		t.Fatalf("without workspace: err = %v, want %v", err, errNoWorkspace)
	}

	root := t.TempDir()
	mustWriteFile(t, filepath.Join(root, "a.md"), []byte("[b](b.md)"))
	workspace = openTestWorkspace(t, root)
	generation := workspace.openGeneration()

	if _, err := workspace.ReadBacklinkCandidates(generation - 1); !errors.Is(err, errWorkspaceChange) {
		t.Fatalf("stale generation: err = %v, want %v", err, errWorkspaceChange)
	}
}

func TestBacklinkCandidatesRespectWorkspaceSecurityBoundaries(t *testing.T) {
	root := t.TempDir()
	outside := t.TempDir()
	mustWriteFile(t, filepath.Join(outside, "secret.md"), []byte("[a](a.md)"))
	mustWriteFile(t, filepath.Join(root, "visible.md"), []byte("See [target](target.md)."))
	mustWriteFile(t, filepath.Join(root, "target.md"), []byte("# Target"))
	mustWriteFile(t, filepath.Join(root, "notes.txt"), []byte("[target](target.md)"))
	if err := os.MkdirAll(filepath.Join(root, ".hidden"), 0o755); err != nil {
		t.Fatal(err)
	}
	mustWriteFile(t, filepath.Join(root, ".hidden", "h.md"), []byte("[target](target.md)"))
	if err := os.MkdirAll(filepath.Join(root, "node_modules", "pkg"), 0o755); err != nil {
		t.Fatal(err)
	}
	mustWriteFile(t, filepath.Join(root, "node_modules", "pkg", "readme.md"), []byte("[target](target.md)"))
	if err := os.Symlink(filepath.Join(outside, "secret.md"), filepath.Join(root, "link-file.md")); err != nil && runtime.GOOS != "windows" {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(root, "link-dir")); err != nil && runtime.GOOS != "windows" {
		t.Fatal(err)
	}

	workspace := openTestWorkspace(t, root)
	snapshot, err := workspace.ReadBacklinkCandidates(workspace.openGeneration())
	if err != nil {
		t.Fatal(err)
	}
	if snapshot.SkippedCount != 0 || snapshot.Truncated {
		t.Fatalf("unexpected status: skipped=%d truncated=%v", snapshot.SkippedCount, snapshot.Truncated)
	}
	wantAll := []string{"target.md", "visible.md"}
	if !reflect.DeepEqual(snapshot.AllMarkdownPaths, wantAll) {
		t.Fatalf("AllMarkdownPaths = %v, want %v", snapshot.AllMarkdownPaths, wantAll)
	}
	if len(snapshot.Candidates) != 1 || snapshot.Candidates[0].Path != "visible.md" {
		t.Fatalf("Candidates = %#v", snapshot.Candidates)
	}
}

func TestBacklinkCandidatesZeroFalseNegativePreFilter(t *testing.T) {
	root := t.TempDir()
	mustWriteFile(t, filepath.Join(root, "plain.md"), []byte("# Plain note\n\nNo links here, only [brackets] and (parens)."))
	mustWriteFile(t, filepath.Join(root, "inline-encoded.md"), []byte("See [doc](my%20doc.md) and [esc](a\\ b.md) and [ent](a&#46;md)."))
	mustWriteFile(t, filepath.Join(root, "ref.md"), []byte("[guide]: target.md\nUse [guide] here."))
	mustWriteFile(t, filepath.Join(root, "wiki.md"), []byte("Link to [[target|Alias]] in prose."))
	mustWriteFile(t, filepath.Join(root, "target.md"), []byte("# Target"))

	workspace := openTestWorkspace(t, root)
	snapshot, err := workspace.ReadBacklinkCandidates(workspace.openGeneration())
	if err != nil {
		t.Fatal(err)
	}
	if snapshot.SkippedCount != 0 || snapshot.Truncated {
		t.Fatalf("unexpected status: skipped=%d truncated=%v", snapshot.SkippedCount, snapshot.Truncated)
	}
	wantAll := []string{"inline-encoded.md", "plain.md", "ref.md", "target.md", "wiki.md"}
	if !reflect.DeepEqual(snapshot.AllMarkdownPaths, wantAll) {
		t.Fatalf("AllMarkdownPaths = %v, want %v", snapshot.AllMarkdownPaths, wantAll)
	}
	gotPaths := make([]string, len(snapshot.Candidates))
	for i, c := range snapshot.Candidates {
		gotPaths[i] = c.Path
	}
	wantCandidates := []string{"inline-encoded.md", "ref.md", "wiki.md"}
	if !reflect.DeepEqual(gotPaths, wantCandidates) {
		t.Fatalf("candidate paths = %v, want %v", gotPaths, wantCandidates)
	}
}

func TestBacklinkCandidatesTolerantlySkipBadFiles(t *testing.T) {
	root := t.TempDir()
	mustWriteFile(t, filepath.Join(root, "good.md"), []byte("[target](target.md)"))
	mustWriteFile(t, filepath.Join(root, "bad-utf8.md"), []byte{0xff, 0xfe, ']', '('})
	oversized := "[target](target.md)\n" + strings.Repeat("a", maxBacklinkFileBytes)
	mustWriteFile(t, filepath.Join(root, "oversize.md"), []byte(oversized))
	mustWriteFile(t, filepath.Join(root, "target.md"), []byte("# Target"))

	expectedSkipped := 2
	if runtime.GOOS != "windows" && os.Geteuid() != 0 {
		unreadable := filepath.Join(root, "unreadable.md")
		mustWriteFile(t, unreadable, []byte("[target](target.md)"))
		if err := os.Chmod(unreadable, 0o000); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chmod(unreadable, 0o600) })
		expectedSkipped++
	}

	workspace := openTestWorkspace(t, root)
	snapshot, err := workspace.ReadBacklinkCandidates(workspace.openGeneration())
	if err != nil {
		t.Fatalf("tolerant scan should not fail: %v", err)
	}
	if snapshot.SkippedCount != expectedSkipped {
		t.Fatalf("SkippedCount = %d, want %d", snapshot.SkippedCount, expectedSkipped)
	}
	if snapshot.Truncated {
		t.Fatalf("Truncated = true, want false")
	}
	if len(snapshot.Candidates) != 1 || snapshot.Candidates[0].Path != "good.md" {
		t.Fatalf("Candidates = %#v, want only good.md", snapshot.Candidates)
	}
}

func TestBacklinkCandidatesTruncateOnTotalBytesAndFileCount(t *testing.T) {
	rootDir := t.TempDir()
	mustWriteFile(t, filepath.Join(rootDir, "a.md"), []byte("[target](target.md) 1234567890"))
	mustWriteFile(t, filepath.Join(rootDir, "b.md"), []byte("[target](target.md) 1234567890"))
	mustWriteFile(t, filepath.Join(rootDir, "c.md"), []byte("[target](target.md) 1234567890"))

	root, err := os.OpenRoot(rootDir)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()

	// Total bytes cap: fits a.md (30 bytes), stops before b.md.
	byBytes, err := readBacklinkCandidates(root, 100, 1024, 40)
	if err != nil {
		t.Fatal(err)
	}
	if !byBytes.Truncated {
		t.Fatalf("expected Truncated=true on byte limit")
	}
	if len(byBytes.Candidates) != 1 || byBytes.Candidates[0].Path != "a.md" {
		t.Fatalf("byBytes.Candidates = %#v", byBytes.Candidates)
	}
	if len(byBytes.AllMarkdownPaths) != 3 {
		t.Fatalf("byBytes.AllMarkdownPaths = %v", byBytes.AllMarkdownPaths)
	}

	// File count cap: stops after 2 scanned files.
	byCount, err := readBacklinkCandidates(root, 2, 1024, 1024*1024)
	if err != nil {
		t.Fatal(err)
	}
	if !byCount.Truncated {
		t.Fatalf("expected Truncated=true on file count limit")
	}
	if len(byCount.Candidates) != 2 {
		t.Fatalf("byCount.Candidates len = %d, want 2", len(byCount.Candidates))
	}
	if len(byCount.AllMarkdownPaths) != 3 {
		t.Fatalf("byCount.AllMarkdownPaths = %v", byCount.AllMarkdownPaths)
	}
}
