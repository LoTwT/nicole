package app

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func writeSnippet(t *testing.T, root, name string, data []byte) string {
	t.Helper()
	target := filepath.Join(root, ".nicole", "snippets", filepath.FromSlash(name))
	mustWriteFile(t, target, data)
	return target
}

func listSnippets(t *testing.T, ws *Workspace) WorkspaceSnippets {
	t.Helper()
	return must2(ws.ListSnippets(ws.openGeneration()))(t)
}

func TestListSnippetsReadingMissingAndFiltering(t *testing.T) {
	ws, root, _ := newTestWorkspace(t, nil)
	empty := listSnippets(t, ws)
	requireTrue(t, len(empty.Snippets) == 0 && len(empty.Warnings) == 0, "empty = %#v", empty)
	requireNotExist(t, filepath.Join(root, ".nicole"))

	writeSnippet(t, root, "bravo.MD", []byte("\xEF\xBB\xBF第二\r\n{{cursor}}行\r"))
	writeSnippet(t, root, "alpha.md", []byte("{{date}} 第一行\n{{cursor}}"))
	writeSnippet(t, root, ".draft.md", []byte("hidden file is still a template"))
	writeSnippet(t, root, "notes.txt", []byte("ignored"))
	writeSnippet(t, root, "nested/hidden.md", []byte("nested"))

	outsideFile := filepath.Join(t.TempDir(), "outside.md")
	mustWriteText(t, outsideFile, "outside")
	linked := os.Symlink(outsideFile, filepath.Join(root, ".nicole", "snippets", "link.md")) == nil

	res := listSnippets(t, ws)
	requireDeepEqual(t, res.Snippets, []WorkspaceSnippet{
		{ID: "snippet:.draft.md", Label: ".draft", Body: "hidden file is still a template"},
		{ID: "snippet:alpha.md", Label: "alpha", Body: "{{date}} 第一行\n{{cursor}}"},
		{ID: "snippet:bravo.MD", Label: "bravo", Body: "第二\n{{cursor}}行\n"},
	})
	if linked {
		requireTrue(t, len(res.Warnings) == 1 && strings.Contains(res.Warnings[0], "link.md") && strings.Contains(res.Warnings[0], "已跳过"), "warnings = %#v", res.Warnings)
	}
	requireFileText(t, outsideFile, "outside")
}

func TestListSnippetsValidationAndSizeBounds(t *testing.T) {
	t.Run("skipsInvalidUTF8AndOversizedFiles", func(t *testing.T) {
		ws, root, _ := newTestWorkspace(t, nil)
		writeSnippet(t, root, "invalid.md", []byte{0xff, 0xfe})
		writeSnippet(t, root, "big.md", bytes.Repeat([]byte("a"), snippetMaxFileBytes+1))
		writeSnippet(t, root, "exact.md", bytes.Repeat([]byte("b"), snippetMaxFileBytes))
		writeSnippet(t, root, "small.md", []byte("ok"))

		res := listSnippets(t, ws)
		requireTrue(t, len(res.Snippets) == 2 && res.Snippets[0].Label == "exact" && res.Snippets[1].Label == "small", "snippets = %#v", res.Snippets)
		requireTrue(t, len(res.Warnings) == 2 &&
			strings.Contains(res.Warnings[0], "big.md") && strings.Contains(res.Warnings[0], "64 KiB") &&
			strings.Contains(res.Warnings[1], "invalid.md") && strings.Contains(res.Warnings[1], "UTF-8"), "warnings = %#v", res.Warnings)
	})

	for _, tc := range []struct {
		name     string
		count    int
		body     []byte
		wantLen  int
		wantWarn string
	}{
		{"exactFileLimit", snippetMaxFiles, []byte("x"), snippetMaxFiles, ""},
		{"overFileLimit", snippetMaxFiles + 1, []byte("x"), 0, "100"},
		{"exactTotalBytes", snippetMaxTotalBytes / snippetMaxFileBytes, bytes.Repeat([]byte("a"), snippetMaxFileBytes), snippetMaxTotalBytes / snippetMaxFileBytes, ""},
		{"overTotalBytes", snippetMaxTotalBytes/snippetMaxFileBytes + 1, bytes.Repeat([]byte("a"), snippetMaxFileBytes), 0, "1 MiB"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ws, root, _ := newTestWorkspace(t, nil)
			for i := range tc.count {
				writeSnippet(t, root, fmt.Sprintf("template-%03d.md", i), tc.body)
			}
			res := listSnippets(t, ws)
			requireEqual(t, len(res.Snippets), tc.wantLen)
			if tc.wantWarn == "" {
				requireEqual(t, len(res.Warnings), 0)
			} else {
				requireTrue(t, len(res.Warnings) == 1 && strings.Contains(res.Warnings[0], tc.wantWarn) && strings.Contains(res.Warnings[0], "未加载"), "warnings = %#v", res.Warnings)
			}
		})
	}
}

func TestListSnippetsDirectorySymlinksPermissionsAndCancellation(t *testing.T) {
	outside := t.TempDir()
	mustWriteText(t, filepath.Join(outside, "outside.md"), "outside")

	for _, tc := range []struct {
		name  string
		setup func(t *testing.T, root string)
	}{
		{"linkedParent", func(t *testing.T, root string) { mustSymlink(t, outside, filepath.Join(root, ".nicole")) }},
		{"linkedSnippets", func(t *testing.T, root string) {
			mustWriteText(t, filepath.Join(root, ".nicole", "keep.txt"), "x")
			mustSymlink(t, outside, filepath.Join(root, ".nicole", "snippets"))
		}},
		{"regularFileDotNicole", func(t *testing.T, root string) { mustWriteText(t, filepath.Join(root, ".nicole"), "not a dir") }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ws, root, _ := newTestWorkspace(t, nil)
			tc.setup(t, root)
			res := listSnippets(t, ws)
			requireTrue(t, len(res.Snippets) == 0 && len(res.Warnings) == 1, "res = %#v", res)
		})
	}

	t.Run("generationAndCloseGuards", func(t *testing.T) {
		_, err := NewWorkspace().ListSnippets(1)
		requireErrIs(t, err, errNoWorkspace)

		ws, root, gen := newTestWorkspace(t, nil)
		writeSnippet(t, root, "one.md", []byte("x"))
		_, err = ws.ListSnippets(gen + 1)
		requireErrIs(t, err, errWorkspaceChange)
		requireNoErr(t, ws.CloseWorkspace())
		_, err = ws.ListSnippets(gen)
		requireErrIs(t, err, errNoWorkspace)
	})

	t.Run("stopAndReadCancellation", func(t *testing.T) {
		for _, tc := range []struct {
			name    string
			stopAt  int
			prepare func(t *testing.T, root string)
		}{
			{"duringWalk", 4, func(t *testing.T, root string) {
				writeSnippet(t, root, "one.md", []byte("x"))
				writeSnippet(t, root, "two.md", []byte("y"))
			}},
			{"duringRead", 10, func(t *testing.T, root string) {
				writeSnippet(t, root, "one.md", bytes.Repeat([]byte("a"), snippetMaxFileBytes))
			}},
			{"beforeEmptyReturn", 6, func(t *testing.T, root string) {
				mustMkdirAll(t, filepath.Join(root, ".nicole", "snippets"))
			}},
		} {
			t.Run(tc.name, func(t *testing.T) {
				root := t.TempDir()
				tc.prepare(t, root)
				rootFS := must2(os.OpenRoot(root))(t)
				defer rootFS.Close()
				calls := 0
				snippets, warnings, err := listSnippetsFromRoot(rootFS, func() bool {
					calls++
					return calls >= tc.stopAt
				})
				requireErrIs(t, err, errWorkspaceChange)
				requireTrue(t, len(snippets) == 0 && len(warnings) == 0, "partial = %#v, %#v", snippets, warnings)
			})
		}
	})

	t.Run("permissionErrors", func(t *testing.T) {
		if runtime.GOOS == "windows" || os.Geteuid() == 0 {
			t.Skip("permission bits not enforced")
		}
		dirWS, dirRoot, _ := newTestWorkspace(t, nil)
		writeSnippet(t, dirRoot, "one.md", []byte("x"))
		dir := filepath.Join(dirRoot, ".nicole", "snippets")
		mustChmod(t, dir, 0)
		t.Cleanup(func() { _ = os.Chmod(dir, 0o755) })
		dirRes := listSnippets(t, dirWS)
		requireTrue(t, len(dirRes.Snippets) == 0 && len(dirRes.Warnings) == 1 && strings.Contains(dirRes.Warnings[0], "没有读取权限"), "dirRes = %#v", dirRes)

		fileWS, fileRoot, _ := newTestWorkspace(t, nil)
		blocked := writeSnippet(t, fileRoot, "blocked.md", []byte("x"))
		writeSnippet(t, fileRoot, "open.md", []byte("y"))
		mustChmod(t, blocked, 0)
		t.Cleanup(func() { _ = os.Chmod(blocked, 0o644) })
		fileRes := listSnippets(t, fileWS)
		requireTrue(t, len(fileRes.Snippets) == 1 && fileRes.Snippets[0].Label == "open" &&
			len(fileRes.Warnings) == 1 && strings.Contains(fileRes.Warnings[0], "blocked.md"), "fileRes = %#v", fileRes)
	})
}
