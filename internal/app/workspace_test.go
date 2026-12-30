package app

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func assertReadWriteRejected(t *testing.T, ws *Workspace, gen int, paths ...string) {
	t.Helper()
	for _, rel := range paths {
		_, err := ws.ReadFile(rel)
		requireErr(t, err)
		requireErr(t, ws.WriteFile(rel, "changed", gen))
	}
}

func TestListFilesAndSymlinkFiltering(t *testing.T) {
	ws, _, _ := newTestWorkspace(t, map[string]string{
		"README.md":                      "# README",
		"notes/daily.MD":                 "# daily",
		"notes/deep/ideas.md":            "# ideas",
		".draft.md":                      "# draft",
		".obsidian/hidden.md":            "# hidden",
		"node_modules/package/readme.md": "# pkg",
		"notes/plain.txt":                "txt",
		"notes/archive.markdown":         "markdown",
	})
	requireDeepEqual(t, must2(ws.ListFiles())(t), []string{".draft.md", "README.md", "notes/daily.MD", "notes/deep/ideas.md"})

	t.Run("skipsSymlinks", func(t *testing.T) {
		symWS, root, _ := newTestWorkspace(t, map[string]string{"real.md": "real"})
		outside := realTempDir(t)
		mustWriteText(t, filepath.Join(outside, "outside.md"), "outside")
		mustSymlink(t, filepath.Join(outside, "outside.md"), filepath.Join(root, "linked.md"))
		mustSymlink(t, outside, filepath.Join(root, "linked-dir"))
		requireDeepEqual(t, must2(symWS.ListFiles())(t), []string{"real.md"})
	})
}

func TestReadWritePreservesBytesAndAtomicity(t *testing.T) {
	ws, root, gen := newTestWorkspace(t, nil)
	for _, tc := range []struct{ name, content string }{
		{"plain", "plain"},
		{"noNL", "no trailing newline"},
		{"crlf", "crlf\r\nsecond line\r\n"},
		{"bom", "\ufeff# bom heading\n"},
		{"empty", ""},
		{"cjk", "中文\r\n结束"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			name := filepath.Join(root, "doc.md")
			mustWriteText(t, name, tc.content)
			requireEqual(t, must2(ws.ReadFile("doc.md"))(t), tc.content)
			requireNoErr(t, ws.WriteFile("doc.md", tc.content, gen))
			requireFileText(t, name, tc.content)
		})
	}

	t.Run("writeFailureLeavesOriginalWithoutTempFiles", func(t *testing.T) {
		dir := realTempDir(t)
		mustWriteText(t, filepath.Join(dir, "doc.md"), "original")
		rootFS := must2(os.OpenRoot(dir))(t)
		defer rootFS.Close()

		renameFailed := errors.New("rename failed")
		err := writeWorkspaceFileWith(rootFS, "doc.md", []byte("replacement"), 0o644, func(*os.Root, string, string) error {
			return renameFailed
		})
		requireErrIs(t, err, renameFailed)
		requireFileText(t, filepath.Join(dir, "doc.md"), "original")
		requireNoTempFiles(t, dir)
	})
}

func TestReadWritePathAndVisibilityGuards(t *testing.T) {
	outsideFile := filepath.Join(realTempDir(t), "secret.md")
	mustWriteText(t, outsideFile, "secret")

	ws, _, gen := newTestWorkspace(t, map[string]string{
		"ok.md":                          "text",
		".git/config.md":                 "text",
		"node_modules/package/readme.md": "text",
		".hidden/note.md":                "text",
		"note.txt":                       "text",
		"folder.md/":                     "",
	})

	assertReadWriteRejected(t, ws, gen,
		"../secret.md", `..\secret.md`, "/etc/passwd", "C:/Windows/win.ini", `C:\Windows\win.ini`,
		"a:b.md", "notes/../../secret.md", "", ".", "notes/", `notes\file.md`,
		outsideFile, filepath.ToSlash(outsideFile),
		".git/config.md", "node_modules/package/readme.md", ".hidden/note.md", "note.txt", "folder.md",
	)
	requireFileText(t, outsideFile, "secret")
	requireEqual(t, must2(ws.ReadFile("ok.md"))(t), "text")
	requireNoErr(t, ws.WriteFile("new.md", "new", gen))
}

func TestWorkspaceSymlinkPolicies(t *testing.T) {
	t.Run("intoIgnoredFolderRejected", func(t *testing.T) {
		ws, root, gen := newTestWorkspace(t, map[string]string{
			".hidden/note.md":            "hidden",
			"node_modules/pkg/readme.md": "dep",
		})
		mustSymlink(t, filepath.Join(root, ".hidden", "note.md"), filepath.Join(root, "hidden-link.md"))
		mustSymlink(t, filepath.Join(root, "node_modules", "pkg", "readme.md"), filepath.Join(root, "dep-link.md"))
		assertReadWriteRejected(t, ws, gen, "hidden-link.md", "dep-link.md")
	})

	t.Run("escapesRejected", func(t *testing.T) {
		ws, root, gen := newTestWorkspace(t, nil)
		outside := realTempDir(t)
		outsideFile := filepath.Join(outside, "secret.md")
		mustWriteText(t, outsideFile, "secret")
		mustSymlink(t, outsideFile, filepath.Join(root, "escape.md"))
		mustSymlink(t, outside, filepath.Join(root, "escape-dir"))

		for _, rel := range []string{"escape.md", "escape-dir/secret.md"} {
			_, err := ws.ReadFile(rel)
			requireErrIs(t, err, errPathOutside)
		}
		for _, rel := range []string{"escape.md", "escape-dir/new.md"} {
			requireErrIs(t, ws.WriteFile(rel, "changed", gen), errPathOutside)
		}
		requireFileText(t, outsideFile, "secret")
		requireNotExist(t, filepath.Join(outside, "new.md"))
	})

	t.Run("insideWorkspaceFollowedAndPreservesLink", func(t *testing.T) {
		ws, root, gen := newTestWorkspace(t, map[string]string{"real.md": "real"})
		alias := filepath.Join(root, "alias.md")
		mustSymlink(t, filepath.Join(root, "real.md"), alias)

		requireEqual(t, must2(ws.ReadFile("alias.md"))(t), "real")
		requireNoErr(t, ws.WriteFile("alias.md", "updated", gen))
		requireEqual(t, must2(ws.ReadFile("real.md"))(t), "updated")
		requireTrue(t, must2(os.Lstat(alias))(t).Mode()&os.ModeSymlink != 0, "symlink replaced")
	})

	t.Run("danglingSymlinkNotReplaced", func(t *testing.T) {
		ws, root, gen := newTestWorkspace(t, nil)
		alias := filepath.Join(root, "dangling.md")
		mustSymlink(t, "missing.md", alias)

		requireErrIs(t, ws.WriteFile("dangling.md", "changed", gen), errDanglingLink)
		requireTrue(t, must2(os.Lstat(alias))(t).Mode()&os.ModeSymlink != 0, "dangling symlink replaced")
	})
}

func TestWriteFilePermissionsAndGeneration(t *testing.T) {
	t.Run("preservesMode", func(t *testing.T) {
		skipOnWindows(t)
		ws, root, gen := newTestWorkspace(t, map[string]string{"private.md": "private"})
		name := filepath.Join(root, "private.md")
		mustChmod(t, name, 0o600)
		requireNoErr(t, ws.WriteFile("private.md", "updated", gen))
		requireUnixPerms(t, name, 0o600)
	})

	t.Run("rejectsReadOnlyTarget", func(t *testing.T) {
		ws, root, gen := newTestWorkspace(t, map[string]string{"readonly.md": "original"})
		name := filepath.Join(root, "readonly.md")
		mustChmod(t, name, 0o444)
		t.Cleanup(func() { _ = os.Chmod(name, 0o644) })
		requireErrIs(t, ws.WriteFile("readonly.md", "changed", gen), errReadOnlyFile)
		requireFileText(t, name, "original")
	})

	t.Run("rejectsStaleGeneration", func(t *testing.T) {
		ws, _, stale := newTestWorkspace(t, nil)
		second := realTempDir(t)
		must2(ws.open(second))(t)
		requireErrIs(t, ws.WriteFile("new.md", "stale", stale), errWorkspaceChange)
		requireNotExist(t, filepath.Join(second, "new.md"))
		requireNoErr(t, ws.WriteFile("new.md", "current", ws.openGeneration()))
	})
}

func TestOpenTempCleanupAndPathHelpers(t *testing.T) {
	root := realTempDir(t)
	old := []string{".nicole-0123456789abcdef.tmp", "notes/.nicole-abcdef0123456789.tmp"}
	recent := ".nicole-aaaaaaaaaaaaaaaa.tmp"
	kept := []string{
		recent, ".nicole-abc.tmp", ".nicole-0123456789abcdeZ.tmp",
		".nicole-0123456789abcdef0.tmp", ".other.tmp", ".hidden/.nicole-0123456789abcdef.tmp", "keep.md",
	}
	for _, name := range append(append([]string{}, old...), kept...) {
		mustWriteText(t, filepath.Join(root, filepath.FromSlash(name)), "temp")
	}
	stale := time.Now().Add(-tempFileCleanupAge - time.Minute)
	for _, name := range old {
		requireNoErr(t, os.Chtimes(filepath.Join(root, filepath.FromSlash(name)), stale, stale))
	}
	requireNoErr(t, os.Chtimes(filepath.Join(root, recent), time.Now(), time.Now()))

	openTestWorkspace(t, root)
	for _, name := range old {
		requireNotExist(t, filepath.Join(root, filepath.FromSlash(name)))
	}
	for _, name := range kept {
		requireExists(t, filepath.Join(root, filepath.FromSlash(name)))
	}

	for _, okName := range []string{".nicole-0123456789abcdef.tmp", ".nicole-ABCDEF0123456789.tmp"} {
		requireTrue(t, isWorkspaceTempName(okName), "want true for %q", okName)
	}
	for _, badName := range []string{
		".nicole-.tmp", ".nicole-abc.tmp", ".nicole-0123456789abcde.tmp",
		".nicole-0123456789abcdef0.tmp", ".nicole-0123456789ab.tmp", ".nicole-0123456789abcdef01.tmp",
		".nicole-0123456789abcdeZ.tmp", "nicole-0123456789abcdef.tmp", ".nicole-0123456789abcdef.tmp.bak",
	} {
		requireTrue(t, !isWorkspaceTempName(badName), "want false for %q", badName)
	}

	notesRoot := filepath.Join(t.TempDir(), "Notes")
	requireTrue(t, withinRoot(notesRoot, notesRoot) && withinRoot(notesRoot, filepath.Join(notesRoot, "notes", "a.md")), "withinRoot child")
	for _, out := range []string{
		filepath.Join(filepath.Dir(notesRoot), "notes-backup", "a.md"),
		filepath.Join(filepath.Dir(notesRoot), "Notes-backup", "a.md"),
		filepath.Join(filepath.Dir(notesRoot), "NOTES-backup", "a.md"),
		filepath.Dir(notesRoot),
	} {
		requireTrue(t, !withinRoot(notesRoot, out), "withinRoot accepted %q", out)
	}

	for _, rel := range []string{"a.md", "notes/a.MD", ".draft.md"} {
		requireNoErr(t, validateRelativePath(rel))
	}
	for _, rel := range []string{"", ".", "../a.md", `..\a.md`, "/a.md", `C:\a.md`, "C:/a.md", "a:b.md", "notes//a.md", "notes/"} {
		requireErr(t, validateRelativePath(rel))
	}
}

func TestOpenRejectsInvalidFolderAndKeepsCurrentWorkspace(t *testing.T) {
	ws := NewWorkspace()
	_, err := ws.open("relative/path")
	requireErr(t, err)

	file := filepath.Join(t.TempDir(), "file.md")
	mustWriteText(t, file, "x")
	_, err = ws.open(file)
	requireErr(t, err)
	_, err = ws.ListFiles()
	requireErrIs(t, err, errNoWorkspace)

	activeWS, _, _ := newTestWorkspace(t, map[string]string{"first.md": "first"})
	_, err = activeWS.open(filepath.Join(t.TempDir(), "missing"))
	requireErr(t, err)
	requireDeepEqual(t, must2(activeWS.ListFiles())(t), []string{"first.md"})
}
