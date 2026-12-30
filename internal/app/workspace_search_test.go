package app

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"testing"
)

func collectSearch(t *testing.T, ws *Workspace, req SearchRequest) ([]SearchPart, error) {
	t.Helper()
	if req.Generation == 0 {
		req.Generation = ws.openGeneration()
	}
	var parts []SearchPart
	err := ws.search(context.Background(), req, func(part SearchPart) error {
		parts = append(parts, part)
		return nil
	})
	return parts, err
}

func runSearch(t *testing.T, ws *Workspace, req SearchRequest) []SearchPart {
	t.Helper()
	return must2(collectSearch(t, ws, req))(t)
}

func searchFiles(t *testing.T, files map[string]string, req SearchRequest) []SearchPart {
	t.Helper()
	ws, _, _ := newTestWorkspace(t, files)
	return runSearch(t, ws, req)
}

func searchLineParts(parts []SearchPart) []SearchPart {
	var lines []SearchPart
	for _, part := range parts {
		if part.Type == "line" {
			lines = append(lines, part)
		}
	}
	return lines
}

func searchDone(t *testing.T, parts []SearchPart) SearchPart {
	t.Helper()
	for _, part := range parts {
		if part.Type == "done" {
			return part
		}
	}
	t.Fatalf("no done part in %#v", parts)
	return SearchPart{}
}

func mustFingerprint(t *testing.T, text string) string {
	t.Helper()
	return must2(searchSignature(text, func() bool { return false }))(t)
}

func TestSearchFingerprintVectors(t *testing.T) {
	for _, tc := range []struct{ text, want string }{
		{"", "cbf29ce484222325cbf29ce484222325"},
		{"a", "089be207b544f1e408326707b4eb37da"},
		{"中文😀foo", "5a605c943172cfd3bb1279579d8c64c7"},
		{"foo\nbar", "5b2c62f6f41bccb8e58535308d138ac6"},
	} {
		requireEqual(t, mustFingerprint(t, tc.text), tc.want)
	}
}

func TestSearchScopesRegularMarkdownFiles(t *testing.T) {
	files := map[string]string{}
	for _, name := range []string{
		"a.md", "B.MD", ".draft.md", "notes/c.md",
		".hidden/d.md", "node_modules/e.md", "notes/node_modules/f.md", "image.png",
	} {
		files[name] = "needle " + name
	}
	ws, root, _ := newTestWorkspace(t, files)
	outside := realTempDir(t)
	mustWriteText(t, filepath.Join(outside, "outside.md"), "needle outside")
	if os.Symlink(filepath.Join(outside, "outside.md"), filepath.Join(root, "link.md")) == nil {
		_ = os.Symlink(outside, filepath.Join(root, "linkdir"))
		_ = os.Symlink(filepath.Join(".hidden", "d.md"), filepath.Join(root, "hidden-link.md"))
	}

	parts := runSearch(t, ws, SearchRequest{Query: "needle"})
	var paths []string
	for _, line := range searchLineParts(parts) {
		paths = append(paths, line.Path)
	}
	sort.Strings(paths)
	requireDeepEqual(t, paths, []string{".draft.md", "B.MD", "a.md", "notes/c.md"})
	done := searchDone(t, parts)
	requireTrue(t, done.FileCount == 4 && done.MatchCount == 4 && !done.Truncated, "done = %#v", done)
}

func TestSearchLiteralCaseAndRegex(t *testing.T) {
	ws, _, _ := newTestWorkspace(t, map[string]string{"note.md": "Alpha alpha .* a.b\n"})
	for _, tc := range []struct {
		name string
		req  SearchRequest
		cols []int
		fp   string
	}{
		{"caseInsensitive", SearchRequest{Query: "alpha"}, []int{0, 6}, ""},
		{"caseSensitive", SearchRequest{Query: "alpha", CaseSensitive: true}, []int{6}, ""},
		{"literalDot", SearchRequest{Query: "."}, []int{12, 16}, ""},
		{"regex", SearchRequest{Query: `a\.b`, Regex: true}, []int{15}, "a.b"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			matches := searchLineParts(runSearch(t, ws, tc.req))[0].Matches
			requireEqual(t, len(matches), len(tc.cols))
			for i, col := range tc.cols {
				requireEqual(t, matches[i].Column, col)
			}
			if tc.fp != "" {
				requireEqual(t, matches[0].Fingerprint, mustFingerprint(t, tc.fp))
			}
		})
	}

	_, err := collectSearch(t, ws, SearchRequest{Query: "(?=lookahead)", Regex: true})
	requireErrContains(t, err, "invalid search pattern")
}

func TestSearchUTF16NewlinesCrossLineEmptyAndAnchors(t *testing.T) {
	t.Run("utf16AndNewlines", func(t *testing.T) {
		lines := searchLineParts(searchFiles(t, map[string]string{"note.md": "中文😀foo\r\n第二行 foo😀\r\n"}, SearchRequest{Query: "foo"}))
		requireEqual(t, len(lines), 2)
		for i, wantText := range []string{"中文😀foo", "第二行 foo😀"} {
			requireTrue(t, lines[i].Line == i+1 && lines[i].Text == wantText && lines[i].LineFingerprint == mustFingerprint(t, wantText), "line[%d] = %#v", i, lines[i])
			m := lines[i].Matches[0]
			requireTrue(t, m.Column == 4 && m.Length == 3 && m.Fingerprint == mustFingerprint(t, "foo") && m.HighlightStart == 4 && m.HighlightEnd == 7, "match[%d] = %#v", i, m)
		}

		crLines := searchLineParts(searchFiles(t, map[string]string{"note.md": "a\rb\r"}, SearchRequest{Query: "b"}))
		requireTrue(t, len(crLines) == 1 && crLines[0].Line == 2 && crLines[0].Matches[0].Column == 0, "cr = %#v", crLines)
	})

	t.Run("crossLineZeroWidthAndAnchors", func(t *testing.T) {
		cross := searchFiles(t, map[string]string{"note.md": "foo\nbar"}, SearchRequest{Query: `foo\nbar`, Regex: true})
		lines := searchLineParts(cross)
		requireTrue(t, len(lines) == 1 && lines[0].Line == 1 && lines[0].Text == "foo" && lines[0].LineFingerprint == mustFingerprint(t, "foo"), "lines = %#v", lines)
		m := lines[0].Matches[0]
		requireTrue(t, m.Column == 0 && m.Length == 7 && m.Fingerprint == mustFingerprint(t, "foo\nbar") &&
			m.EndLine == 2 && m.EndLineFingerprint == mustFingerprint(t, "bar") &&
			m.StartsAtDocumentStart && m.StartsAtLineStart && m.EndsAtDocumentEnd && m.EndsAtLineEnd &&
			m.HighlightStart == 0 && m.HighlightEnd == 3, "m = %#v", m)
		done := searchDone(t, cross)
		requireTrue(t, done.MatchCount == 1 && done.FileCount == 1, "done = %#v", done)

		zero := searchFiles(t, map[string]string{"note.md": "a\nb"}, SearchRequest{Query: "(?m)^", Regex: true})
		zLines := searchLineParts(zero)
		requireTrue(t, len(zLines) == 2 && zLines[0].Matches[0].Column == 0 && zLines[1].Matches[0].Column == 0 &&
			zLines[0].Matches[0].Length == 0 && zLines[0].Matches[0].Fingerprint == mustFingerprint(t, "") &&
			searchDone(t, zero).MatchCount == 2, "zero = %#v", zero)

		repeat := searchFiles(t, map[string]string{"note.md": "bbb"}, SearchRequest{Query: "a*", Regex: true})
		requireEqual(t, searchDone(t, repeat).MatchCount, 4)

		anchor := searchLineParts(searchFiles(t, map[string]string{"note.md": "foo"}, SearchRequest{Query: `foo$`, Regex: true}))[0].Matches[0]
		requireTrue(t, anchor.StartsAtDocumentStart && anchor.StartsAtLineStart && anchor.EndsAtDocumentEnd && anchor.EndsAtLineEnd &&
			anchor.EndLine == 1 && anchor.EndLineFingerprint == mustFingerprint(t, "foo"), "anchor = %#v", anchor)
	})

	t.Run("longSnippetBounds", func(t *testing.T) {
		line := strings.Repeat("a", 1500) + "needle" + strings.Repeat("b", 1500)
		res := searchLineParts(searchFiles(t, map[string]string{"note.md": line}, SearchRequest{Query: "needle"}))[0]
		requireTrue(t, res.PrefixTruncated && res.SuffixTruncated, "flags = %#v", res)
		units := must2(utf16LengthChecked(res.Text, func() bool { return false }))(t)
		requireTrue(t, units <= searchSnippetLimit+2, "units = %d", units)
		m := res.Matches[0]
		requireTrue(t, m.Column == 1500 && m.Length == 6 && m.Fingerprint == mustFingerprint(t, "needle") &&
			res.LineFingerprint == mustFingerprint(t, line) && m.HighlightStart >= 0 && m.HighlightEnd-m.HighlightStart == 6, "m = %#v", m)
	})
}

func TestSearchLimitsStreamingAndBatchTrimming(t *testing.T) {
	ws, root, _ := newTestWorkspace(t, map[string]string{"note.md": strings.Repeat("x ", 1000)})
	exact := runSearch(t, ws, SearchRequest{Query: "x"})
	exactDone := searchDone(t, exact)
	requireTrue(t, exactDone.MatchCount == 1000 && !exactDone.Truncated && len(searchLineParts(exact)[0].Matches) == 1000, "exact = %#v", exactDone)

	mustWriteText(t, filepath.Join(root, "note.md"), strings.Repeat("x ", 1000)+"x")
	over := runSearch(t, ws, SearchRequest{Query: "x"})
	overDone := searchDone(t, over)
	requireTrue(t, overDone.MatchCount == 1000 && overDone.Truncated && len(searchLineParts(over)[0].Matches) == 1000, "over = %#v", overDone)

	stream := searchFiles(t, map[string]string{"a.md": "needle a", "b.md": "needle b"}, SearchRequest{Query: "needle"})
	requireTrue(t, len(stream) == 3 && stream[0].Type == "line" && stream[0].Path == "a.md" &&
		stream[1].Type == "line" && stream[1].Path == "b.md" && stream[2].Type == "done", "stream = %#v", stream)

	bLine1 := "x x x x x"
	batch := searchFiles(t, map[string]string{
		"a.md": strings.Repeat("x ", 997) + "\n",
		"b.md": bLine1 + "\nx x\n",
		"c.md": "x x x\n",
	}, SearchRequest{Query: "x"})
	done := searchDone(t, batch)
	requireTrue(t, done.FileCount == 2 && done.MatchCount == 1000 && done.Truncated, "done = %#v", done)
	lines := searchLineParts(batch)
	requireTrue(t, len(lines) == 2 && lines[1].Path == "b.md" && lines[1].Line == 1 &&
		len(lines[1].Matches) == 3 && lines[1].LineFingerprint == mustFingerprint(t, bLine1), "lines = %#v", lines)
}

func TestSearchInterruptionsAndGuards(t *testing.T) {
	t.Run("stopsWhenCanceled", func(t *testing.T) {
		ws, _, gen := newTestWorkspace(t, map[string]string{"a.md": "needle a", "b.md": "needle b"})
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		var parts []SearchPart
		requireNoErr(t, ws.search(ctx, SearchRequest{Generation: gen, Query: "needle"}, func(p SearchPart) error {
			parts = append(parts, p)
			cancel()
			return nil
		}))
		requireTrue(t, len(parts) == 1 && parts[0].Type == "line", "parts = %#v", parts)
	})

	t.Run("stopsWhenWorkspaceChangesAcrossFilesAndSameFile", func(t *testing.T) {
		for _, files := range []map[string]string{
			{"a.md": "needle a", "b.md": "needle b"},
			{"a.md": "needle\nneedle\n"},
		} {
			ws, root, gen := newTestWorkspace(t, files)
			var parts []SearchPart
			requireNoErr(t, ws.search(context.Background(), SearchRequest{Generation: gen, Query: "needle"}, func(p SearchPart) error {
				parts = append(parts, p)
				ws.state.replace(root)
				return nil
			}))
			requireTrue(t, len(parts) == 1 && parts[0].Type == "line" && parts[0].Line == 1, "parts = %#v", parts)
		}
	})

	t.Run("returnsEmitError", func(t *testing.T) {
		ws, _, gen := newTestWorkspace(t, map[string]string{"a.md": "needle"})
		sentinel := errors.New("page went away")
		err := ws.search(context.Background(), SearchRequest{Generation: gen, Query: "needle"}, func(SearchPart) error { return sentinel })
		requireErrIs(t, err, sentinel)
	})

	t.Run("checksCancellationDuringNonMarkdownWalk", func(t *testing.T) {
		root := t.TempDir()
		for i := range 200 {
			mustWriteText(t, filepath.Join(root, "plain", fmt.Sprintf("%d.txt", i)), "x")
		}
		rootFS := must2(os.OpenRoot(root))(t)
		defer rootFS.Close()
		calls := 0
		var parts []SearchPart
		requireNoErr(t, searchRootMatched(rootFS, &searchMatcher{re: regexp.MustCompile("x")}, func(p SearchPart) error {
			parts = append(parts, p)
			return nil
		}, func() bool {
			calls++
			return calls >= 10
		}))
		requireTrue(t, calls == 10 && len(parts) == 0, "calls=%d parts=%#v", calls, parts)
	})

	t.Run("workspaceGenerationSizeAndPermissionGuards", func(t *testing.T) {
		_, err := collectSearch(t, NewWorkspace(), SearchRequest{Query: "x", Generation: 1})
		requireErrIs(t, err, errNoWorkspace)

		ws, root, gen := newTestWorkspace(t, map[string]string{"a.md": "x"})
		_, err = collectSearch(t, ws, SearchRequest{Query: "x", Generation: gen + 1})
		requireErrIs(t, err, errWorkspaceChange)

		f := must2(os.Create(filepath.Join(root, "oversized.md")))(t)
		requireNoErr(t, f.Truncate(searchMaxFileBytes+1))
		requireNoErr(t, f.Close())
		_, err = collectSearch(t, ws, SearchRequest{Query: "x"})
		requireErrIs(t, err, errFileReadLimit)

		if runtime.GOOS != "windows" && os.Geteuid() != 0 {
			permWS, permRoot, _ := newTestWorkspace(t, map[string]string{"note.md": "needle"})
			notePath := filepath.Join(permRoot, "note.md")
			mustChmod(t, notePath, 0)
			t.Cleanup(func() { _ = os.Chmod(notePath, 0o644) })
			_, err := collectSearch(t, permWS, SearchRequest{Query: "needle"})
			requireErrIs(t, err, os.ErrPermission)
		}
	})

	t.Run("rejectsReplacementLinks", func(t *testing.T) {
		skipOnWindows(t)
		root := realTempDir(t)
		mustWriteFiles(t, root, map[string]string{
			".hidden/secret.md": "secret",
			".hidden/d.md":      "hidden",
			"b.md":              "public",
			"notes/c.md":        "visible",
			"folder.md/":        "",
		})
		rootFS := must2(os.OpenRoot(root))(t)
		defer rootFS.Close()

		neverStop := func() bool { return false }
		requireEqual(t, string(must2(readRegularFile(rootFS, "b.md", 0, neverStop))(t)), "public")

		mustRemove(t, filepath.Join(root, "b.md"))
		mustSymlink(t, filepath.Join(".hidden", "secret.md"), filepath.Join(root, "b.md"))
		mustRemoveAll(t, filepath.Join(root, "notes"))
		mustSymlink(t, ".hidden", filepath.Join(root, "notes"))

		for _, rel := range []string{"b.md", "notes/c.md", "folder.md"} {
			data, err := readRegularFile(rootFS, rel, 0, neverStop)
			requireErrIs(t, err, errSearchSkip)
			requireTrue(t, data == nil, "data for %s = %q", rel, data)
		}
	})

	t.Run("cachesVerifiedAncestorDirsAndTrimsParallelBatchesInPathOrder", func(t *testing.T) {
		files := make(map[string]string, 140)
		for i := range 140 {
			rel := fmt.Sprintf("a/b/c/file-%03d.md", i)
			files[rel] = strings.Repeat("needle line\n", 9)
		}
		ws, root, _ := newTestWorkspace(t, files)

		rootFS := must2(os.OpenRoot(root))(t)
		defer rootFS.Close()
		cache := newVerifiedDirCache(rootFS)
		defer cache.close()
		dir1, rel1, err1 := cache.openDir("a/b/c", nil)
		requireNoErr(t, err1)
		requireTrue(t, rel1 == nil && dir1 != nil, "expected cached dir handle")
		dir2, rel2, err2 := cache.openDir("a/b/c", nil)
		requireNoErr(t, err2)
		requireTrue(t, rel2 == nil && dir1 == dir2, "expected identical cached *os.Root")

		tinyCache := newVerifiedDirCache(rootFS)
		tinyCache.limit = 0
		defer tinyCache.close()
		overDir, overRel, overErr := tinyCache.openDir("a/b/c", nil)
		requireNoErr(t, overErr)
		requireTrue(t, overDir != nil && overRel != nil, "expected overflow uncached handle with release func")
		overRel()
		_, badRel, badErr := tinyCache.openDir("a/b/missing", nil)
		requireErr(t, badErr)
		requireTrue(t, badRel == nil, "expected nil release on error")

		parts := runSearch(t, ws, SearchRequest{Query: "needle"})
		done := searchDone(t, parts)
		requireTrue(t, done.MatchCount == 1000 && done.Truncated, "done = %#v", done)
		lines := searchLineParts(parts)
		for i := 1; i < len(lines); i++ {
			requireTrue(t, lines[i-1].Path <= lines[i].Path, "out-of-order paths: %s > %s", lines[i-1].Path, lines[i].Path)
		}
	})
}
