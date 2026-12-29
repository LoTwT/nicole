package app

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"testing"
)

func TestListDirectoryShowsFilesFoldersAndHiddenEntries(t *testing.T) {
	root := t.TempDir()
	for _, name := range []string{
		"README.md",
		"book.MD",
		"image.png",
		".draft.md",
		".nicole/state.json",
		"notes/daily.md",
		"node_modules/pkg/index.js",
		".git/config",
		".DS_Store",
		"Thumbs.db",
		"desktop.ini",
		".nicole-0123456789abcdef.tmp",
		".nicole-reference-backup-0123456789abcdef/0.before",
		".nicole-reference-backup-0123456789abcdef/ghost.md",
	} {
		mustWriteFile(t, filepath.Join(root, filepath.FromSlash(name)), []byte("x"))
	}
	if err := os.MkdirAll(filepath.Join(root, "empty"), 0o755); err != nil {
		t.Fatal(err)
	}

	workspace := openTestWorkspace(t, root)
	listing, err := workspace.ListDirectory(".")
	if err != nil {
		t.Fatal(err)
	}
	if listing.Path != "." {
		t.Errorf("Path = %q, want %q", listing.Path, ".")
	}
	names := make([]string, 0, len(listing.Entries))
	for _, entry := range listing.Entries {
		names = append(names, entry.Name)
	}
	expected := []string{
		".draft.md",
		".nicole",
		"README.md",
		"book.MD",
		"empty",
		"image.png",
		"node_modules",
		"notes",
	}
	if !reflect.DeepEqual(names, expected) {
		t.Errorf("entries = %q, want %q", names, expected)
	}

	byName := map[string]FileEntry{}
	for _, entry := range listing.Entries {
		byName[entry.Name] = entry
	}
	if !byName["README.md"].IsMarkdown || byName["README.md"].IsDir {
		t.Errorf("README.md = %+v, want a Markdown file", byName["README.md"])
	}
	if !byName["book.MD"].IsMarkdown {
		t.Errorf("book.MD = %+v, want Markdown", byName["book.MD"])
	}
	if byName["image.png"].IsMarkdown || byName["image.png"].Size != 1 {
		t.Errorf("image.png = %+v, want a non-Markdown file of size 1", byName["image.png"])
	}
	if !byName["empty"].IsDir || byName["empty"].IsMarkdown {
		t.Errorf("empty = %+v, want an empty folder", byName["empty"])
	}
	if !byName[".nicole"].IsDir {
		t.Errorf(".nicole = %+v, want a folder", byName[".nicole"])
	}
	if !byName["node_modules"].IsDir {
		t.Errorf("node_modules = %+v, want a folder", byName["node_modules"])
	}

	empty, err := workspace.ListDirectory("empty")
	if err != nil {
		t.Fatal(err)
	}
	if empty.Entries == nil || len(empty.Entries) != 0 {
		t.Errorf("empty folder entries = %#v, want an empty slice", empty.Entries)
	}
	nested, err := workspace.ListDirectory("node_modules")
	if err != nil {
		t.Fatal(err)
	}
	if len(nested.Entries) != 1 || nested.Entries[0].Path != "node_modules/pkg" {
		t.Errorf("node_modules entries = %+v", nested.Entries)
	}
	markdownFiles, err := workspace.ListFiles()
	if err != nil {
		t.Fatal(err)
	}
	expectedMarkdown := []string{".draft.md", "README.md", "book.MD", "notes/daily.md"}
	if !reflect.DeepEqual(markdownFiles, expectedMarkdown) {
		t.Errorf("ListFiles() = %q, want %q", markdownFiles, expectedMarkdown)
	}
}

func TestReferenceBackupDirectoryExcludedFromTreeFilesAndWatch(t *testing.T) {
	root := t.TempDir()
	backupDir := ".nicole-reference-backup-fedcba9876543210"
	upperBackupDir := ".NICOLE-REFERENCE-BACKUP-0011223344556677"
	mustWriteFile(t, filepath.Join(root, "visible.md"), []byte("# Visible\n"))
	mustWriteFile(t, filepath.Join(root, backupDir, "manifest.json"), []byte("{}"))
	mustWriteFile(t, filepath.Join(root, backupDir, "leaked.md"), []byte("# Leaked\n"))
	mustWriteFile(t, filepath.Join(root, upperBackupDir, "leaked.md"), []byte("# Leaked\n"))

	workspace := openTestWorkspace(t, root)
	generation := workspace.openGeneration()

	listing, err := workspace.ListDirectory(".")
	if err != nil {
		t.Fatal(err)
	}
	if len(listing.Entries) != 1 || listing.Entries[0].Name != "visible.md" {
		t.Fatalf("ListDirectory(.) = %+v, want only visible.md", listing.Entries)
	}
	for _, excluded := range []string{backupDir, backupDir + "/leaked.md", upperBackupDir} {
		if _, err := workspace.ListDirectory(excluded); !errors.Is(err, errExcluded) {
			t.Errorf("ListDirectory(%q) = %v, want %v", excluded, err, errExcluded)
		}
		if err := validateTreePath(excluded); !errors.Is(err, errExcluded) {
			t.Errorf("validateTreePath(%q) = %v, want %v", excluded, err, errExcluded)
		}
	}
	if _, err := workspace.CreateFolder(".", backupDir, generation); !errors.Is(err, errExcluded) {
		t.Errorf("CreateFolder(%q) = %v, want %v", backupDir, err, errExcluded)
	}
	files, err := workspace.ListFiles()
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(files, []string{"visible.md"}) {
		t.Fatalf("ListFiles() = %q, want [visible.md]", files)
	}
	snapshot, err := workspace.ReadReferenceSnapshot(generation)
	if err != nil {
		t.Fatal(err)
	}
	if len(snapshot.Files) != 1 || snapshot.Files[0].Path != "visible.md" {
		t.Fatalf("ReadReferenceSnapshot() = %+v, want only visible.md", snapshot.Files)
	}
	if !ignoreWatchEntry(backupDir, true) || !ignoreWatchEntry(backupDir, false) || !ignoreWatchEntry(upperBackupDir, false) {
		t.Fatalf("ignoreWatchEntry failed to filter reference backup entry")
	}
}

func TestListDirectoryRejectsEscapes(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, ".git"), 0o755); err != nil {
		t.Fatal(err)
	}
	workspace := openTestWorkspace(t, root)
	for _, rel := range []string{"..", "../outside", "/absolute", "C:/absolute", `..\outside`, ".git", ".git/config"} {
		if _, err := workspace.ListDirectory(rel); err == nil {
			t.Errorf("ListDirectory(%q) succeeded, want an error", rel)
		}
	}
	if _, err := workspace.ListDirectory("missing"); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("ListDirectory(missing) = %v, want a not-exist error", err)
	}
}

func TestResolveTreeEntryRejectsResolvedPathOutsideRoot(t *testing.T) {
	root := t.TempDir()
	outside := t.TempDir()
	mustWriteFile(t, filepath.Join(root, "note.txt"), []byte("note"))
	mustWriteFile(t, filepath.Join(outside, "secret.txt"), []byte("secret"))
	workspace := openTestWorkspace(t, root)
	resolvedRoot, _ := workspace.state.snapshot()

	original := evalTreeSymlinks
	evalTreeSymlinks = func(string) (string, error) {
		return filepath.Join(outside, "secret.txt"), nil
	}
	t.Cleanup(func() { evalTreeSymlinks = original })

	if _, _, err := resolveTreeEntry(resolvedRoot, "note.txt"); !errors.Is(err, errPathOutside) {
		t.Errorf("resolveTreeEntry() = %v, want %v", err, errPathOutside)
	}
}

func TestListDirectorySkipsSymlinks(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("creating symlinks needs a developer mode or administrator rights")
	}
	root := t.TempDir()
	outside := t.TempDir()
	mustWriteFile(t, filepath.Join(outside, "secret.md"), []byte("secret"))
	if err := os.Symlink(outside, filepath.Join(root, "link")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(outside, "secret.md"), filepath.Join(root, "secret.md")); err != nil {
		t.Fatal(err)
	}
	workspace := openTestWorkspace(t, root)
	listing, err := workspace.ListDirectory(".")
	if err != nil {
		t.Fatal(err)
	}
	if len(listing.Entries) != 0 {
		t.Errorf("listing includes symlinks: %+v", listing.Entries)
	}
	if _, err := workspace.ListDirectory("link"); !errors.Is(err, errSymlinkEntry) {
		t.Errorf("ListDirectory(link) = %v, want %v", err, errSymlinkEntry)
	}
}

func TestTreeRejectsIntermediateDirectorySymlinks(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("creating symlinks needs a developer mode or administrator rights")
	}
	log := stubSystemActions(t)
	root := resolveTestPath(t, t.TempDir())
	mustWriteFile(t, filepath.Join(root, "real", "child", "note.md"), []byte("# Note\n"))
	if err := os.Symlink("real", filepath.Join(root, "rel-sub")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(root, "real"), filepath.Join(root, "abs-sub")); err != nil {
		t.Fatal(err)
	}

	workspace := openTestWorkspace(t, root)
	generation := workspace.openGeneration()

	for _, prefix := range []string{"rel-sub", "abs-sub"} {
		childDir := prefix + "/child"
		childFile := childDir + "/note.md"
		if _, err := workspace.ListDirectory(childDir); !errors.Is(err, errSymlinkEntry) {
			t.Errorf("ListDirectory(%q) = %v, want %v", childDir, err, errSymlinkEntry)
		}
		if _, _, err := resolveTreeEntry(root, childDir); !errors.Is(err, errSymlinkEntry) {
			t.Errorf("resolveTreeEntry(%q) = %v, want %v", childDir, err, errSymlinkEntry)
		}
		if _, _, err := resolveTreeEntry(root, childFile); !errors.Is(err, errSymlinkEntry) {
			t.Errorf("resolveTreeEntry(%q) = %v, want %v", childFile, err, errSymlinkEntry)
		}
		if _, err := workspace.CreateFile(childDir, "created", generation); !errors.Is(err, errSymlinkEntry) {
			t.Errorf("CreateFile(%q) = %v, want %v", childDir, err, errSymlinkEntry)
		}
		if _, err := workspace.RenameEntry(childFile, "renamed.md", generation); !errors.Is(err, errSymlinkEntry) {
			t.Errorf("RenameEntry(%q) = %v, want %v", childFile, err, errSymlinkEntry)
		}
		if err := workspace.TrashEntry(childFile, generation); !errors.Is(err, errSymlinkEntry) {
			t.Errorf("TrashEntry(%q) = %v, want %v", childFile, err, errSymlinkEntry)
		}
		if err := workspace.OpenWithDefaultApp(context.Background(), childFile, generation); !errors.Is(err, errSymlinkEntry) {
			t.Errorf("OpenWithDefaultApp(%q) = %v, want %v", childFile, err, errSymlinkEntry)
		}
		if err := workspace.RevealEntry(childFile, generation); !errors.Is(err, errSymlinkEntry) {
			t.Errorf("RevealEntry(%q) = %v, want %v", childFile, err, errSymlinkEntry)
		}
	}
	if len(log.trashed) != 0 || len(log.opened) != 0 || len(log.revealed) != 0 {
		t.Errorf("unexpected system actions through directory symlink: %+v", log)
	}
}

func TestOpenWithDefaultAppReverifiesRootAndSameFileAfterConfirm(t *testing.T) {
	t.Run("atomic replacement with another regular file", func(t *testing.T) {
		log := stubSystemActions(t)
		root := t.TempDir()
		target := filepath.Join(root, "archive.xyz")
		replacement := filepath.Join(root, "replacement.xyz")
		mustWriteFile(t, target, []byte("safe"))
		mustWriteFile(t, replacement, []byte("swapped"))
		workspace := openTestWorkspace(t, root)

		confirmation := &openConfirmationLog{
			allow: true,
			during: func() {
				if err := os.Rename(replacement, target); err != nil {
					t.Fatal(err)
				}
			},
		}
		stubOpenConfirmation(t, confirmation)

		err := workspace.OpenWithDefaultApp(context.Background(), "archive.xyz", workspace.openGeneration())
		if !errors.Is(err, errOpenChanged) {
			t.Fatalf("OpenWithDefaultApp(swapped regular file) = %v, want %v", err, errOpenChanged)
		}
		if len(log.opened) != 0 {
			t.Errorf("swapped file was opened: %q", log.opened)
		}
	})

	t.Run("workspace switch during confirmation", func(t *testing.T) {
		log := stubSystemActions(t)
		first := t.TempDir()
		second := t.TempDir()
		mustWriteFile(t, filepath.Join(first, "archive.xyz"), []byte("first"))
		mustWriteFile(t, filepath.Join(second, "archive.xyz"), []byte("second"))
		workspace := openTestWorkspace(t, first)
		generation := workspace.openGeneration()

		confirmation := &openConfirmationLog{
			allow: true,
			during: func() {
				if _, err := workspace.open(second); err != nil {
					t.Fatal(err)
				}
			},
		}
		stubOpenConfirmation(t, confirmation)

		err := workspace.OpenWithDefaultApp(context.Background(), "archive.xyz", generation)
		if !errors.Is(err, errWorkspaceChange) {
			t.Fatalf("OpenWithDefaultApp(after workspace switch) = %v, want %v", err, errWorkspaceChange)
		}
		if len(log.opened) != 0 {
			t.Errorf("stale workspace file was opened: %q", log.opened)
		}
	})
}
