package app

import (
	"bytes"
	"fmt"
	"html"
	"image"
	"image/color"
	"math"
	"math/rand/v2"
	"os"
	"path/filepath"
	"reflect"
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

func TestPropertyWritingPreferencesCSSAndSettingsMode(t *testing.T) {
	rng := rand.New(rand.NewPCG(0xc11a, 0xc11b))
	dangerous := []string{
		`p { background: u/**/rl("https://evil.com/x"); }`,
		`p { color: expr/**/ession(1); }`,
		`p { background: image-set("a.png" 1x); }`,
		`p { background: -webkit-image-set("a.png" 1x); }`,
		`p { background: image("https://evil.com/x"); }`,
		`@import "https://evil.com/x.css";`,
		`p { content: "\75 rl(x)"; }`,
		`p { color: red; }</style><script>alert(1)</script>`,
	}
	for run := 0; run < 80; run++ {
		css := dangerous[rng.IntN(len(dangerous))]
		if rng.IntN(2) == 0 {
			css = strings.ToUpper(css)
		}
		if rng.IntN(2) == 0 {
			css = strings.ReplaceAll(css, " ", "\r")
		}
		if !isUnsafeWritingCSS(css) {
			t.Fatalf("isUnsafeWritingCSS missed payload %q", css)
		}

		kb := map[string]string{}
		for i := 0; i < 230; i++ {
			kb[fmt.Sprintf("app.cmd-%03d", i)] = fmt.Sprintf("Mod-Shift-%d", i%10)
		}
		pref := WritingPreferences{
			FontSize:     []float64{math.NaN(), math.Inf(1), -5, 0, 18, 99}[rng.IntN(6)],
			LineHeight:   []float64{math.NaN(), math.Inf(-1), 0, 1.5, 9}[rng.IntN(5)],
			ContentWidth: []float64{math.NaN(), 0, 10, 65, 200}[rng.IntN(5)],
			Keybindings:  kb,
			CustomCSS:    css,
		}
		n1 := normalizeWritingPreferences(pref)
		n2 := normalizeWritingPreferences(pref)
		if !reflect.DeepEqual(n1, n2) {
			t.Fatalf("normalizeWritingPreferences not deterministic on >200 keybindings")
		}
		if !reflect.DeepEqual(normalizeWritingPreferences(n1), n1) {
			t.Fatalf("normalizeWritingPreferences not idempotent")
		}
		if len(n1.Keybindings) != 200 {
			t.Fatalf("expected 200 keybindings, got %d", len(n1.Keybindings))
		}
		if n1.CustomCSS != "" {
			t.Fatalf("unsafe CSS survived normalization: %q", n1.CustomCSS)
		}
		if n1.FontSize < 12 || n1.FontSize > 36 || n1.LineHeight < 1.2 || n1.LineHeight > 2.4 || n1.ContentWidth < 40 || n1.ContentWidth > 100 {
			t.Fatalf("out-of-bounds typography: %+v", n1)
		}
	}

	store := newSettingsStoreIn(filepath.Join(t.TempDir(), "settings.json"))
	svc := NewSettings(store)
	for _, bad := range dangerous {
		if err := svc.SetWritingPreferences(WritingPreferences{CustomCSS: bad}); err == nil {
			t.Fatalf("SetWritingPreferences accepted unsafe CSS %q", bad)
		}
	}

	for _, badMode := range []string{`"invalid"`, `123`, `null`, `true`, `""`} {
		settingsPath := filepath.Join(t.TempDir(), "settings.json")
		raw := []byte(fmt.Sprintf(`{"theme":"dark","editorMode":%s,"sidebarWidth":320}`, badMode))
		mustWriteFile(t, settingsPath, raw)
		s, err := NewSettings(newSettingsStoreIn(settingsPath)).Get()
		if err != nil {
			t.Fatalf("load failed: %v", err)
		}
		if s.EditorMode != editorModeLive {
			t.Fatalf("editorMode for %s = %q, want live", badMode, s.EditorMode)
		}
		if s.Theme != themeDark || s.SidebarWidth != 320 {
			t.Fatalf("sibling fields mutated: %+v", s)
		}
	}
}

func TestPropertySVGDoctypePolyglotFuzz(t *testing.T) {
	rng := rand.New(rand.NewPCG(0xc301, 0xc302))
	polyglots := [][]byte{
		[]byte(`<!DOCTYPE html " ><html><body>Not SVG</body></html> " ><svg>`),
		[]byte(`<!DOCTYPE html ' ><html><body>Not SVG</body></html> ' ><svg>`),
		[]byte(`<!DOCTYPE html <!-- ><html><script>alert(1)</script><!-- --> ><svg>`),
		[]byte(`<!DOCTYPE html [ <?x ' ?> ]><html><p data-x="' ]><svg>"></p></html>`),
		[]byte(`<!DOCTYPE html [ <?x " ?> ]><html><p data-x='" ]><svg>'></p></html>`),
		[]byte(`<!DOCTYPE html [ <!ENTITY x "><html><body>Not SVG</body></html>"> ]><svg>`),
		[]byte(`<!DOCTYPEfoo><svg xmlns="http://www.w3.org/2000/svg"/>`),
		[]byte(`<?xmlfoo?><svg xmlns="http://www.w3.org/2000/svg"/>`),
	}
	for _, payload := range polyglots {
		if isSVG(payload) {
			t.Fatalf("isSVG accepted polyglot/malformed payload: %q", string(payload))
		}
	}

	boms := []string{"", "\xef\xbb\xbf"}
	xmlDecls := []string{"", `<?xml version="1.0" encoding="UTF-8"?>`, `<?XML version="1.0"?>`}
	comments := []string{"", `<!-- Don't edit "here" -->`, `<!-- multi -->`}
	doctypes := []string{
		"",
		`<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">`,
		`<!DOCTYPE svg [ <!ENTITY a "b"> <!-- ' --> <?pi ' ?> ]>`,
	}
	for i := 0; i < 120; i++ {
		valid := boms[rng.IntN(len(boms))] +
			xmlDecls[rng.IntN(len(xmlDecls))] + "\n" +
			comments[rng.IntN(len(comments))] + "\n" +
			doctypes[rng.IntN(len(doctypes))] + "\n" +
			`<svg xmlns="http://www.w3.org/2000/svg"></svg>`
		if !isSVG([]byte(valid)) {
			t.Fatalf("isSVG rejected valid SVG prologue: %q", valid)
		}
		randomBytes := make([]byte, rng.IntN(128))
		for j := range randomBytes {
			randomBytes[j] = byte(rng.IntN(256))
		}
		_ = isSVG(randomBytes)
	}
}

func TestPropertyRecoverySymlinkAndReadImageBounds(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("symlink creation requires privileges on Windows")
	}
	rootRaw := t.TempDir()
	root, err := filepath.EvalSymlinks(rootRaw)
	if err != nil {
		t.Fatal(err)
	}
	outsideRaw := t.TempDir()
	outside, err := filepath.EvalSymlinks(outsideRaw)
	if err != nil {
		t.Fatal(err)
	}
	mustWriteFile(t, filepath.Join(root, "ok.md"), []byte("ok-content"))
	if err := os.MkdirAll(filepath.Join(root, "real"), 0o755); err != nil {
		t.Fatal(err)
	}
	mustWriteFile(t, filepath.Join(root, ".git", "config"), []byte("git-secret"))
	mustWriteFile(t, filepath.Join(root, ".env"), []byte("API_KEY=secret"))
	mustWriteFile(t, filepath.Join(root, "secrets.pem"), []byte("PRIVATE KEY"))
	mustWriteFile(t, filepath.Join(root, ".hidden", "secret.md"), []byte("hidden-secret"))
	mustWriteFile(t, filepath.Join(outside, "ext.md"), []byte("outside-secret"))
	if err := os.Symlink(".hidden", filepath.Join(root, "notes")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(".hidden/nonexistent", filepath.Join(root, "dangling")); err != nil {
		t.Fatal(err)
	}

	rec := NewRecovery(nil, nil, newDiskHashes())
	if diskText, state, restorable, reason := rec.workspaceDiskState(storedRecovery{
		Kind: recoveryKindWorkspace,
		Root: root,
		Path: "ok.md",
	}, root); !restorable || diskText != "ok-content" || state != recoveryStateChanged || reason != "" {
		t.Fatalf("positive control ok.md failed: text=%q state=%q restorable=%v reason=%q", diskText, state, restorable, reason)
	}
	if diskText, state, restorable, reason := rec.workspaceDiskState(storedRecovery{
		Kind: recoveryKindWorkspace,
		Root: root,
		Path: "real/missing.md",
	}, root); !restorable || diskText != "" || state != recoveryStateMissing || reason != "" {
		t.Fatalf("positive control real/missing.md failed: text=%q state=%q restorable=%v reason=%q", diskText, state, restorable, reason)
	}
	targets := []string{".git/config", ".env", "secrets.pem", filepath.Join(outside, "ext.md")}
	for i, target := range targets {
		linkName := fmt.Sprintf("sym-%d.md", i)
		if err := os.Symlink(target, filepath.Join(root, linkName)); err != nil {
			t.Fatal(err)
		}
		diskText, _, restorable, _ := rec.workspaceDiskState(storedRecovery{
			Kind: recoveryKindWorkspace,
			Root: root,
			Path: linkName,
		}, root)
		if restorable || diskText != "" {
			t.Fatalf("C2 violated: workspaceDiskState read symlink %s -> %s: restorable=%v text=%q", linkName, target, restorable, diskText)
		}
	}
	for _, nested := range []string{
		"notes/secret.md",
		"notes/missing.md",
		"notes/sub/missing.md",
		"dangling/missing.md",
		"dangling/sub/missing.md",
	} {
		diskText, _, restorable, _ := rec.workspaceDiskState(storedRecovery{
			Kind: recoveryKindWorkspace,
			Root: root,
			Path: nested,
		}, root)
		if restorable || diskText != "" {
			t.Fatalf("intermediate dir symlink bypass for %s: restorable=%v text=%q", nested, restorable, diskText)
		}
	}

	imgDir := t.TempDir()
	validPNG := []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n', 0, 0, 0, 0}
	pngPath := filepath.Join(imgDir, "ok.png")
	mustWriteFile(t, pngPath, validPNG)
	got, err := readImageFile(pngPath, ".png")
	if err != nil || !bytes.Equal(got, validPNG) {
		t.Fatalf("readImageFile valid PNG failed: err=%v len=%d", err, len(got))
	}
	symPNG := filepath.Join(imgDir, "sym.png")
	if err := os.Symlink(pngPath, symPNG); err != nil {
		t.Fatal(err)
	}
	if _, err := readImageFile(symPNG, ".png"); err == nil {
		t.Fatalf("readImageFile accepted symlink")
	}
	if _, err := readImageFile(imgDir, ".png"); err == nil {
		t.Fatalf("readImageFile accepted directory")
	}
	fakePNG := filepath.Join(imgDir, "fake.png")
	mustWriteFile(t, fakePNG, []byte("<html>not an image</html>"))
	if _, err := readImageFile(fakePNG, ".png"); err == nil {
		t.Fatalf("readImageFile accepted HTML disguised as PNG")
	}
}

func TestPropertySanitizeStoredTabsFuzz(t *testing.T) {
	rng := rand.New(rand.NewPCG(0x1093, 0x1094))
	paths := []string{"a.md", "notes/b.md", "../escape.md", "/abs.md", "img.png", "a.md", ""}
	offsets := []float64{-100, -0.1, 0, 12.5, math.NaN(), math.Inf(1), math.Inf(-1), 999.25}
	kinds := []string{tabKindMarkdown, tabKindPreview, "bogus", ""}
	for run := 0; run < 150; run++ {
		n := rng.IntN(12)
		in := make([]StoredTab, n)
		for i := 0; i < n; i++ {
			in[i] = StoredTab{
				Kind:            kinds[rng.IntN(len(kinds))],
				Path:            paths[rng.IntN(len(paths))],
				ScrollTopLine:   rng.IntN(50) - 5,
				ScrollTopOffset: offsets[rng.IntN(len(offsets))],
				Size:            int64(rng.IntN(1000) - 200),
			}
		}
		s1 := sanitizeStoredTabs(in, paths[rng.IntN(len(paths))], nil)
		s2 := sanitizeStoredTabs(s1.Tabs, s1.Active, nil)
		if !reflect.DeepEqual(s1.Tabs, s2.Tabs) {
			t.Fatalf("sanitizeStoredTabs not idempotent: %+v vs %+v", s1.Tabs, s2.Tabs)
		}
		seen := map[string]bool{}
		for _, tab := range s1.Tabs {
			key := tab.Kind + "\x00" + tab.Path
			if seen[key] {
				t.Fatalf("duplicate tab %q in %+v", key, s1.Tabs)
			}
			seen[key] = true
			if math.IsNaN(tab.ScrollTopOffset) || math.IsInf(tab.ScrollTopOffset, 0) || tab.ScrollTopOffset < 0 {
				t.Fatalf("invalid ScrollTopOffset: %+v", tab)
			}
			if tab.Size < 0 {
				t.Fatalf("negative Size: %+v", tab)
			}
		}
	}
}

func TestPropertyAssetsCleanupDifferentialOracle(t *testing.T) {
	rng := rand.New(rand.NewPCG(0x108b, 0x108c))
	exts := []string{".png", ".jpg", ".jpeg", ".webp", ".svg"}
	names := []string{"fig-1", "my photo", "a&b", "图片 2", "chart_3", "x(1)", "İstanbul", "Ångstrom", "Kelvin"}

	edgeCandidates := []UnusedImageEntry{
		{Path: "assets/photo.png", Name: "photo.png"},
		{Path: "assets/screenshot-20261229-120000.png", Name: "screenshot-20261229-120000.png"},
		{Path: "assets/a.png", Name: "a.png"},
		{Path: "assets/İstanbul.png", Name: "İstanbul.png"},
		{Path: "assets/foo.png", Name: "foo.png"},
	}
	edgeMatcher := newAssetReferenceMatcher(edgeCandidates)
	edgeDocs := []struct {
		doc  string
		want int
	}{
		{"![İstanbul](assets/photo.png)", 0},
		{"10 Å (assets/photo.png)", 0},
		{"10 Å, 20 Å, 30 Å, 40 Å, 50 Å, 60 Å (a.png)", 2},
		{"KKKK/a.png", 2},
		{"![](assets/İstanbul.png)", 3},
		{`<img src="assets/foo&percnt;2epng">`, 4},
	}
	for _, tc := range edgeDocs {
		hits := edgeMatcher.findReferenced(tc.doc)
		found := false
		for _, h := range hits {
			if h == tc.want {
				found = true
				break
			}
		}
		if !found {
			t.Fatalf("assets_cleanup edge case missed index %d in %q (got %v)", tc.want, tc.doc, hits)
		}
	}

	bruteForceReferenced := func(text string, candidates []UnusedImageEntry) map[int]bool {
		rawLower := strings.ToLower(text)
		decoded := decodePercentTolerant(unescapeCommonMarkPunctuation(html.UnescapeString(text)))
		decodedLower := strings.ToLower(decoded)
		hits := map[int]bool{}
		check := func(haystack, needle string) bool {
			offset := 0
			for {
				idx := strings.Index(haystack[offset:], needle)
				if idx < 0 {
					return false
				}
				start := offset + idx
				end := start + len(needle)
				if (start == 0 || isAssetLeftBoundary(haystack[start-1])) &&
					(end == len(haystack) || isAssetRightBoundary(haystack[end])) {
					return true
				}
				offset = start + 1
			}
		}
		for i, c := range candidates {
			lower := strings.ToLower(c.Name)
			enc := strings.ToLower(encodePathSegmentLikeJS(c.Name))
			if check(rawLower, lower) || check(rawLower, enc) || check(decodedLower, lower) {
				hits[i] = true
			}
		}
		return hits
	}

	for run := 0; run < 80; run++ {
		count := rng.IntN(10) + 3
		candidates := make([]UnusedImageEntry, count)
		for i := 0; i < count; i++ {
			name := fmt.Sprintf("%s-%d%s", names[rng.IntN(len(names))], i, exts[rng.IntN(len(exts))])
			candidates[i] = UnusedImageEntry{Path: "assets/" + name, Name: name}
		}
		matcher := newAssetReferenceMatcher(candidates)
		var doc strings.Builder
		doc.WriteString("Prose with 42% & a \\ b && c > d.\n")
		for i, c := range candidates {
			if rng.IntN(2) == 0 {
				continue
			}
			switch rng.IntN(4) {
			case 0:
				fmt.Fprintf(&doc, "![alt](assets/%s)\n", c.Name)
			case 1:
				fmt.Fprintf(&doc, "![alt](assets/%s)\n", encodePathSegmentLikeJS(c.Name))
			case 2:
				fmt.Fprintf(&doc, `<img src="assets/%s">`, html.EscapeString(c.Name))
				doc.WriteByte('\n')
			case 3:
				escaped := strings.ReplaceAll(c.Name, ".", `\.`)
				fmt.Fprintf(&doc, "![alt](assets/%s)\n", escaped)
			}
			_ = i
		}
		text := doc.String()
		got := map[int]bool{}
		for _, idx := range matcher.findReferenced(text) {
			got[idx] = true
		}
		want := bruteForceReferenced(text, candidates)
		for idx := range want {
			if !got[idx] {
				t.Fatalf("run %d: fast matcher missed referenced asset %q in:\n%s", run, candidates[idx].Name, text)
			}
		}
	}
}
