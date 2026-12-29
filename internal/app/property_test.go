package app

import (
	"bytes"
	"image"
	"image/color"
	"math"
	"math/rand/v2"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestPropertyAtomicWriteRejectsNonRegularWithoutWindowStateLeak(t *testing.T) {
	rng := rand.New(rand.NewPCG(0x56a1, 0x56b2))
	dir := t.TempDir()
	for i := 0; i < 40; i++ {
		sub := filepath.Join(dir, "dir-"+string(rune('a'+(i%26))))
		_ = os.MkdirAll(sub, 0o755)
		payload := make([]byte, rng.IntN(256))
		for j := range payload {
			payload[j] = byte(rng.IntN(256))
		}
		err := writeFileAtomicAbs(sub, payload)
		if err == nil {
			t.Fatalf("expected error writing to directory %q", sub)
		}
		if strings.Contains(err.Error(), "window state:") {
			t.Fatalf("unexpected leaked prefix in error: %v", err)
		}

		reg := filepath.Join(dir, "reg-"+string(rune('a'+(i%26)))+".bin")
		if err := writeFileAtomicAbs(reg, payload); err != nil {
			t.Fatalf("atomic write regular failed: %v", err)
		}
		got, err := os.ReadFile(reg)
		if err != nil || !bytes.Equal(got, payload) {
			t.Fatalf("round-trip mismatch at run %d", i)
		}
	}
}

func TestPropertyRemoveRecentFolderAlgebraicInvariants(t *testing.T) {
	rng := rand.New(rand.NewPCG(0x56c3, 0x56d4))
	base := t.TempDir()
	store := newSettingsStoreIn(filepath.Join(base, "settings.json"))
	svc := NewSettings(store)

	folders := make([]string, 6)
	for i := range folders {
		folders[i] = filepath.Join(base, "ws-"+string(rune('a'+i)))
		if err := os.MkdirAll(folders[i], 0o755); err != nil {
			t.Fatal(err)
		}
	}

	for run := 0; run < 25; run++ {
		if err := svc.SetEditorMode("immersive"); err != nil {
			t.Fatal(err)
		}
		for _, f := range folders {
			if rng.IntN(2) == 0 {
				if err := store.recordRecentFolder(f); err != nil {
					t.Fatal(err)
				}
			}
		}
		before, err := svc.Get()
		if err != nil {
			t.Fatal(err)
		}
		target := folders[rng.IntN(len(folders))]
		if err := svc.RemoveRecentFolder(target); err != nil {
			t.Fatal(err)
		}
		after1, err := svc.Get()
		if err != nil {
			t.Fatal(err)
		}
		for _, item := range after1.RecentFolders {
			if item == target {
				t.Fatalf("target %q still present after removal", target)
			}
		}
		if err := svc.RemoveRecentFolder(target); err != nil {
			t.Fatal(err)
		}
		after2, err := svc.Get()
		if err != nil {
			t.Fatal(err)
		}
		if len(after1.RecentFolders) != len(after2.RecentFolders) {
			t.Fatalf("RemoveRecentFolder not idempotent: %v vs %v", after1.RecentFolders, after2.RecentFolders)
		}
		if after2.EditorMode != before.EditorMode {
			t.Fatalf("RemoveRecentFolder mutated EditorMode: %q -> %q", before.EditorMode, after2.EditorMode)
		}
	}
}

func TestPropertySingleFileReleaseClearsGrantsAndHashes(t *testing.T) {
	rng := rand.New(rand.NewPCG(0x85e5, 0x85f6))
	dir := t.TempDir()
	for run := 0; run < 30; run++ {
		hashes := newDiskHashes()
		svc := NewSingleFileService()
		svc.useDiskHashes(hashes)
		filePath := filepath.Join(dir, "note-"+string(rune('a'+(run%26)))+".md")
		content := strings.Repeat("line\n", rng.IntN(10)+1)
		if err := os.WriteFile(filePath, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
		offerID := svc.offer(filePath)
		if _, err := svc.AcceptSingleFile(filePath, offerID); err != nil {
			t.Fatal(err)
		}
		if _, err := svc.ReadSingleFile(filePath); err != nil {
			t.Fatal(err)
		}
		svc.ReleaseSingleFile(filePath)
		if _, err := svc.ReadSingleFile(filePath); err == nil {
			t.Fatalf("expected fail-closed after ReleaseSingleFile")
		}
		resolved, _ := filepath.EvalSymlinks(filePath)
		if _, ok := hashes.lookup(filePath); ok {
			t.Fatalf("diskHashes leaked entry for released single file %q", filePath)
		}
		if resolved != "" {
			if _, ok := hashes.lookup(resolved); ok {
				t.Fatalf("diskHashes leaked resolved entry for released single file %q", resolved)
			}
		}
	}
}

func TestPropertySearchMatcherAndSnippetInvariants(t *testing.T) {
	rng := rand.New(rand.NewPCG(0x64a1, 0x64b2))
	tokens := []string{"alpha", "ALPHA", "Beta", "kelvin", "Kelvin", "ſmall", "中文", "😀", "\n", "\r\n", "\r", " ", "needle"}
	queries := []string{"alpha", "beta", "kelvin", "small", "中文", "😀", "needle", "ALPHA"}

	for run := 0; run < 150; run++ {
		var sb strings.Builder
		n := rng.IntN(30) + 1
		for i := 0; i < n; i++ {
			sb.WriteString(tokens[rng.IntN(len(tokens))])
		}
		raw := sb.String()
		normalized := normalizeNewlines(raw)
		q := queries[rng.IntN(len(queries))]
		caseSensitive := rng.IntN(2) == 0

		matcher, err := compileSearchMatcher(SearchRequest{
			Query:         q,
			CaseSensitive: caseSensitive,
		})
		if err != nil {
			t.Fatal(err)
		}
		pattern := regexp.QuoteMeta(q)
		if !caseSensitive {
			pattern = "(?i)" + pattern
		}
		oracle := regexp.MustCompile(pattern)

		wantHas := oracle.FindStringIndex(normalized) != nil
		if gotHas := matcher.hasMatch(normalized); gotHas != wantHas {
			t.Fatalf("run %d: hasMatch=%v want=%v q=%q cs=%v text=%q", run, gotHas, wantHas, q, caseSensitive, normalized)
		}
		if wantHas && !matcher.mayMatchBytes([]byte(raw)) {
			t.Fatalf("run %d: mayMatchBytes false negative for q=%q cs=%v raw=%q", run, q, caseSensitive, raw)
		}

		gotAll := matcher.findAll(normalized, 1000)
		wantAll := oracle.FindAllStringIndex(normalized, 1000)
		if len(gotAll) != len(wantAll) {
			t.Fatalf("run %d: findAll len=%d want=%d q=%q cs=%v", run, len(gotAll), len(wantAll), q, caseSensitive)
		}
		for i := range gotAll {
			if gotAll[i][0] != wantAll[i][0] || gotAll[i][1] != wantAll[i][1] {
				t.Fatalf("run %d: match[%d]=%v want=%v", run, i, gotAll[i], wantAll[i])
			}
		}

		line := strings.Split(normalized, "\n")[0]
		if len(line) > 0 {
			start := rng.IntN(len(line))
			for start > 0 && !utf8.RuneStart(line[start]) {
				start--
			}
			win, startCol, endCol, _, _, err := snippetWindow(line, start, func() bool { return false })
			if err != nil {
				t.Fatalf("run %d: snippetWindow err: %v", run, err)
			}
			if !utf8.ValidString(win) {
				t.Fatalf("run %d: snippetWindow produced invalid UTF-8", run)
			}
			winLen, err := utf16LengthChecked(win, func() bool { return false })
			if err != nil {
				t.Fatal(err)
			}
			if startCol < 0 || endCol < startCol || endCol-startCol != winLen {
				t.Fatalf("run %d: snippetWindow cols mismatch: [%d,%d] utf16Len=%d", run, startCol, endCol, winLen)
			}
		}
	}
}

func TestPropertyCaseOnlyRenameOnCaseInsensitiveFS(t *testing.T) {
	root := t.TempDir()
	orig := filepath.Join(root, "Notes.md")
	if err := os.WriteFile(orig, []byte("# Hello\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	probeInfo, probeErr := os.Lstat(filepath.Join(root, "notes.md"))
	caseInsensitive := probeErr == nil && probeInfo != nil
	if !caseInsensitive && runtime.GOOS == "linux" {
		t.Skip("case-sensitive filesystem")
	}

	ws := NewWorkspace()
	folder, err := ws.open(root)
	if err != nil {
		t.Fatal(err)
	}
	renamed, err := ws.RenameEntry("Notes.md", "notes.md", folder.Generation)
	if err != nil {
		t.Fatalf("case-only RenameEntry failed: %v", err)
	}
	if renamed != "notes.md" {
		t.Fatalf("got %q want notes.md", renamed)
	}

	snap, err := ws.ReadReferenceSnapshot(folder.Generation)
	if err != nil {
		t.Fatal(err)
	}
	res, err := ws.RenameEntryWithReferences(WorkspaceReferenceRenameRequest{
		Source:     "notes.md",
		Name:       "NOTES.md",
		Generation: folder.Generation,
		Documents:  snap.Files,
		Updates:    []WorkspaceReferenceDocument{},
	})
	if err != nil {
		t.Fatalf("case-only RenameEntryWithReferences failed: %v", err)
	}
	if res.Path != "NOTES.md" {
		t.Fatalf("got %q want NOTES.md", res.Path)
	}
}

func TestPropertySVGDoctypeTabsOffsetAndExifD4Bijection(t *testing.T) {
	if !isSVG([]byte(`<!DOCTYPE svg [ <!ENTITY a "b"> ]><svg xmlns="http://www.w3.org/2000/svg"/>`)) {
		t.Fatalf("isSVG rejected valid SVG with internal DTD subset")
	}
	if !isSVG([]byte(`<!DOCTYPE svg [ <!-- Don't edit --> ]><svg xmlns="http://www.w3.org/2000/svg"/>`)) {
		t.Fatalf("isSVG rejected valid SVG with apostrophe in DTD comment")
	}
	if isSVG([]byte(`<!DOCTYPE svg [ <!ENTITY a "b"> ]><html></html>`)) {
		t.Fatalf("isSVG accepted HTML after DTD subset")
	}
	if isSVG([]byte(`<!DOCTYPE html [ <!-- ' --> ]><html><body><h1>Not SVG</h1><p data-x=' ]><svg xmlns="http://www.w3.org/2000/svg">'></p></body></html>`)) {
		t.Fatalf("isSVG accepted HTML/SVG polyglot with DTD comment quote")
	}
	if isSVG([]byte(`<!DOCTYPEfoo><svg xmlns="http://www.w3.org/2000/svg"/>`)) {
		t.Fatalf("isSVG accepted malformed DOCTYPE without whitespace")
	}
	if isSVG([]byte(`<?xmlfoo?><svg xmlns="http://www.w3.org/2000/svg"/>`)) {
		t.Fatalf("isSVG accepted malformed XML declaration without whitespace")
	}

	sanitized := sanitizeStoredTabs([]StoredTab{
		{Kind: tabKindMarkdown, Path: "a.md", ScrollTopOffset: -10},
		{Kind: tabKindMarkdown, Path: "b.md", ScrollTopOffset: math.NaN()},
		{Kind: tabKindMarkdown, Path: "c.md", ScrollTopOffset: math.Inf(1)},
		{Kind: tabKindMarkdown, Path: "d.md", ScrollTopOffset: 12.5},
	}, "a.md", nil)
	if sanitized.Tabs[0].ScrollTopOffset != 0 || sanitized.Tabs[1].ScrollTopOffset != 0 || sanitized.Tabs[2].ScrollTopOffset != 0 || sanitized.Tabs[3].ScrollTopOffset != 12.5 {
		t.Fatalf("unexpected ScrollTopOffset sanitization: %+v", sanitized.Tabs)
	}

	rng := rand.New(rand.NewPCG(0xd401, 0xd402))
	for run := 0; run < 20; run++ {
		w := rng.IntN(9) + 2
		h := rng.IntN(9) + 2
		src := image.NewNRGBA(image.Rect(0, 0, w, h))
		origCounts := map[uint32]int{}
		for y := 0; y < h; y++ {
			for x := 0; x < w; x++ {
				v := uint32(y*w + x + 1)
				c := color.NRGBA{R: byte(v), G: byte(v >> 8), B: byte(v >> 16), A: 255}
				src.SetNRGBA(x, y, c)
				origCounts[v]++
			}
		}
		for orient := 1; orient <= 8; orient++ {
			dst := applyExifOrientation(src, orient)
			bounds := dst.Bounds()
			if orient >= 5 && orient <= 8 {
				if bounds.Dx() != h || bounds.Dy() != w {
					t.Fatalf("orientation %d expected %dx%d got %dx%d", orient, h, w, bounds.Dx(), bounds.Dy())
				}
			} else if bounds.Dx() != w || bounds.Dy() != h {
				t.Fatalf("orientation %d expected %dx%d got %dx%d", orient, w, h, bounds.Dx(), bounds.Dy())
			}
			gotCounts := map[uint32]int{}
			for y := bounds.Min.Y; y < bounds.Max.Y; y++ {
				for x := bounds.Min.X; x < bounds.Max.X; x++ {
					r, g, b, _ := dst.At(x, y).RGBA()
					v := (r >> 8) | ((g >> 8) << 8) | ((b >> 8) << 16)
					gotCounts[v]++
				}
			}
			if len(gotCounts) != len(origCounts) {
				t.Fatalf("orientation %d broke pixel bijection: %d vs %d", orient, len(gotCounts), len(origCounts))
			}
		}
	}
}
