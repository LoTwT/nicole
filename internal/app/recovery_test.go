package app

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestRecoveryWorkspaceDiskStates(t *testing.T) {
	env := newTestRecoveryEnv(t, true, map[string]string{"notes/a.md": "disk version\n"})
	filePath := filepath.Join(env.root, "notes", "a.md")
	must2(env.ws.ReadFile("notes/a.md"))(t)
	id := env.saveWS("notes/a.md", "disk version\nrestored text\n")

	listing := env.mustList()
	requireEqual(t, len(listing.Items), 1)
	item := listing.Items[0]
	requireTrue(t, item.ID == id && item.Name == "a.md" && item.Path == "notes/a.md", "item = %+v", item)
	requireTrue(t, item.DiskState == recoveryStateSame && item.DiskText == "disk version\n" && item.Restorable, "item = %+v", item)

	mustWriteText(t, filePath, "changed outside\n")
	item = env.mustList().Items[0]
	requireTrue(t, item.DiskState == recoveryStateChanged && item.DiskText == "changed outside\n", "item = %+v", item)

	mustRemove(t, filePath)
	item = env.mustList().Items[0]
	requireTrue(t, item.DiskState == recoveryStateMissing && item.DiskText == "", "item = %+v", item)

	requireNoErr(t, env.rec.Delete(id, env.gen))
	requireEqual(t, len(env.mustList().Items), 0)
}

func TestRecoveryBaselineHashes(t *testing.T) {
	t.Run("missingDiskHashFailsClosed", func(t *testing.T) {
		env := newTestRecoveryEnv(t, true, map[string]string{"new.md": "on disk\n"})
		env.saveWS("new.md", "unsaved\n")
		requireEqual(t, env.mustList().Items[0].DiskState, recoveryStateChanged)
	})

	t.Run("repeatedCopyKeepsDiskHash", func(t *testing.T) {
		env := newTestRecoveryEnv(t, true, map[string]string{"a.md": "disk\n"})
		must2(env.ws.ReadFile("a.md"))(t)
		env.saveWS("a.md", "first edit\n")
		env.rec.hashes = newDiskHashes()
		env.saveWS("a.md", "second edit\n")
		requireEqual(t, env.mustList().Items[0].DiskState, recoveryStateSame)
	})

	t.Run("unconfirmedBaselineDoesNotBecomeSame", func(t *testing.T) {
		env := newTestRecoveryEnv(t, true, map[string]string{"a.md": "disk version\n"})
		must2(env.ws.ReadFile("a.md"))(t)
		env.saveWS("a.md", "confirmed copy\n")
		id := saveTestCopy(t, env.rec, RecoveryCopy{
			Kind: recoveryKindWorkspace, Root: env.root, Path: "a.md",
			LineEnding: "\n", Text: "unconfirmed copy\n", BaselineUnconfirmed: true,
		}, env.gen)
		requireEqual(t, must2(env.rec.store.get(id))(t).DiskHash, "")
		requireEqual(t, env.mustList().Items[0].DiskState, recoveryStateChanged)
	})
}

func TestRecoveryWorkspaceGuards(t *testing.T) {
	env := newTestRecoveryEnv(t, true, nil)
	otherRoot := realTempDir(t)
	base := RecoveryCopy{Kind: recoveryKindWorkspace, Root: env.root, Path: "a.md", LineEnding: "\n", Text: "text"}

	_, err := env.rec.Save(base, env.gen+1)
	requireErrIs(t, err, errRecoveryGeneration)

	for _, bad := range []RecoveryCopy{
		{Kind: recoveryKindWorkspace, Root: otherRoot, Path: "a.md", LineEnding: "\n", Text: "text"},
		{Kind: recoveryKindWorkspace, Root: env.root, Path: "../a.md", LineEnding: "\n", Text: "text"},
		{Kind: recoveryKindWorkspace, Root: env.root, Path: "a.txt", LineEnding: "\n", Text: "text"},
	} {
		_, err := env.rec.Save(bad, env.gen)
		requireErrIs(t, err, errRecoveryNotAllowed)
	}

	id := saveTestCopy(t, env.rec, base, env.gen)
	must2(env.ws.open(otherRoot))(t)
	newGen := env.ws.openGeneration()
	listing := env.mustList()
	requireTrue(t, len(listing.Items) == 0 && listing.OtherFolders == 1, "listing = %+v", listing)
	requireErrIs(t, env.rec.Delete(id, newGen), errRecoveryNotAllowed)
	_, err = env.rec.List(env.gen)
	requireErrIs(t, err, errRecoveryGeneration)
}

func TestRecoveryDiscardOnlyListedCopies(t *testing.T) {
	env := newTestRecoveryEnv(t, true, nil)
	first := env.saveWS("a.md", "a")
	second := env.saveWS("b.md", "b")
	requireNoErr(t, env.rec.Discard([]string{first}, env.gen))
	items := env.mustList().Items
	requireTrue(t, len(items) == 1 && items[0].ID == second, "items = %+v", items)
}

func TestRecoverySingleFileAuthorization(t *testing.T) {
	env := newTestRecoveryEnv(t, false, nil)
	target := filepath.Join(realTempDir(t), "note.md")
	mustWriteText(t, target, "first\n")

	_, err := env.rec.Save(RecoveryCopy{Kind: recoveryKindSingle, Path: target, LineEnding: "\n", Text: "changed\n"}, 0)
	requireErrIs(t, err, errRecoveryNotAllowed)

	file := must2(env.singles.grant(target))(t)
	must2(env.singles.ReadSingleFile(file.Path))(t)
	id := env.saveSingle(file.Path, "changed\n")

	items := env.mustList().Items
	requireEqual(t, len(items), 1)
	requireTrue(t, items[0].Kind == recoveryKindSingle && items[0].Path == file.Path && items[0].DiskState == recoveryStateSame, "item = %+v", items[0])

	env.singles.ReleaseSingleFile(file.Path)
	_, err = env.singles.ReadSingleFile(file.Path)
	requireErr(t, err)

	restored := must2(env.rec.RestoreSingleFile(id))(t)
	requireEqual(t, restored.Path, file.Path)
	must2(env.singles.ReadSingleFile(restored.Path))(t)

	_, err = env.rec.RestoreSingleFile(id)
	requireErrIs(t, err, errRecoveryConsumed)
	_, err = env.rec.RestoreSingleFile("0123456789abcdef")
	requireErrIs(t, err, os.ErrNotExist)
	_, err = env.rec.RestoreSingleFile("../../etc/passwd")
	requireErrIs(t, err, errRecoveryInvalidID)
}

func TestRecoverySingleFileMissingStillAuthorizes(t *testing.T) {
	env := newTestRecoveryEnv(t, false, nil)
	target := filepath.Join(realTempDir(t), "gone.md")
	file := env.grantSingle(target, "text\n")
	id := env.saveSingle(file.Path, "changed\n")
	mustRemove(t, target)

	items := env.mustList().Items
	requireTrue(t, len(items) == 1 && items[0].DiskState == recoveryStateMissing && items[0].Restorable, "items = %+v", items)
	restored := must2(env.rec.RestoreSingleFile(id))(t)
	requireNoErr(t, env.singles.WriteSingleFile(restored.Path, "rewritten\n"))
	requireFileText(t, target, "rewritten\n")
}

func TestRecoverySingleFileUnrestorableStates(t *testing.T) {
	cases := []struct {
		name         string
		rel          string
		checkRestore bool
		mutate       func(t *testing.T, base, target string)
		checkItem    func(t *testing.T, item RecoveryItem)
	}{
		{
			name: "replacedByFolder", rel: "note.md", checkRestore: true,
			mutate: func(t *testing.T, _, target string) {
				mustRemove(t, target)
				mustMkdirAll(t, target)
			},
		},
		{
			name: "replacedBySymlink", rel: "note.md", checkRestore: true,
			mutate: func(t *testing.T, base, target string) {
				other := filepath.Join(base, "other.md")
				mustWriteText(t, other, "other\n")
				mustRemove(t, target)
				mustSymlink(t, other, target)
			},
		},
		{
			name: "missingWithSymlinkedParent", rel: "real/note.md", checkRestore: true,
			mutate: func(t *testing.T, base, target string) {
				mustRemove(t, target)
				mustRemove(t, filepath.Dir(target))
				elsewhere := filepath.Join(base, "elsewhere")
				mustMkdirAll(t, elsewhere)
				mustSymlink(t, elsewhere, filepath.Dir(target))
			},
		},
		{
			name: "danglingParentSymlink", rel: "real/note.md", checkRestore: true,
			mutate: func(t *testing.T, base, target string) {
				skipOnWindows(t)
				mustRemoveAll(t, filepath.Dir(target))
				mustSymlink(t, filepath.Join(base, "nonexistent"), filepath.Dir(target))
			},
		},
		{
			name: "nestedMissingUnderSymlinkedAncestor", rel: "real/nested/note.md", checkRestore: true,
			mutate: func(t *testing.T, base, _ string) {
				skipOnWindows(t)
				realDir := filepath.Join(base, "real")
				elsewhere := filepath.Join(base, "elsewhere")
				mustRemoveAll(t, realDir)
				mustMkdirAll(t, elsewhere)
				mustSymlink(t, elsewhere, realDir)
			},
		},
		{
			name: "unreadableFile", rel: "note.md", checkRestore: false,
			mutate: func(t *testing.T, _, target string) {
				if err := os.Chmod(target, 0); err != nil {
					t.Skipf("cannot remove read permission: %v", err)
				}
				t.Cleanup(func() { _ = os.Chmod(target, 0o644) })
				if _, err := os.ReadFile(target); err == nil {
					t.Skip("permissions are not enforced for this user")
				}
			},
			checkItem: func(t *testing.T, item RecoveryItem) {
				requireTrue(t, item.Reason != "" && item.DiskState == recoveryStateChanged, "item = %+v", item)
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			env := newTestRecoveryEnv(t, false, nil)
			base := realTempDir(t)
			target := filepath.Join(base, filepath.FromSlash(tc.rel))
			file := env.grantSingle(target, "text\n")
			id := env.saveSingle(file.Path, "changed\n")
			tc.mutate(t, base, file.Path)

			items := env.mustList().Items
			requireTrue(t, len(items) == 1 && !items[0].Restorable, "items = %+v", items)
			if tc.checkItem != nil {
				tc.checkItem(t, items[0])
			}
			if tc.checkRestore {
				_, err := env.rec.RestoreSingleFile(id)
				requireErrIs(t, err, errRecoveryUnrestorable)
			}
		})
	}
}

func TestRecoveryCorruptPruneAndQuota(t *testing.T) {
	t.Run("corruptAndNonJSONFilesRenamed", func(t *testing.T) {
		env := newTestRecoveryEnv(t, true, nil)
		id := env.saveWS("a.md", "a")
		mustWriteText(t, filepath.Join(env.rec.store.dir, "broken.json"), "not json")
		mustWriteText(t, filepath.Join(env.rec.store.dir, "notes.txt"), "x")

		items := env.mustList().Items
		requireTrue(t, len(items) == 1 && items[0].ID == id, "items = %+v", items)
		corrupt := 0
		for _, entry := range must2(os.ReadDir(env.rec.store.dir))(t) {
			if strings.Contains(entry.Name(), ".corrupt-") {
				corrupt++
			}
		}
		requireEqual(t, corrupt, 2)
	})

	t.Run("mismatchedFilenameRenamedAsCorrupt", func(t *testing.T) {
		dir := t.TempDir()
		store := newRecoveryStoreIn(dir)
		data := must2(encodeRecoveryEntry(storedRecovery{
			Version: 1, Kind: recoveryKindWorkspace, Root: t.TempDir(), Path: "a.md",
			SavedAt: time.Now().UTC().Format(time.RFC3339Nano), LineEnding: "\n", Text: "text",
		}))(t)
		mustWriteFile(t, filepath.Join(dir, "0000000000000000.json"), data)
		requireEqual(t, len(must2(store.list())(t)), 0)
		backups := must2(filepath.Glob(filepath.Join(dir, "*.corrupt-*")))(t)
		requireEqual(t, len(backups), 1)
	})

	t.Run("pruneKeepsNewestCorruptBackupsAndValidCopies", func(t *testing.T) {
		env := newTestRecoveryEnv(t, true, nil)
		validID := env.saveWS("valid.md", "valid\n")
		store := env.rec.store
		validPath := store.filePath(validID)
		unrelatedPath := filepath.Join(store.dir, "notes.txt")
		mustWriteText(t, unrelatedPath, "keep")

		base := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
		oldTime := base.Add(-time.Hour)
		for _, p := range []string{validPath, unrelatedPath} {
			requireNoErr(t, os.Chtimes(p, oldTime, oldTime))
		}
		for i := range maxCorruptBackups + 5 {
			at := base.Add(time.Duration(maxCorruptBackups+4-i) * time.Minute)
			name := fmt.Sprintf("backup-%02d.json%s%s", i, corruptBackupMarker, at.Format(corruptBackupTimeLayout))
			mustWriteText(t, filepath.Join(store.dir, name), "x")
		}
		store.pruneCorruptLocked()

		for i := range maxCorruptBackups + 5 {
			at := base.Add(time.Duration(maxCorruptBackups+4-i) * time.Minute)
			p := filepath.Join(store.dir, fmt.Sprintf("backup-%02d.json%s%s", i, corruptBackupMarker, at.Format(corruptBackupTimeLayout)))
			if i < maxCorruptBackups {
				requireExists(t, p)
			} else {
				requireNotExist(t, p)
			}
		}
		must2(store.get(validID))(t)
		requireExists(t, unrelatedPath)
	})

	t.Run("limitsAndCorruptQuotaExclusion", func(t *testing.T) {
		env := newTestRecoveryEnv(t, true, nil)
		store := env.rec.store
		store.maxFile = 4
		_, err := env.rec.Save(RecoveryCopy{Kind: recoveryKindWorkspace, Root: env.root, Path: "big.md", LineEnding: "\n", Text: "12345"}, env.gen)
		requireErrIs(t, err, errRecoveryTooLarge)

		store.maxFile, store.maxTotal = 100, 230
		targetID := "0011223344556677"
		mustWriteFile(t, store.filePath(targetID), make([]byte, 100))
		mustWriteFile(t, filepath.Join(store.dir, "other.json"), make([]byte, 200))
		mustWriteFile(t, filepath.Join(store.dir, "old.json.corrupt-20260101T000000.000000000Z"), make([]byte, 1000))
		requireNoErr(t, store.save(targetID, make([]byte, 20)))
		requireErrIs(t, store.save("8899aabbccddeeff", make([]byte, 20)), errRecoveryFolderFull)
	})

	t.Run("encodesHTMLLiterallyAndUsesJSONByteLimit", func(t *testing.T) {
		entry := storedRecovery{
			Version: 1, Kind: recoveryKindWorkspace, Root: t.TempDir(), Path: "a.md",
			SavedAt: time.Now().UTC().Format(time.RFC3339Nano), LineEnding: "\n",
			Text: strings.Repeat("<div>&</div>", 20),
		}
		data := must2(encodeRecoveryEntry(entry))(t)
		requireTrue(t, !strings.Contains(string(data), `\u003c`) && !strings.Contains(string(data), `\u0026`) && strings.Contains(string(data), "<div>&</div>"), "escaped HTML: %s", data[:80])

		id := recoveryID(entry.Kind, entry.Root, entry.Path)
		atLimit := newRecoveryStoreIn(t.TempDir())
		atLimit.maxFile = len(data)
		requireNoErr(t, atLimit.save(id, data))
		must2(atLimit.get(id))(t)

		tooSmall := newRecoveryStoreIn(t.TempDir())
		tooSmall.maxFile = len(data) - 1
		requireErrIs(t, tooSmall.save(id, data), errRecoveryTooLarge)
	})
}

func TestRecoveryRootSwitchHashRetention(t *testing.T) {
	env := newTestRecoveryEnv(t, true, map[string]string{"workspace.md": "workspace\n", "single.md": "single\n"})
	must2(env.ws.ReadFile("workspace.md"))(t)
	_, ok := env.hashes.lookup(filepath.Join(env.root, "workspace.md"))
	requireTrue(t, ok, "expected workspace hash")

	file := must2(env.singles.grant(filepath.Join(env.root, "single.md")))(t)
	must2(env.singles.ReadSingleFile(file.Path))(t)

	must2(env.ws.open(realTempDir(t)))(t)
	_, wsKept := env.hashes.lookup(filepath.Join(env.root, "workspace.md"))
	_, singleKept := env.hashes.lookup(file.Path)
	requireTrue(t, !wsKept && singleKept, "wsKept=%v singleKept=%v", wsKept, singleKept)
}

func TestRecoveryWorkspaceInWorkspaceAbsoluteSymlinkIsRestorable(t *testing.T) {
	skipOnWindows(t)
	env := newTestRecoveryEnv(t, true, map[string]string{"notes/real.md": "disk baseline\n"})
	realPath := filepath.Join(env.root, "notes", "real.md")
	mustSymlink(t, realPath, filepath.Join(env.root, "alias.md"))
	must2(env.ws.ReadFile("alias.md"))(t)
	env.saveWS("alias.md", "disk baseline\nunsaved\n")

	item := env.mustList().Items[0]
	requireTrue(t, item.Restorable && item.DiskState == recoveryStateSame && item.DiskText == "disk baseline\n", "item = %+v", item)

	mustWriteText(t, realPath, "externally edited\n")
	item = env.mustList().Items[0]
	requireTrue(t, item.Restorable && item.DiskState == recoveryStateChanged && item.DiskText == "externally edited\n", "item = %+v", item)
}

func TestRecoveryConcurrentRestoreSingleFileGrantsOnce(t *testing.T) {
	env := newTestRecoveryEnv(t, false, nil)
	file := env.grantSingle(filepath.Join(realTempDir(t), "note.md"), "content\n")
	id := env.saveSingle(file.Path, "draft\n")
	env.singles.ReleaseSingleFile(file.Path)

	const workers = 16
	errs := make([]error, workers)
	runConcurrent(workers, func(i int) {
		restored, err := env.rec.RestoreSingleFile(id)
		if err == nil {
			env.singles.ReleaseSingleFile(restored.Path)
		}
		errs[i] = err
	})

	successes, consumed := 0, 0
	for _, err := range errs {
		switch {
		case err == nil:
			successes++
		case errors.Is(err, errRecoveryConsumed):
			consumed++
		default:
			t.Fatalf("unexpected error: %v", err)
		}
	}
	requireTrue(t, successes == 1 && consumed == workers-1, "successes=%d consumed=%d", successes, consumed)
	requireEqual(t, len(env.singles.grantedPaths()), 0)
}

func TestWorkspaceConcurrentCloseAndSwitchDoNotResurrectDiskHashes(t *testing.T) {
	first, second := realTempDir(t), realTempDir(t)
	mustWriteText(t, filepath.Join(first, "a.md"), "alpha\n")
	mustWriteText(t, filepath.Join(second, "b.md"), "beta\n")

	hashes := newDiskHashes()
	ws := NewWorkspace()
	ws.useDiskHashes(hashes)

	for i := range 40 {
		folder := must2(ws.open(first))(t)
		runConcurrent(3, func(worker int) {
			switch worker {
			case 0:
				_, _ = ws.ReadFile("a.md")
			case 1:
				_ = ws.WriteFile("a.md", "alpha updated\n", folder.Generation)
			case 2:
				if i%2 == 0 {
					_ = ws.CloseWorkspace()
				} else {
					_, _ = ws.open(second)
				}
			}
		})
		if ws.openRoot() == first {
			_ = ws.CloseWorkspace()
		}
		_, ok := hashes.lookup(filepath.Join(first, "a.md"))
		requireTrue(t, !ok, "iteration %d: stale workspace diskHash resurrected", i)
	}
}
