package app

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func newRefWorkspace(t *testing.T, files map[string]string) (*Workspace, *diskHashes, string) {
	t.Helper()
	ws, root, _ := newTestWorkspace(t, files)
	hashes := newDiskHashes()
	ws.useDiskHashes(hashes)
	for rel := range files {
		if !strings.HasSuffix(rel, "/") {
			must2(ws.ReadFile(rel))(t)
		}
	}
	return ws, hashes, root
}

func assertFilesAndHashes(t *testing.T, root string, hashes *diskHashes, files map[string]string) {
	t.Helper()
	for rel, want := range files {
		abs := filepath.Join(root, filepath.FromSlash(rel))
		requireFileText(t, abs, want)
		if hashes != nil {
			sum, ok := hashes.lookup(abs)
			requireTrue(t, ok && sum == hashBytesHex([]byte(want)), "diskHash for %s = (%q, %v)", rel, sum, ok)
		}
	}
}

func TestReferenceRenamePreservesBytesAndRewritesMovedDocuments(t *testing.T) {
	ws, root, _ := newTestWorkspace(t, map[string]string{
		"notes/a.md": "\xef\xbb\xbf[a](../outside.md)\r\n",
		"outside.md": "[a](notes/a.md#heading)\r\n",
	})
	mustChmod(t, filepath.Join(root, "outside.md"), 0o664)
	req := referenceRequest(t, ws, "notes", "renamed", []WorkspaceReferenceDocument{{Path: "outside.md", Content: "[a](renamed/a.md#heading)\r\n"}})
	res := must2(ws.RenameEntryWithReferences(req))(t)
	requireTrue(t, res.Path == "renamed" && len(res.UpdatedFiles) == 1 && res.UpdatedFiles[0] == "outside.md", "res = %#v", res)
	requireFileText(t, filepath.Join(root, "renamed", "a.md"), "\xef\xbb\xbf[a](../outside.md)\r\n")
	requireFileText(t, filepath.Join(root, "outside.md"), req.Updates[0].Content)
	requireUnixPerms(t, filepath.Join(root, "outside.md"), 0o664)
	requireEqual(t, len(must2(filepath.Glob(filepath.Join(root, ".nicole-reference-backup-*")))(t)), 0)
}

func TestReferenceRenameRejectsStaleSnapshotWithoutChangingFiles(t *testing.T) {
	for _, change := range []string{"content", "listing", "target", "generation", "readonly", "unknown update"} {
		t.Run(change, func(t *testing.T) {
			ws, root, _ := newTestWorkspace(t, map[string]string{"a.md": "[a](a.md)"})
			req := referenceRequest(t, ws, "a.md", "b.md", []WorkspaceReferenceDocument{{Path: "a.md", Content: "[a](b.md)"}})
			want := "[a](a.md)"
			switch change {
			case "content":
				want = "external"
				mustWriteText(t, filepath.Join(root, "a.md"), want)
			case "listing":
				mustWriteText(t, filepath.Join(root, "new.md"), "external")
			case "target":
				mustWriteText(t, filepath.Join(root, "b.md"), "external")
			case "generation":
				req.Generation--
			case "readonly":
				mustChmod(t, filepath.Join(root, "a.md"), 0o444)
				t.Cleanup(func() { _ = os.Chmod(filepath.Join(root, "a.md"), 0o644) })
			case "unknown update":
				req.Updates[0].Path = "other.md"
			}
			_, err := ws.RenameEntryWithReferences(req)
			requireErr(t, err)
			requireFileText(t, filepath.Join(root, "a.md"), want)
		})
	}
}

func TestReferenceRenameRollbackAndRecovery(t *testing.T) {
	t.Run("rollsBackCompletedFilesAndKeepsManifest", func(t *testing.T) {
		ws, root, _ := newTestWorkspace(t, map[string]string{"a.md": "[b](b.md)", "b.md": "[b](b.md)"})
		req := referenceRequest(t, ws, "b.md", "renamed.md", []WorkspaceReferenceDocument{
			{Path: "a.md", Content: "[b](renamed.md)"}, {Path: "b.md", Content: "[b](renamed.md)"},
		})
		_, err := ws.renameEntryWithReferences(req, func(index int, _ string) error {
			if index == 1 {
				return errors.New("injected write failure")
			}
			return nil
		})
		requireErrContains(t, err, "manifest.json")
		requireFileText(t, filepath.Join(root, "a.md"), "[b](b.md)")
		requireFileText(t, filepath.Join(root, "b.md"), "[b](b.md)")
		requireEqual(t, len(must2(filepath.Glob(filepath.Join(root, ".nicole-reference-backup-*", "manifest.json")))(t)), 1)
	})

	t.Run("doesNotOverwriteExternalChangeDuringRollback", func(t *testing.T) {
		ws, root, _ := newTestWorkspace(t, map[string]string{"a.md": "[b](b.md)", "b.md": "[b](b.md)"})
		req := referenceRequest(t, ws, "b.md", "renamed.md", []WorkspaceReferenceDocument{
			{Path: "a.md", Content: "[b](renamed.md)"}, {Path: "b.md", Content: "[b](renamed.md)"},
		})
		_, err := ws.renameEntryWithReferences(req, func(index int, _ string) error {
			if index == 1 {
				mustWriteText(t, filepath.Join(root, "a.md"), "external after first write")
				mustWriteText(t, filepath.Join(root, "renamed.md"), "external before second write")
			}
			return nil
		})
		requireErr(t, err)
		requireFileText(t, filepath.Join(root, "a.md"), "external after first write")
		requireFileText(t, filepath.Join(root, "b.md"), "external before second write")
	})

	t.Run("directoryRenameMidBatchRestoresFilesDiskHashesAndTemps", func(t *testing.T) {
		orig := map[string]string{
			"a.md":           "[x](notes/sub/x.md)\n",
			"notes/sub/x.md": "[self](x.md) [z](../../z.md)\n",
			"z.md":           "[x](notes/sub/x.md)\n",
		}
		ws, hashes, root := newRefWorkspace(t, orig)
		var observedTemps []string
		req := referenceRequest(t, ws, "notes", "archive", []WorkspaceReferenceDocument{
			{Path: "a.md", Content: "[x](archive/sub/x.md)\n"},
			{Path: "notes/sub/x.md", Content: "[self](x.md) [z](../../z.md) updated\n"},
			{Path: "z.md", Content: "[x](archive/sub/x.md)\n"},
		})
		_, err := ws.renameEntryWithReferences(req, func(index int, _ string) error {
			if index == 2 {
				_ = filepath.WalkDir(root, func(current string, entry fs.DirEntry, walkErr error) error {
					if walkErr == nil && !entry.IsDir() && isWorkspaceTempName(entry.Name()) {
						rel, _ := filepath.Rel(root, current)
						observedTemps = append(observedTemps, filepath.ToSlash(rel))
					}
					return nil
				})
				return errors.New("stop before third file")
			}
			return nil
		})
		requireErr(t, err)
		requireTrue(t, len(observedTemps) == 1 && filepath.Dir(observedTemps[0]) == ".", "temps = %v", observedTemps)
		requireNoTempFiles(t, root)
		requireNotExist(t, filepath.Join(root, "archive"))
		assertFilesAndHashes(t, root, hashes, orig)
		_, stale := hashes.lookup(filepath.Join(root, "archive", "sub", "x.md"))
		requireTrue(t, !stale, "stale moved diskHash remained")

		backups := must2(filepath.Glob(filepath.Join(root, ".nicole-reference-backup-*")))(t)
		requireEqual(t, len(backups), 1)
		for _, artifact := range []string{"0.before", "0.after", "1.before", "1.after", "2.before", "2.after", "manifest.json", "README.txt"} {
			requireExists(t, filepath.Join(backups[0], artifact))
		}
	})

	t.Run("singleFileRollbackRestoresSourceHashAndForgetsTarget", func(t *testing.T) {
		ws, hashes, root := newRefWorkspace(t, map[string]string{"a.md": "[self](a.md)\n"})
		mustWriteText(t, filepath.Join(root, "z.md"), "[a](a.md)\n")
		req := referenceRequest(t, ws, "a.md", "b.md", []WorkspaceReferenceDocument{
			{Path: "a.md", Content: "[self](b.md)\n"}, {Path: "z.md", Content: "[a](b.md)\n"},
		})
		_, err := ws.renameEntryWithReferences(req, func(index int, _ string) error {
			if index == 1 {
				return errors.New("fail on z.md")
			}
			return nil
		})
		requireErr(t, err)
		requireNoTempFiles(t, root)
		_, targetKept := hashes.lookup(filepath.Join(root, "b.md"))
		requireTrue(t, !targetKept, "stale target hash kept")
		assertFilesAndHashes(t, root, hashes, map[string]string{"a.md": "[self](a.md)\n"})
	})

	t.Run("targetSubtreeTempFailureRollsBackAndCleansTemps", func(t *testing.T) {
		skipOnWindows(t)
		orig := map[string]string{
			"a.md":              "[x](notes/locked/x.md)\n",
			"notes/locked/x.md": "[a](../../a.md)\n",
		}
		ws, root, _ := newTestWorkspace(t, orig)
		lockedDir := filepath.Join(root, "notes", "locked")
		mustChmod(t, lockedDir, 0o555)
		t.Cleanup(func() { _ = os.Chmod(lockedDir, 0o755) })

		req := referenceRequest(t, ws, "notes", "renamed", []WorkspaceReferenceDocument{
			{Path: "a.md", Content: "[x](renamed/locked/x.md)\n"},
			{Path: "notes/locked/x.md", Content: "[a](../../a.md) updated\n"},
		})
		_, err := ws.RenameEntryWithReferences(req)
		requireErr(t, err)
		_ = os.Chmod(lockedDir, 0o755)
		requireNoTempFiles(t, root)
		requireNotExist(t, filepath.Join(root, "renamed"))
		assertFilesAndHashes(t, root, nil, orig)
	})

	t.Run("forgetsStaleHashesWhenRollbackSkippedOrWriteFails", func(t *testing.T) {
		ws, hashes, root := newRefWorkspace(t, map[string]string{
			"a.md": "[b](b.md)\n", "b.md": "# B\n", "z.md": "[b](b.md)\n",
		})
		req := referenceRequest(t, ws, "b.md", "renamed.md", []WorkspaceReferenceDocument{
			{Path: "a.md", Content: "[b](renamed.md)\n"}, {Path: "z.md", Content: "[b](renamed.md)\n"},
		})
		_, err := ws.renameEntryWithReferences(req, func(index int, _ string) error {
			if index == 1 {
				mustWriteText(t, filepath.Join(root, "a.md"), "external concurrent edit\n")
				mustWriteText(t, filepath.Join(root, "b.md"), "occupying source path\n")
				return errors.New("abort before z.md")
			}
			return nil
		})
		requireErr(t, err)
		for _, stale := range []string{"a.md", "b.md", "renamed.md"} {
			_, ok := hashes.lookup(filepath.Join(root, stale))
			requireTrue(t, !ok, "stale diskHash kept for %s", stale)
		}

		if runtime.GOOS != "windows" {
			wfWS, wfHashes, wfRoot := newRefWorkspace(t, map[string]string{
				"sub/a.md": "[b](../b.md)\n", "b.md": "# B\n", "z.md": "[b](b.md)\n",
			})
			subDir := filepath.Join(wfRoot, "sub")
			t.Cleanup(func() { _ = os.Chmod(subDir, 0o755) })
			wfReq := referenceRequest(t, wfWS, "b.md", "renamed.md", []WorkspaceReferenceDocument{
				{Path: "sub/a.md", Content: "[b](../renamed.md)\n"}, {Path: "z.md", Content: "[b](renamed.md)\n"},
			})
			_, wfErr := wfWS.renameEntryWithReferences(wfReq, func(index int, _ string) error {
				if index == 1 {
					mustChmod(t, subDir, 0o555)
					return errors.New("fail after sub/a.md replaced")
				}
				return nil
			})
			_ = os.Chmod(subDir, 0o755)
			requireErr(t, wfErr)
			_, ok := wfHashes.lookup(filepath.Join(wfRoot, "sub", "a.md"))
			requireTrue(t, !ok, "sub/a.md diskHash kept after rollback write failure")
		}
	})
}

func TestReferenceSnapshotAndDocumentValidationBounds(t *testing.T) {
	for _, bad := range [][]byte{{0xff}, []byte(strings.Repeat("x", maxReferenceFileBytes+1))} {
		ws, root, gen := newTestWorkspace(t, map[string]string{"a.md": "small"})
		mustWriteFile(t, filepath.Join(root, "b.md"), bad)
		res, err := ws.ReadReferenceSnapshot(gen)
		requireTrue(t, err != nil && len(res.Files) == 0, "snapshot = %#v, %v", res, err)
	}

	tooManyRoot := realTempDir(t)
	for i := 0; i <= maxReferenceFiles; i++ {
		mustWriteFile(t, filepath.Join(tooManyRoot, fmt.Sprintf("f%04d.md", i)), nil)
	}
	tooManyWS := openTestWorkspace(t, tooManyRoot)
	res, err := tooManyWS.ReadReferenceSnapshot(tooManyWS.openGeneration())
	requireTrue(t, err != nil && len(res.Files) == 0, "2001-file snapshot = %#v, %v", res, err)

	exactRoot := realTempDir(t)
	chunk := []byte(strings.Repeat("a", maxReferenceFileBytes))
	for i := range 10 {
		mustWriteFile(t, filepath.Join(exactRoot, fmt.Sprintf("part%02d.md", i)), chunk)
	}
	exactWS := openTestWorkspace(t, exactRoot)
	snap := must2(exactWS.ReadReferenceSnapshot(exactWS.openGeneration()))(t)
	requireEqual(t, len(snap.Files), 10)
	mustWriteText(t, filepath.Join(exactRoot, "overflow.md"), "x")
	overRes, overErr := exactWS.ReadReferenceSnapshot(exactWS.openGeneration())
	requireTrue(t, overErr != nil && len(overRes.Files) == 0, "overflow snapshot = %#v, %v", overRes, overErr)

	maxDocs := make([]WorkspaceReferenceDocument, maxReferenceFiles+1)
	for i := range maxDocs {
		maxDocs[i] = WorkspaceReferenceDocument{Path: fmt.Sprintf("d%04d.md", i)}
	}
	must2(validateReferenceDocuments(maxDocs[:maxReferenceFiles]))(t)
	_, err = validateReferenceDocuments(maxDocs)
	requireErr(t, err)

	twoMiB := strings.Repeat("b", maxReferenceFileBytes)
	must2(validateReferenceDocuments([]WorkspaceReferenceDocument{{Path: "ok.md", Content: twoMiB}}))(t)
	_, err = validateReferenceDocuments([]WorkspaceReferenceDocument{{Path: "big.md", Content: twoMiB + "x"}})
	requireErr(t, err)

	totalDocs := make([]WorkspaceReferenceDocument, 10)
	for i := range totalDocs {
		totalDocs[i] = WorkspaceReferenceDocument{Path: fmt.Sprintf("p%d.md", i), Content: twoMiB}
	}
	must2(validateReferenceDocuments(totalDocs))(t)
	_, err = validateReferenceDocuments(append(totalDocs, WorkspaceReferenceDocument{Path: "extra.md", Content: "x"}))
	requireErr(t, err)

	for _, bad := range [][]WorkspaceReferenceDocument{
		{{Path: "../escape.md", Content: "ok"}},
		{{Path: ".hidden/note.md", Content: "ok"}},
		{{Path: "node_modules/pkg/readme.md", Content: "ok"}},
		{{Path: "plain.txt", Content: "ok"}},
		{{Path: "dup.md", Content: "1"}, {Path: "dup.md", Content: "2"}},
		{{Path: "badutf8.md", Content: "hello\xff"}},
	} {
		_, err := validateReferenceDocuments(bad)
		requireErr(t, err)
	}
}
