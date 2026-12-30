package app

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestListDirectoryAndReferenceBackupExclusion(t *testing.T) {
	ws, _, _ := newTestWorkspace(t, map[string]string{
		"README.md":                    "x",
		"book.MD":                      "x",
		"image.png":                    "x",
		".draft.md":                    "x",
		".nicole/state.json":           "x",
		"notes/daily.md":               "x",
		"node_modules/pkg/index.js":    "x",
		".git/config":                  "x",
		".DS_Store":                    "x",
		"Thumbs.db":                    "x",
		"desktop.ini":                  "x",
		".nicole-0123456789abcdef.tmp": "x",
		".nicole-reference-backup-0123456789abcdef/0.before": "x",
		".nicole-reference-backup-0123456789abcdef/ghost.md": "x",
		"empty/": "",
	})

	listing := must2(ws.ListDirectory("."))(t)
	requireEqual(t, listing.Path, ".")
	names := make([]string, 0, len(listing.Entries))
	byName := map[string]FileEntry{}
	for _, entry := range listing.Entries {
		names = append(names, entry.Name)
		byName[entry.Name] = entry
	}
	requireDeepEqual(t, names, []string{".draft.md", ".nicole", "README.md", "book.MD", "empty", "image.png", "node_modules", "notes"})
	requireTrue(t, byName["README.md"].IsMarkdown && !byName["README.md"].IsDir && byName["book.MD"].IsMarkdown, "md entries = %+v", byName)
	requireTrue(t, !byName["image.png"].IsMarkdown && byName["image.png"].Size == 1, "image = %+v", byName["image.png"])
	requireTrue(t, byName["empty"].IsDir && !byName["empty"].IsMarkdown && byName[".nicole"].IsDir && byName["node_modules"].IsDir, "dirs = %+v", byName)

	empty := must2(ws.ListDirectory("empty"))(t)
	requireTrue(t, empty.Entries != nil && len(empty.Entries) == 0, "empty = %#v", empty.Entries)
	nested := must2(ws.ListDirectory("node_modules"))(t)
	requireTrue(t, len(nested.Entries) == 1 && nested.Entries[0].Path == "node_modules/pkg", "nested = %+v", nested.Entries)
	requireDeepEqual(t, must2(ws.ListFiles())(t), []string{".draft.md", "README.md", "book.MD", "notes/daily.md"})

	t.Run("referenceBackupExcludedEverywhere", func(t *testing.T) {
		backupDir := ".nicole-reference-backup-fedcba9876543210"
		upperBackupDir := ".NICOLE-REFERENCE-BACKUP-0011223344556677"
		bWS, _, gen := newTestWorkspace(t, map[string]string{
			"visible.md":                  "# Visible\n",
			backupDir + "/manifest.json":  "{}",
			backupDir + "/leaked.md":      "# Leaked\n",
			upperBackupDir + "/leaked.md": "# Leaked\n",
		})
		entries := must2(bWS.ListDirectory("."))(t).Entries
		requireTrue(t, len(entries) == 1 && entries[0].Name == "visible.md", "entries = %+v", entries)
		for _, excluded := range []string{backupDir, backupDir + "/leaked.md", upperBackupDir} {
			_, err := bWS.ListDirectory(excluded)
			requireErrIs(t, err, errExcluded)
			requireErrIs(t, validateTreePath(excluded), errExcluded)
		}
		_, err := bWS.CreateFolder(".", backupDir, gen)
		requireErrIs(t, err, errExcluded)
		requireDeepEqual(t, must2(bWS.ListFiles())(t), []string{"visible.md"})
		snap := must2(bWS.ReadReferenceSnapshot(gen))(t)
		requireTrue(t, len(snap.Files) == 1 && snap.Files[0].Path == "visible.md", "snap = %+v", snap.Files)
		requireTrue(t, ignoreWatchEntry(backupDir, true) && ignoreWatchEntry(backupDir, false) && ignoreWatchEntry(upperBackupDir, false), "watch filter missed backup")
	})
}

func TestTreeEscapesSymlinksAndConfirmReverification(t *testing.T) {
	t.Run("rejectsEscapesAndOutsideEval", func(t *testing.T) {
		ws, root, _ := newTestWorkspace(t, map[string]string{".git/": "", "note.txt": "note"})
		for _, rel := range []string{"..", "../outside", "/absolute", "C:/absolute", `..\outside`, ".git", ".git/config"} {
			_, err := ws.ListDirectory(rel)
			requireErr(t, err)
		}
		_, err := ws.ListDirectory("missing")
		requireErrIs(t, err, os.ErrNotExist)

		outside := filepath.Join(t.TempDir(), "secret.txt")
		mustWriteText(t, outside, "secret")
		original := evalTreeSymlinks
		evalTreeSymlinks = func(string) (string, error) { return outside, nil }
		t.Cleanup(func() { evalTreeSymlinks = original })
		_, _, err = resolveTreeEntry(root, "note.txt")
		requireErrIs(t, err, errPathOutside)
	})

	t.Run("skipsSymlinksAndRejectsIntermediateDirSymlinks", func(t *testing.T) {
		skipOnWindows(t)
		ws, root, _ := newTestWorkspace(t, nil)
		outside := realTempDir(t)
		mustWriteText(t, filepath.Join(outside, "secret.md"), "secret")
		mustSymlink(t, outside, filepath.Join(root, "link"))
		mustSymlink(t, filepath.Join(outside, "secret.md"), filepath.Join(root, "secret.md"))
		requireEqual(t, len(must2(ws.ListDirectory("."))(t).Entries), 0)
		_, err := ws.ListDirectory("link")
		requireErrIs(t, err, errSymlinkEntry)

		log := stubSystemActions(t)
		subWS, subRoot, gen := newTestWorkspace(t, map[string]string{"real/child/note.md": "# Note\n"})
		mustSymlink(t, "real", filepath.Join(subRoot, "rel-sub"))
		mustSymlink(t, filepath.Join(subRoot, "real"), filepath.Join(subRoot, "abs-sub"))
		for _, prefix := range []string{"rel-sub", "abs-sub"} {
			childDir, childFile := prefix+"/child", prefix+"/child/note.md"
			_, err := subWS.ListDirectory(childDir)
			requireErrIs(t, err, errSymlinkEntry)
			_, _, err = resolveTreeEntry(subRoot, childDir)
			requireErrIs(t, err, errSymlinkEntry)
			_, _, err = resolveTreeEntry(subRoot, childFile)
			requireErrIs(t, err, errSymlinkEntry)
			_, err = subWS.CreateFile(childDir, "created", gen)
			requireErrIs(t, err, errSymlinkEntry)
			_, err = subWS.RenameEntry(childFile, "renamed.md", gen)
			requireErrIs(t, err, errSymlinkEntry)
			requireErrIs(t, subWS.TrashEntry(childFile, gen), errSymlinkEntry)
			requireErrIs(t, subWS.OpenWithDefaultApp(context.Background(), childFile, gen), errSymlinkEntry)
			requireErrIs(t, subWS.RevealEntry(childFile, gen), errSymlinkEntry)
		}
		requireTrue(t, len(log.trashed) == 0 && len(log.opened) == 0 && len(log.revealed) == 0, "log = %+v", log)
	})

	t.Run("reverifiesRootAndSameFileAfterConfirm", func(t *testing.T) {
		log := stubSystemActions(t)
		ws, root, gen := newTestWorkspace(t, map[string]string{"archive.xyz": "safe", "replacement.xyz": "swapped"})
		stubOpenConfirmation(t, &openConfirmationLog{
			allow: true,
			during: func() {
				requireNoErr(t, os.Rename(filepath.Join(root, "replacement.xyz"), filepath.Join(root, "archive.xyz")))
			},
		})
		requireErrIs(t, ws.OpenWithDefaultApp(context.Background(), "archive.xyz", gen), errOpenChanged)
		requireEqual(t, len(log.opened), 0)

		ws2, _, gen2 := newTestWorkspace(t, map[string]string{"archive.xyz": "first"})
		second := realTempDir(t)
		mustWriteText(t, filepath.Join(second, "archive.xyz"), "second")
		stubOpenConfirmation(t, &openConfirmationLog{
			allow:  true,
			during: func() { must2(ws2.open(second))(t) },
		})
		requireErrIs(t, ws2.OpenWithDefaultApp(context.Background(), "archive.xyz", gen2), errWorkspaceChange)
		requireEqual(t, len(log.opened), 0)
	})
}
