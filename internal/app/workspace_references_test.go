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

func referenceRequest(t *testing.T, workspace *Workspace, source, name string, updates []WorkspaceReferenceDocument) WorkspaceReferenceRenameRequest {
	t.Helper()
	generation := workspace.openGeneration()
	snapshot, err := workspace.ReadReferenceSnapshot(generation)
	if err != nil {
		t.Fatal(err)
	}
	return WorkspaceReferenceRenameRequest{Source: source, Name: name, Generation: generation, Documents: snapshot.Files, Updates: updates}
}

func TestReferenceRenamePreservesBytesAndRewritesMovedDocuments(t *testing.T) {
	root := t.TempDir()
	if err := os.Mkdir(filepath.Join(root, "notes"), 0o755); err != nil {
		t.Fatal(err)
	}
	mustWriteFile(t, filepath.Join(root, "notes", "a.md"), []byte("\xef\xbb\xbf[a](../outside.md)\r\n"))
	mustWriteFile(t, filepath.Join(root, "outside.md"), []byte("[a](notes/a.md#heading)\r\n"))
	if err := os.Chmod(filepath.Join(root, "outside.md"), 0o664); err != nil {
		t.Fatal(err)
	}
	workspace := openTestWorkspace(t, root)
	request := referenceRequest(t, workspace, "notes", "renamed", []WorkspaceReferenceDocument{{Path: "outside.md", Content: "[a](renamed/a.md#heading)\r\n"}})
	result, err := workspace.RenameEntryWithReferences(request)
	if err != nil {
		t.Fatal(err)
	}
	if result.Path != "renamed" || len(result.UpdatedFiles) != 1 || result.UpdatedFiles[0] != "outside.md" {
		t.Fatalf("result = %#v", result)
	}
	data, err := os.ReadFile(filepath.Join(root, "renamed", "a.md"))
	if err != nil || string(data) != "\xef\xbb\xbf[a](../outside.md)\r\n" {
		t.Fatalf("moved bytes = %q, %v", data, err)
	}
	data, _ = os.ReadFile(filepath.Join(root, "outside.md"))
	if string(data) != request.Updates[0].Content {
		t.Fatalf("updated bytes = %q", data)
	}
	info, err := os.Stat(filepath.Join(root, "outside.md"))
	if err != nil || runtime.GOOS != "windows" && info.Mode().Perm() != 0o664 {
		t.Fatalf("updated mode = %v, %v", info, err)
	}
	backups, _ := filepath.Glob(filepath.Join(root, ".nicole-reference-backup-*"))
	if len(backups) != 0 {
		t.Fatalf("successful operation left backups: %v", backups)
	}
}

func TestReferenceRenameRejectsStaleSnapshotWithoutChangingFiles(t *testing.T) {
	for _, change := range []string{"content", "listing", "target", "generation", "readonly", "unknown update"} {
		t.Run(change, func(t *testing.T) {
			root := t.TempDir()
			mustWriteFile(t, filepath.Join(root, "a.md"), []byte("[a](a.md)"))
			workspace := openTestWorkspace(t, root)
			request := referenceRequest(t, workspace, "a.md", "b.md", []WorkspaceReferenceDocument{{Path: "a.md", Content: "[a](b.md)"}})
			switch change {
			case "content":
				mustWriteFile(t, filepath.Join(root, "a.md"), []byte("external"))
			case "listing":
				mustWriteFile(t, filepath.Join(root, "new.md"), []byte("external"))
			case "target":
				mustWriteFile(t, filepath.Join(root, "b.md"), []byte("external"))
			case "generation":
				request.Generation--
			case "readonly":
				if err := os.Chmod(filepath.Join(root, "a.md"), 0o444); err != nil {
					t.Fatal(err)
				}
			case "unknown update":
				request.Updates[0].Path = "other.md"
			}
			if _, err := workspace.RenameEntryWithReferences(request); err == nil {
				t.Fatal("stale/invalid rename succeeded")
			}
			data, err := os.ReadFile(filepath.Join(root, "a.md"))
			want := "[a](a.md)"
			if change == "content" {
				want = "external"
			}
			if err != nil || string(data) != want {
				t.Fatalf("source changed: %q, %v", data, err)
			}
		})
	}
}

func TestReferenceRenameRollsBackCompletedFilesAndKeepsRecoveryCopies(t *testing.T) {
	root := t.TempDir()
	mustWriteFile(t, filepath.Join(root, "a.md"), []byte("[b](b.md)"))
	mustWriteFile(t, filepath.Join(root, "b.md"), []byte("[b](b.md)"))
	workspace := openTestWorkspace(t, root)
	request := referenceRequest(t, workspace, "b.md", "renamed.md", []WorkspaceReferenceDocument{{Path: "a.md", Content: "[b](renamed.md)"}, {Path: "b.md", Content: "[b](renamed.md)"}})
	_, err := workspace.renameEntryWithReferences(request, func(index int, _ string) error {
		if index == 1 {
			return errors.New("injected write failure")
		}
		return nil
	})
	if err == nil || !strings.Contains(err.Error(), "manifest.json") {
		t.Fatalf("error = %v", err)
	}
	for _, file := range []string{"a.md", "b.md"} {
		data, readErr := os.ReadFile(filepath.Join(root, file))
		if readErr != nil || string(data) != "[b](b.md)" {
			t.Fatalf("rollback %s = %q, %v", file, data, readErr)
		}
	}
	backups, _ := filepath.Glob(filepath.Join(root, ".nicole-reference-backup-*", "manifest.json"))
	if len(backups) != 1 {
		t.Fatalf("missing recovery manifest: %v", backups)
	}
}

func TestReferenceRenameDoesNotOverwriteExternalChangeDuringRollback(t *testing.T) {
	root := t.TempDir()
	mustWriteFile(t, filepath.Join(root, "a.md"), []byte("[b](b.md)"))
	mustWriteFile(t, filepath.Join(root, "b.md"), []byte("[b](b.md)"))
	workspace := openTestWorkspace(t, root)
	request := referenceRequest(t, workspace, "b.md", "renamed.md", []WorkspaceReferenceDocument{{Path: "a.md", Content: "[b](renamed.md)"}, {Path: "b.md", Content: "[b](renamed.md)"}})
	_, err := workspace.renameEntryWithReferences(request, func(index int, _ string) error {
		if index == 1 {
			mustWriteFile(t, filepath.Join(root, "a.md"), []byte("external after first write"))
			mustWriteFile(t, filepath.Join(root, "renamed.md"), []byte("external before second write"))
		}
		return nil
	})
	if err == nil {
		t.Fatal("external change was not rejected")
	}
	data, _ := os.ReadFile(filepath.Join(root, "a.md"))
	if string(data) != "external after first write" {
		t.Fatalf("external edit lost: %q", data)
	}
	data, readErr := os.ReadFile(filepath.Join(root, "b.md"))
	if readErr != nil || string(data) != "external before second write" {
		t.Fatalf("external source edit lost: %q, %v", data, readErr)
	}
}

func TestReferenceSnapshotRejectsInvalidUTF8AndOversizeWithoutPartialResults(t *testing.T) {
	for _, data := range [][]byte{{0xff}, []byte(strings.Repeat("x", maxReferenceFileBytes+1))} {
		root := t.TempDir()
		mustWriteFile(t, filepath.Join(root, "a.md"), []byte("small"))
		mustWriteFile(t, filepath.Join(root, "b.md"), data)
		workspace := openTestWorkspace(t, root)
		if result, err := workspace.ReadReferenceSnapshot(workspace.openGeneration()); err == nil || len(result.Files) != 0 {
			t.Fatalf("snapshot = %#v, %v", result, err)
		}
	}
}

func TestReferenceSnapshotAndDocumentValidationEnforceBoundsAndPaths(t *testing.T) {
	t.Run("snapshot 2000-file and 20-MiB bounds", func(t *testing.T) {
		tooManyRoot := t.TempDir()
		for i := 0; i <= maxReferenceFiles; i++ {
			mustWriteFile(t, filepath.Join(tooManyRoot, fmt.Sprintf("f%04d.md", i)), nil)
		}
		tooManyWorkspace := openTestWorkspace(t, tooManyRoot)
		if result, err := tooManyWorkspace.ReadReferenceSnapshot(tooManyWorkspace.openGeneration()); err == nil || len(result.Files) != 0 {
			t.Fatalf("2001-file snapshot = %#v, %v, want rejection", result, err)
		}

		exactFileCapRoot := t.TempDir()
		chunk := []byte(strings.Repeat("a", maxReferenceFileBytes))
		for i := 0; i < 10; i++ {
			mustWriteFile(t, filepath.Join(exactFileCapRoot, fmt.Sprintf("part%02d.md", i)), chunk)
		}
		exactWorkspace := openTestWorkspace(t, exactFileCapRoot)
		exactSnap, err := exactWorkspace.ReadReferenceSnapshot(exactWorkspace.openGeneration())
		if err != nil || len(exactSnap.Files) != 10 {
			t.Fatalf("exact 20 MiB snapshot = len %d, err %v", len(exactSnap.Files), err)
		}

		mustWriteFile(t, filepath.Join(exactFileCapRoot, "overflow.md"), []byte("x"))
		if result, err := exactWorkspace.ReadReferenceSnapshot(exactWorkspace.openGeneration()); err == nil || len(result.Files) != 0 {
			t.Fatalf("20 MiB + 1 snapshot = %#v, %v, want rejection", result, err)
		}
	})

	t.Run("validateReferenceDocuments bounds paths duplicates and UTF-8", func(t *testing.T) {
		maxDocs := make([]WorkspaceReferenceDocument, maxReferenceFiles+1)
		for i := range maxDocs {
			maxDocs[i] = WorkspaceReferenceDocument{Path: fmt.Sprintf("d%04d.md", i), Content: ""}
		}
		if _, err := validateReferenceDocuments(maxDocs[:maxReferenceFiles]); err != nil {
			t.Fatalf("validateReferenceDocuments(2000) = %v, want nil", err)
		}
		if _, err := validateReferenceDocuments(maxDocs); err == nil {
			t.Fatal("validateReferenceDocuments(2001) succeeded")
		}

		twoMiB := strings.Repeat("b", maxReferenceFileBytes)
		if _, err := validateReferenceDocuments([]WorkspaceReferenceDocument{{Path: "ok.md", Content: twoMiB}}); err != nil {
			t.Fatalf("validateReferenceDocuments(2 MiB) = %v, want nil", err)
		}
		if _, err := validateReferenceDocuments([]WorkspaceReferenceDocument{{Path: "big.md", Content: twoMiB + "x"}}); err == nil {
			t.Fatal("validateReferenceDocuments(2 MiB + 1) succeeded")
		}

		totalDocs := make([]WorkspaceReferenceDocument, 10)
		for i := range totalDocs {
			totalDocs[i] = WorkspaceReferenceDocument{Path: fmt.Sprintf("p%d.md", i), Content: twoMiB}
		}
		if _, err := validateReferenceDocuments(totalDocs); err != nil {
			t.Fatalf("validateReferenceDocuments(exact 20 MiB) = %v, want nil", err)
		}
		if _, err := validateReferenceDocuments(append(totalDocs, WorkspaceReferenceDocument{Path: "extra.md", Content: "x"})); err == nil {
			t.Fatal("validateReferenceDocuments(20 MiB + 1) succeeded")
		}

		for _, bad := range [][]WorkspaceReferenceDocument{
			{{Path: "../escape.md", Content: "ok"}},
			{{Path: ".hidden/note.md", Content: "ok"}},
			{{Path: "node_modules/pkg/readme.md", Content: "ok"}},
			{{Path: "plain.txt", Content: "ok"}},
			{{Path: "dup.md", Content: "1"}, {Path: "dup.md", Content: "2"}},
			{{Path: "badutf8.md", Content: "hello\xff"}},
		} {
			if _, err := validateReferenceDocuments(bad); err == nil {
				t.Fatalf("validateReferenceDocuments(%#v) succeeded", bad)
			}
		}
	})
}

func assertNoWorkspaceTempFiles(t *testing.T, root string) {
	t.Helper()
	var leftover []string
	err := filepath.WalkDir(root, func(current string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if !entry.IsDir() && isWorkspaceTempName(entry.Name()) {
			rel, _ := filepath.Rel(root, current)
			leftover = append(leftover, rel)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(leftover) != 0 {
		t.Fatalf("uncleaned temp files: %v", leftover)
	}
}

func TestReferenceRenameStagesSameDirTempsRetainsFullBackupAndRestoresDiskHashesOnRollback(t *testing.T) {
	t.Run("directory rename mid-batch failure restores files diskHashes and cleans temps", func(t *testing.T) {
		root := t.TempDir()
		mustWriteFile(t, filepath.Join(root, "a.md"), []byte("[x](notes/sub/x.md)\n"))
		mustWriteFile(t, filepath.Join(root, "notes", "sub", "x.md"), []byte("[self](x.md) [z](../../z.md)\n"))
		mustWriteFile(t, filepath.Join(root, "z.md"), []byte("[x](notes/sub/x.md)\n"))

		workspace := openTestWorkspace(t, root)
		hashes := newDiskHashes()
		workspace.useDiskHashes(hashes)
		resolvedRoot := workspace.openRoot()

		for _, rel := range []string{"a.md", "notes/sub/x.md", "z.md"} {
			if _, err := workspace.ReadFile(rel); err != nil {
				t.Fatal(err)
			}
		}

		var observedTemps []string
		request := referenceRequest(t, workspace, "notes", "archive", []WorkspaceReferenceDocument{
			{Path: "a.md", Content: "[x](archive/sub/x.md)\n"},
			{Path: "notes/sub/x.md", Content: "[self](x.md) [z](../../z.md) updated\n"},
			{Path: "z.md", Content: "[x](archive/sub/x.md)\n"},
		})
		_, err := workspace.renameEntryWithReferences(request, func(index int, _ string) error {
			if index == 2 {
				_ = filepath.WalkDir(resolvedRoot, func(current string, entry fs.DirEntry, walkErr error) error {
					if walkErr == nil && !entry.IsDir() && isWorkspaceTempName(entry.Name()) {
						rel, _ := filepath.Rel(resolvedRoot, current)
						observedTemps = append(observedTemps, filepath.ToSlash(rel))
					}
					return nil
				})
				return errors.New("stop before third file")
			}
			return nil
		})
		if err == nil {
			t.Fatal("expected injected error")
		}
		if len(observedTemps) != 1 || filepath.Dir(observedTemps[0]) != "." {
			t.Fatalf("expected one unconsumed same-dir temp for z.md before failure, got %v", observedTemps)
		}
		assertNoWorkspaceTempFiles(t, resolvedRoot)

		if _, statErr := os.Stat(filepath.Join(resolvedRoot, "archive")); !errors.Is(statErr, os.ErrNotExist) {
			t.Fatalf("target folder still exists after rollback: %v", statErr)
		}
		for rel, want := range map[string]string{
			"a.md":           "[x](notes/sub/x.md)\n",
			"notes/sub/x.md": "[self](x.md) [z](../../z.md)\n",
			"z.md":           "[x](notes/sub/x.md)\n",
		} {
			got, readErr := os.ReadFile(filepath.Join(resolvedRoot, filepath.FromSlash(rel)))
			if readErr != nil || string(got) != want {
				t.Fatalf("%s after rollback = %q, %v; want %q", rel, got, readErr, want)
			}
			sum, ok := hashes.lookup(filepath.Join(resolvedRoot, filepath.FromSlash(rel)))
			if !ok || sum != hashBytesHex([]byte(want)) {
				t.Fatalf("diskHash for %s = (%q, %v), want %q", rel, sum, ok, hashBytesHex([]byte(want)))
			}
		}
		if _, ok := hashes.lookup(filepath.Join(resolvedRoot, "archive", "sub", "x.md")); ok {
			t.Fatal("stale moved diskHash entry archive/sub/x.md was not cleaned")
		}

		backups, _ := filepath.Glob(filepath.Join(resolvedRoot, ".nicole-reference-backup-*"))
		if len(backups) != 1 {
			t.Fatalf("backups = %v, want 1 backup directory", backups)
		}
		for _, artifact := range []string{"0.before", "0.after", "1.before", "1.after", "2.before", "2.after", "manifest.json", "README.txt"} {
			if _, statErr := os.Stat(filepath.Join(backups[0], artifact)); statErr != nil {
				t.Errorf("missing recovery artifact %s: %v", artifact, statErr)
			}
		}
	})

	t.Run("single-file rename rollback restores source diskHash and forgets target", func(t *testing.T) {
		root := t.TempDir()
		mustWriteFile(t, filepath.Join(root, "a.md"), []byte("[self](a.md)\n"))
		mustWriteFile(t, filepath.Join(root, "z.md"), []byte("[a](a.md)\n"))

		workspace := openTestWorkspace(t, root)
		hashes := newDiskHashes()
		workspace.useDiskHashes(hashes)
		resolvedRoot := workspace.openRoot()

		if _, err := workspace.ReadFile("a.md"); err != nil {
			t.Fatal(err)
		}

		request := referenceRequest(t, workspace, "a.md", "b.md", []WorkspaceReferenceDocument{
			{Path: "a.md", Content: "[self](b.md)\n"},
			{Path: "z.md", Content: "[a](b.md)\n"},
		})
		_, err := workspace.renameEntryWithReferences(request, func(index int, _ string) error {
			if index == 1 {
				return errors.New("fail on z.md")
			}
			return nil
		})
		if err == nil {
			t.Fatal("expected failure")
		}
		assertNoWorkspaceTempFiles(t, resolvedRoot)
		if _, ok := hashes.lookup(filepath.Join(resolvedRoot, "b.md")); ok {
			t.Fatal("stale diskHash for b.md remained after rollback")
		}
		sum, ok := hashes.lookup(filepath.Join(resolvedRoot, "a.md"))
		if !ok || sum != hashBytesHex([]byte("[self](a.md)\n")) {
			t.Fatalf("restored diskHash for a.md = (%q, %v)", sum, ok)
		}
	})

	t.Run("target subtree temp creation failure triggers rollback and cleans pre-staged temps", func(t *testing.T) {
		if runtime.GOOS == "windows" {
			t.Skip("POSIX directory write permission test")
		}
		root := t.TempDir()
		mustWriteFile(t, filepath.Join(root, "a.md"), []byte("[x](notes/locked/x.md)\n"))
		mustWriteFile(t, filepath.Join(root, "notes", "locked", "x.md"), []byte("[a](../../a.md)\n"))
		lockedDir := filepath.Join(root, "notes", "locked")
		if err := os.Chmod(lockedDir, 0o555); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chmod(lockedDir, 0o755) })

		workspace := openTestWorkspace(t, root)
		resolvedRoot := workspace.openRoot()
		t.Cleanup(func() { _ = os.Chmod(filepath.Join(resolvedRoot, "notes", "locked"), 0o755) })

		request := referenceRequest(t, workspace, "notes", "renamed", []WorkspaceReferenceDocument{
			{Path: "a.md", Content: "[x](renamed/locked/x.md)\n"},
			{Path: "notes/locked/x.md", Content: "[a](../../a.md) updated\n"},
		})
		if _, err := workspace.RenameEntryWithReferences(request); err == nil {
			t.Fatal("expected failure creating temp file in read-only target subdirectory")
		}
		_ = os.Chmod(filepath.Join(resolvedRoot, "notes", "locked"), 0o755)
		assertNoWorkspaceTempFiles(t, resolvedRoot)
		if _, statErr := os.Stat(filepath.Join(resolvedRoot, "renamed")); !errors.Is(statErr, os.ErrNotExist) {
			t.Fatalf("renamed directory still exists: %v", statErr)
		}
		gotA, err := os.ReadFile(filepath.Join(resolvedRoot, "a.md"))
		if err != nil || string(gotA) != "[x](notes/locked/x.md)\n" {
			t.Fatalf("a.md = %q, %v", gotA, err)
		}
		gotX, err := os.ReadFile(filepath.Join(resolvedRoot, "notes", "locked", "x.md"))
		if err != nil || string(gotX) != "[a](../../a.md)\n" {
			t.Fatalf("notes/locked/x.md = %q, %v", gotX, err)
		}
	})

	t.Run("forgets stale diskHashes when completed file rollback is skipped or fails or reverse rename is blocked", func(t *testing.T) {
		root := t.TempDir()
		mustWriteFile(t, filepath.Join(root, "a.md"), []byte("[b](b.md)\n"))
		mustWriteFile(t, filepath.Join(root, "b.md"), []byte("# B\n"))
		mustWriteFile(t, filepath.Join(root, "z.md"), []byte("[b](b.md)\n"))

		workspace := openTestWorkspace(t, root)
		hashes := newDiskHashes()
		workspace.useDiskHashes(hashes)
		resolvedRoot := workspace.openRoot()

		for _, rel := range []string{"a.md", "b.md", "z.md"} {
			if _, err := workspace.ReadFile(rel); err != nil {
				t.Fatal(err)
			}
		}

		request := referenceRequest(t, workspace, "b.md", "renamed.md", []WorkspaceReferenceDocument{
			{Path: "a.md", Content: "[b](renamed.md)\n"},
			{Path: "z.md", Content: "[b](renamed.md)\n"},
		})
		_, err := workspace.renameEntryWithReferences(request, func(index int, _ string) error {
			if index == 1 {
				mustWriteFile(t, filepath.Join(resolvedRoot, "a.md"), []byte("external concurrent edit\n"))
				mustWriteFile(t, filepath.Join(resolvedRoot, "b.md"), []byte("occupying source path\n"))
				return errors.New("abort before z.md")
			}
			return nil
		})
		if err == nil {
			t.Fatal("expected failure")
		}
		for _, stale := range []string{"a.md", "b.md", "renamed.md"} {
			if sum, ok := hashes.lookup(filepath.Join(resolvedRoot, stale)); ok {
				t.Fatalf("expected stale diskHash for %s to be forgotten, got %q", stale, sum)
			}
		}

		if runtime.GOOS != "windows" {
			writeFailRoot := t.TempDir()
			mustWriteFile(t, filepath.Join(writeFailRoot, "sub", "a.md"), []byte("[b](../b.md)\n"))
			mustWriteFile(t, filepath.Join(writeFailRoot, "b.md"), []byte("# B\n"))
			mustWriteFile(t, filepath.Join(writeFailRoot, "z.md"), []byte("[b](b.md)\n"))

			wfWorkspace := openTestWorkspace(t, writeFailRoot)
			wfHashes := newDiskHashes()
			wfWorkspace.useDiskHashes(wfHashes)
			wfResolved := wfWorkspace.openRoot()
			subDir := filepath.Join(wfResolved, "sub")
			t.Cleanup(func() { _ = os.Chmod(subDir, 0o755) })

			if _, err := wfWorkspace.ReadFile("sub/a.md"); err != nil {
				t.Fatal(err)
			}
			wfReq := referenceRequest(t, wfWorkspace, "b.md", "renamed.md", []WorkspaceReferenceDocument{
				{Path: "sub/a.md", Content: "[b](../renamed.md)\n"},
				{Path: "z.md", Content: "[b](renamed.md)\n"},
			})
			_, wfErr := wfWorkspace.renameEntryWithReferences(wfReq, func(index int, _ string) error {
				if index == 1 {
					if chmodErr := os.Chmod(subDir, 0o555); chmodErr != nil {
						t.Fatal(chmodErr)
					}
					return errors.New("fail after sub/a.md replaced")
				}
				return nil
			})
			_ = os.Chmod(subDir, 0o755)
			if wfErr == nil {
				t.Fatal("expected failure")
			}
			if sum, ok := wfHashes.lookup(filepath.Join(wfResolved, "sub", "a.md")); ok {
				t.Fatalf("expected sub/a.md diskHash to be forgotten after rollback write failure, got %q", sum)
			}
		}
	})
}
