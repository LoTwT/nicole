package app

import (
	"errors"
	"fmt"
	"html"
	"image"
	"image/color"
	"math"
	"math/rand/v2"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/egoist/mygo"
	"golang.org/x/text/unicode/norm"
)

func TestPropertyAtomicWriteRejectsNonRegularWithoutWindowStateLeak(t *testing.T) {
	rng := rand.New(rand.NewPCG(0x56a1, 0x56b2))
	dir := t.TempDir()
	for i := range 40 {
		sub := filepath.Join(dir, "dir-"+string(rune('a'+(i%26))))
		_ = os.MkdirAll(sub, 0o755)
		payload := make([]byte, rng.IntN(256))
		for j := range payload {
			payload[j] = byte(rng.IntN(256))
		}
		err := writeFileAtomicAbs(sub, payload)
		requireErr(t, err)
		requireTrue(t, !strings.Contains(err.Error(), "window state:"), "leaked prefix: %v", err)

		reg := filepath.Join(dir, "reg-"+string(rune('a'+(i%26)))+".bin")
		requireNoErr(t, writeFileAtomicAbs(reg, payload))
		requireFileBytes(t, reg, payload)
	}
}

func TestPropertyRemoveRecentFolderAlgebraicInvariants(t *testing.T) {
	rng := rand.New(rand.NewPCG(0x56c3, 0x56d4))
	env := newTestSettingsEnv(t)
	folders := make([]string, 6)
	for i := range folders {
		folders[i] = filepath.Join(env.dir, "ws-"+string(rune('a'+i)))
		mustMkdirAll(t, folders[i])
	}

	for range 25 {
		requireNoErr(t, env.svc.SetEditorMode("immersive"))
		for _, f := range folders {
			if rng.IntN(2) == 0 {
				requireNoErr(t, env.store.recordRecentFolder(f))
			}
		}
		before := must2(env.svc.Get())(t)
		target := folders[rng.IntN(len(folders))]
		requireNoErr(t, env.svc.RemoveRecentFolder(target))
		after1 := must2(env.svc.Get())(t)
		requireTrue(t, !slices.Contains(after1.RecentFolders, target), "target %q still present", target)
		requireNoErr(t, env.svc.RemoveRecentFolder(target))
		after2 := must2(env.svc.Get())(t)
		requireEqual(t, len(after1.RecentFolders), len(after2.RecentFolders))
		requireEqual(t, after2.EditorMode, before.EditorMode)
	}
}

func TestPropertySingleFileReleaseClearsGrantsAndHashes(t *testing.T) {
	rng := rand.New(rand.NewPCG(0x85e5, 0x85f6))
	dir := realTempDir(t)
	for run := range 30 {
		hashes := newDiskHashes()
		svc := NewSingleFileService()
		svc.useDiskHashes(hashes)
		filePath := filepath.Join(dir, "note-"+string(rune('a'+(run%26)))+".md")
		mustWriteText(t, filePath, strings.Repeat("line\n", rng.IntN(10)+1))
		acceptOffered(t, svc, filePath)
		must2(svc.ReadSingleFile(filePath))(t)
		svc.ReleaseSingleFile(filePath)
		_, err := svc.ReadSingleFile(filePath)
		requireErr(t, err)
		_, leaked := hashes.lookup(filePath)
		requireTrue(t, !leaked, "diskHashes leaked %q", filePath)
	}
}

func TestPropertySearchMatcherAndSnippetInvariants(t *testing.T) {
	rng := rand.New(rand.NewPCG(0x64a1, 0x64b2))
	tokens := []string{"alpha", "ALPHA", "Beta", "kelvin", "Kelvin", "ſmall", "中文", "😀", "\n", "\r\n", "\r", " ", "needle"}
	queries := []string{"alpha", "beta", "kelvin", "small", "中文", "😀", "needle", "ALPHA"}

	for run := range 150 {
		var sb strings.Builder
		n := rng.IntN(30) + 1
		for range n {
			sb.WriteString(tokens[rng.IntN(len(tokens))])
		}
		raw := sb.String()
		normalized := normalizeNewlines(raw)
		q := queries[rng.IntN(len(queries))]
		caseSensitive := rng.IntN(2) == 0

		matcher := must2(compileSearchMatcher(SearchRequest{Query: q, CaseSensitive: caseSensitive}))(t)
		pattern := regexp.QuoteMeta(q)
		if !caseSensitive {
			pattern = "(?i)" + pattern
		}
		oracle := regexp.MustCompile(pattern)

		wantHas := oracle.FindStringIndex(normalized) != nil
		requireEqual(t, matcher.hasMatch(normalized), wantHas)
		requireTrue(t, !wantHas || matcher.mayMatchBytes([]byte(raw)), "run %d: mayMatchBytes false negative", run)

		gotAll := matcher.findAll(normalized, 1000)
		wantAll := oracle.FindAllStringIndex(normalized, 1000)
		requireEqual(t, len(gotAll), len(wantAll))
		for i := range gotAll {
			requireTrue(t, gotAll[i][0] == wantAll[i][0] && gotAll[i][1] == wantAll[i][1], "run %d: match[%d]=%v want=%v", run, i, gotAll[i], wantAll[i])
		}

		if line := strings.Split(normalized, "\n")[0]; len(line) > 0 {
			start := rng.IntN(len(line))
			for start > 0 && !utf8.RuneStart(line[start]) {
				start--
			}
			win, startCol, endCol, _, _, err := snippetWindow(line, start, func() bool { return false })
			requireNoErr(t, err)
			requireTrue(t, utf8.ValidString(win), "invalid UTF-8")
			winLen := must2(utf16LengthChecked(win, func() bool { return false }))(t)
			requireTrue(t, startCol >= 0 && endCol >= startCol && endCol-startCol == winLen, "cols [%d,%d] utf16=%d", startCol, endCol, winLen)
		}
	}
}

func TestPropertyCaseOnlyRenameOnCaseInsensitiveFS(t *testing.T) {
	ws, root, gen := newTestWorkspace(t, map[string]string{"Notes.md": "# Hello\n"})
	info, err := os.Lstat(filepath.Join(root, "notes.md"))
	if (err != nil || info == nil) && runtime.GOOS == "linux" {
		t.Skip("case-sensitive filesystem")
	}
	requireEqual(t, must2(ws.RenameEntry("Notes.md", "notes.md", gen))(t), "notes.md")
	res := must2(ws.RenameEntryWithReferences(referenceRequest(t, ws, "notes.md", "NOTES.md", []WorkspaceReferenceDocument{})))(t)
	requireEqual(t, res.Path, "NOTES.md")
}

func TestPropertySVGDoctypeTabsOffsetAndExifD4Bijection(t *testing.T) {
	for _, tc := range []struct {
		raw  string
		want bool
	}{
		{`<!DOCTYPE svg [ <!ENTITY a "b"> ]><svg xmlns="http://www.w3.org/2000/svg"/>`, true},
		{`<!DOCTYPE svg [ <!-- Don't edit --> ]><svg xmlns="http://www.w3.org/2000/svg"/>`, true},
		{`<!DOCTYPE svg [ <!ENTITY a "b"> ]><html></html>`, false},
		{`<!DOCTYPE html [ <!-- ' --> ]><html><body><h1>Not SVG</h1><p data-x=' ]><svg xmlns="http://www.w3.org/2000/svg">'></p></body></html>`, false},
		{`<!DOCTYPEfoo><svg xmlns="http://www.w3.org/2000/svg"/>`, false},
		{`<?xmlfoo?><svg xmlns="http://www.w3.org/2000/svg"/>`, false},
	} {
		requireEqual(t, isSVG([]byte(tc.raw)), tc.want)
	}

	sanitized := sanitizeStoredTabs([]StoredTab{
		{Kind: tabKindMarkdown, Path: "a.md", ScrollTopOffset: -10},
		{Kind: tabKindMarkdown, Path: "b.md", ScrollTopOffset: math.NaN()},
		{Kind: tabKindMarkdown, Path: "c.md", ScrollTopOffset: math.Inf(1)},
		{Kind: tabKindMarkdown, Path: "d.md", ScrollTopOffset: 12.5},
	}, "a.md", nil)
	requireTrue(t, sanitized.Tabs[0].ScrollTopOffset == 0 && sanitized.Tabs[1].ScrollTopOffset == 0 &&
		sanitized.Tabs[2].ScrollTopOffset == 0 && sanitized.Tabs[3].ScrollTopOffset == 12.5, "tabs = %+v", sanitized.Tabs)

	rng := rand.New(rand.NewPCG(0xd401, 0xd402))
	for range 20 {
		w, h := rng.IntN(9)+2, rng.IntN(9)+2
		src := image.NewRGBA(image.Rect(0, 0, w, h))
		origCounts := map[uint32]int{}
		for y := range h {
			for x := range w {
				v := uint32(y*w + x + 1)
				src.SetRGBA(x, y, color.RGBA{R: byte(v), G: byte(v >> 8), B: byte(v >> 16), A: 255})
				origCounts[v]++
			}
		}
		for orient := 1; orient <= 8; orient++ {
			dst := applyExifOrientation(src, orient)
			b := dst.Bounds()
			wantW, wantH := w, h
			if orient >= 5 && orient <= 8 {
				wantW, wantH = h, w
			}
			requireTrue(t, b.Dx() == wantW && b.Dy() == wantH, "orient %d got %dx%d want %dx%d", orient, b.Dx(), b.Dy(), wantW, wantH)
			gotCounts := map[uint32]int{}
			for y := b.Min.Y; y < b.Max.Y; y++ {
				for x := b.Min.X; x < b.Max.X; x++ {
					r, g, bl, _ := dst.At(x, y).RGBA()
					gotCounts[(r>>8)|((g>>8)<<8)|((bl>>8)<<16)]++
				}
			}
			requireEqual(t, len(gotCounts), len(origCounts))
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
	for range 80 {
		css := dangerous[rng.IntN(len(dangerous))]
		if rng.IntN(2) == 0 {
			css = strings.ToUpper(css)
		}
		if rng.IntN(2) == 0 {
			css = strings.ReplaceAll(css, " ", "\r")
		}
		requireTrue(t, isUnsafeWritingCSS(css), "missed unsafe CSS %q", css)

		kb := make(map[string]string, 230)
		for i := range 230 {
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
		requireDeepEqual(t, n1, normalizeWritingPreferences(pref))
		requireDeepEqual(t, normalizeWritingPreferences(n1), n1)
		requireEqual(t, len(n1.Keybindings), 200)
		requireEqual(t, n1.CustomCSS, "")
		requireTrue(t, n1.FontSize >= 12 && n1.FontSize <= 36 && n1.LineHeight >= 1.2 && n1.LineHeight <= 2.4 &&
			n1.ContentWidth >= 40 && n1.ContentWidth <= 100, "out-of-bounds: %+v", n1)
	}

	env := newTestSettingsEnv(t)
	for _, bad := range dangerous {
		requireErr(t, env.svc.SetWritingPreferences(WritingPreferences{CustomCSS: bad}))
	}
	for _, badMode := range []string{`"invalid"`, `123`, `null`, `true`, `""`} {
		modeEnv := newTestSettingsEnv(t)
		modeEnv.writeRaw(fmt.Sprintf(`{"theme":"dark","editorMode":%s,"sidebarWidth":320}`, badMode))
		s := must2(modeEnv.svc.Get())(t)
		requireTrue(t, s.EditorMode == editorModeLive && s.Theme == themeDark && s.SidebarWidth == 320, "got %+v", s)
	}
}

func TestPropertySVGDoctypePolyglotFuzz(t *testing.T) {
	rng := rand.New(rand.NewPCG(0xc301, 0xc302))
	for _, payload := range []string{
		`<!DOCTYPE html " ><html><body>Not SVG</body></html> " ><svg>`,
		`<!DOCTYPE html ' ><html><body>Not SVG</body></html> ' ><svg>`,
		`<!DOCTYPE html <!-- ><html><script>alert(1)</script><!-- --> ><svg>`,
		`<!DOCTYPE html [ <?x ' ?> ]><html><p data-x="' ]><svg>"></p></html>`,
		`<!DOCTYPE html [ <?x " ?> ]><html><p data-x='" ]><svg>'></p></html>`,
		`<!DOCTYPE html [ <!ENTITY x "><html><body>Not SVG</body></html>"> ]><svg>`,
		`<!DOCTYPEfoo><svg xmlns="http://www.w3.org/2000/svg"/>`,
		`<?xmlfoo?><svg xmlns="http://www.w3.org/2000/svg"/>`,
	} {
		requireTrue(t, !isSVG([]byte(payload)), "accepted polyglot: %q", payload)
	}

	boms := []string{"", "\xef\xbb\xbf"}
	xmlDecls := []string{"", `<?xml version="1.0" encoding="UTF-8"?>`, `<?XML version="1.0"?>`}
	comments := []string{"", `<!-- Don't edit "here" -->`, `<!-- multi -->`}
	doctypes := []string{
		"",
		`<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">`,
		`<!DOCTYPE svg [ <!ENTITY a "b"> <!-- ' --> <?pi ' ?> ]>`,
	}
	for range 120 {
		valid := boms[rng.IntN(len(boms))] + xmlDecls[rng.IntN(len(xmlDecls))] + "\n" +
			comments[rng.IntN(len(comments))] + "\n" + doctypes[rng.IntN(len(doctypes))] + "\n" +
			`<svg xmlns="http://www.w3.org/2000/svg"></svg>`
		requireTrue(t, isSVG([]byte(valid)), "rejected valid SVG: %q", valid)
		randomBytes := make([]byte, rng.IntN(128))
		for j := range randomBytes {
			randomBytes[j] = byte(rng.IntN(256))
		}
		_ = isSVG(randomBytes)
	}
}

func TestPropertyRecoverySymlinkAndReadImageBounds(t *testing.T) {
	skipOnWindows(t)
	root, outside := realTempDir(t), realTempDir(t)
	mustWriteFiles(t, root, map[string]string{
		"ok.md":             "ok-content",
		"real/":             "",
		".git/config":       "git-secret",
		".env":              "API_KEY=secret",
		"secrets.pem":       "PRIVATE KEY",
		".hidden/secret.md": "hidden-secret",
	})
	mustWriteText(t, filepath.Join(outside, "ext.md"), "outside-secret")
	mustSymlink(t, ".hidden", filepath.Join(root, "notes"))
	mustSymlink(t, ".hidden/nonexistent", filepath.Join(root, "dangling"))

	rec := NewRecovery(nil, nil, newDiskHashes())
	checkState := func(rel string) (string, string, bool, string) {
		return rec.workspaceDiskState(storedRecovery{Kind: recoveryKindWorkspace, Root: root, Path: rel}, root)
	}
	diskText, state, restorable, reason := checkState("ok.md")
	requireTrue(t, restorable && diskText == "ok-content" && state == recoveryStateChanged && reason == "", "ok.md: %q %q %v %q", diskText, state, restorable, reason)
	diskText, state, restorable, reason = checkState("real/missing.md")
	requireTrue(t, restorable && diskText == "" && state == recoveryStateMissing && reason == "", "missing.md: %q %q %v %q", diskText, state, restorable, reason)

	for i, target := range []string{".git/config", ".env", "secrets.pem", filepath.Join(outside, "ext.md")} {
		linkName := fmt.Sprintf("sym-%d.md", i)
		mustSymlink(t, target, filepath.Join(root, linkName))
		txt, _, ok, _ := checkState(linkName)
		requireTrue(t, !ok && txt == "", "read symlink %s -> %s", linkName, target)
	}
	for _, nested := range []string{"notes/secret.md", "notes/missing.md", "notes/sub/missing.md", "dangling/missing.md", "dangling/sub/missing.md"} {
		txt, _, ok, _ := checkState(nested)
		requireTrue(t, !ok && txt == "", "intermediate dir symlink bypass for %s", nested)
	}

	imgDir := t.TempDir()
	validPNG := []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n', 0, 0, 0, 0}
	pngPath := filepath.Join(imgDir, "ok.png")
	mustWriteFile(t, pngPath, validPNG)
	requireDeepEqual(t, must2(readImageFile(pngPath, ".png"))(t), validPNG)

	symPNG := filepath.Join(imgDir, "sym.png")
	mustSymlink(t, pngPath, symPNG)
	fakePNG := filepath.Join(imgDir, "fake.png")
	mustWriteText(t, fakePNG, "<html>not an image</html>")
	for _, bad := range []string{symPNG, imgDir, fakePNG} {
		_, err := readImageFile(bad, ".png")
		requireErr(t, err)
	}
}

func TestPropertySanitizeStoredTabsFuzz(t *testing.T) {
	rng := rand.New(rand.NewPCG(0x1093, 0x1094))
	paths := []string{"a.md", "notes/b.md", "../escape.md", "/abs.md", "img.png", "a.md", ""}
	offsets := []float64{-100, -0.1, 0, 12.5, math.NaN(), math.Inf(1), math.Inf(-1), 999.25}
	kinds := []string{tabKindMarkdown, tabKindPreview, "bogus", ""}
	for range 150 {
		n := rng.IntN(12)
		in := make([]StoredTab, n)
		for i := range n {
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
		requireDeepEqual(t, s1.Tabs, s2.Tabs)
		seen := map[string]bool{}
		for _, tab := range s1.Tabs {
			key := tab.Kind + "\x00" + tab.Path
			requireTrue(t, !seen[key], "duplicate tab %q", key)
			seen[key] = true
			requireTrue(t, !math.IsNaN(tab.ScrollTopOffset) && !math.IsInf(tab.ScrollTopOffset, 0) && tab.ScrollTopOffset >= 0 && tab.Size >= 0, "invalid tab: %+v", tab)
		}
	}
}

func TestPropertyAssetsCleanupDifferentialOracle(t *testing.T) {
	rng := rand.New(rand.NewPCG(0x108b, 0x108c))
	exts := []string{".png", ".jpg", ".jpeg", ".webp", ".svg"}
	names := []string{"fig-1", "my photo", "a&b", "图片 2", "chart_3", "x(1)", "İstanbul", "Ångstrom", "Kelvin"}

	edgeMatcher := newAssetReferenceMatcher([]UnusedImageEntry{
		{Path: "assets/photo.png", Name: "photo.png"},
		{Path: "assets/screenshot-20261229-120000.png", Name: "screenshot-20261229-120000.png"},
		{Path: "assets/a.png", Name: "a.png"},
		{Path: "assets/İstanbul.png", Name: "İstanbul.png"},
		{Path: "assets/foo.png", Name: "foo.png"},
	})
	for _, tc := range []struct {
		doc  string
		want int
	}{
		{"![İstanbul](assets/photo.png)", 0},
		{"10 Å (assets/photo.png)", 0},
		{"10 Å, 20 Å, 30 Å, 40 Å, 50 Å, 60 Å (a.png)", 2},
		{"KKKK/a.png", 2},
		{"![](assets/İstanbul.png)", 3},
		{`<img src="assets/foo&percnt;2epng">`, 4},
	} {
		requireTrue(t, slices.Contains(edgeMatcher.findReferenced(tc.doc), tc.want), "missed %d in %q", tc.want, tc.doc)
	}

	bruteForceReferenced := func(text string, candidates []UnusedImageEntry) map[int]bool {
		rawLower := strings.ToLower(text)
		decodedLower := strings.ToLower(decodePercentTolerant(unescapeCommonMarkPunctuation(html.UnescapeString(text))))
		hits := map[int]bool{}
		check := func(haystack, needle string) bool {
			for offset := 0; ; {
				idx := strings.Index(haystack[offset:], needle)
				if idx < 0 {
					return false
				}
				start := offset + idx
				end := start + len(needle)
				if (start == 0 || isAssetLeftBoundary(haystack[start-1])) && (end == len(haystack) || isAssetRightBoundary(haystack[end])) {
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

	for run := range 80 {
		count := rng.IntN(10) + 3
		candidates := make([]UnusedImageEntry, count)
		for i := range count {
			name := fmt.Sprintf("%s-%d%s", names[rng.IntN(len(names))], i, exts[rng.IntN(len(exts))])
			candidates[i] = UnusedImageEntry{Path: "assets/" + name, Name: name}
		}
		matcher := newAssetReferenceMatcher(candidates)
		var doc strings.Builder
		doc.WriteString("Prose with 42% & a \\ b && c > d.\n")
		for _, c := range candidates {
			if rng.IntN(2) == 0 {
				continue
			}
			switch rng.IntN(4) {
			case 0:
				fmt.Fprintf(&doc, "![alt](assets/%s)\n", c.Name)
			case 1:
				fmt.Fprintf(&doc, "![alt](assets/%s)\n", encodePathSegmentLikeJS(c.Name))
			case 2:
				fmt.Fprintf(&doc, "<img src=\"assets/%s\">\n", html.EscapeString(c.Name))
			case 3:
				fmt.Fprintf(&doc, "![alt](assets/%s)\n", strings.ReplaceAll(c.Name, ".", `\.`))
			}
		}
		text := doc.String()
		got := edgeHitsSet(matcher.findReferenced(text))
		for idx := range bruteForceReferenced(text, candidates) {
			requireTrue(t, got[idx], "run %d: missed %q", run, candidates[idx].Name)
		}
	}
}

func edgeHitsSet(hits []int) map[int]bool {
	m := make(map[int]bool, len(hits))
	for _, h := range hits {
		m[h] = true
	}
	return m
}

func TestPropertyNavigationAllowlistAndExportNameInvariants(t *testing.T) {
	for _, raw := range []string{
		"mygo://localhost/", "mygo://localhost/index.html",
		"mygo://localhost/index.html?mode=live#top", "MYGO://LOCALHOST/index.html",
	} {
		requireTrue(t, isAllowedMainNavigationURL(raw, false), "blocked %q", raw)
	}
	requireTrue(t, isAllowedMainNavigationURL("http://localhost:5173/", true), "blocked dev origin")
	for _, raw := range []string{
		"", "mygo://evil.localhost/index.html", "mygo://user:pass@localhost/index.html",
		"mygo://localhost:8080/index.html", "http://localhost:5173/", "https://example.com/index.html",
		"file:///etc/passwd", "javascript:alert(1)", "data:text/html,<script>alert(1)</script>",
		"nicole-image://localhost/1/assets/a.png", "mygo://localhost/index.html\x00", "mygo://localhost/index.html\x7f",
	} {
		requireTrue(t, !isAllowedMainNavigationURL(raw, false), "allowed %q", raw)
	}

	rng := rand.New(rand.NewPCG(0x112a, 0x112b))
	schemes := []string{"http", "https", "HTTP", "HTTPS", "mailto", "javascript", "file", "data", "mygo", "ftp"}
	hosts := []string{"example.com", "sub.domain.org:8443", "", "user@example.com", "localhost"}
	tails := []string{"", "/a/b?x=1#frag", "/path", "\x00", "\x7f", "\n"}
	for range 160 {
		scheme := schemes[rng.IntN(len(schemes))]
		host := hosts[rng.IntN(len(hosts))]
		tail := tails[rng.IntN(len(tails))]
		candidate := scheme + "://" + host + tail
		if scheme == "mailto" {
			candidate = "mailto:user@example.com" + tail
		}
		ok := validExternalURL(candidate)
		lowerScheme := strings.ToLower(scheme)
		hasControl := strings.IndexFunc(candidate, func(r rune) bool { return r <= 0x1f || r == 0x7f }) >= 0
		if hasControl || host == "" || (lowerScheme != "http" && lowerScheme != "https") {
			requireTrue(t, !ok, "accepted invalid URL %q", candidate)
		}
	}

	for _, tc := range []struct{ raw, ext, want string }{
		{"?.md", "pdf", "未命名.pdf"},
		{"***.MARKDOWN", "html", "未命名.html"},
		{"... .HTML", "pdf", "未命名.pdf"},
		{"hello\x7fworld.md", "pdf", "hello-world.pdf"},
		{strings.Repeat("a", 99) + ".extra.md", "pdf", strings.Repeat("a", 99) + ".pdf"},
		{strings.Repeat("中", 120) + ".md", "html", strings.Repeat("中", 100) + ".html"},
	} {
		requireEqual(t, exportName(tc.raw, tc.ext), tc.want)
	}

	nameParts := []string{"?", "*", ".", " ", "/", "\\", ":", "<", ">", "|", "\"", "\x00", "\x1f", "\x7f", "报告", "note", ".md", ".MD", ".html", ".pdf", ".markdown"}
	for range 200 {
		var sb strings.Builder
		n := rng.IntN(16)
		for range n {
			sb.WriteString(nameParts[rng.IntN(len(nameParts))])
		}
		format := []string{"html", "pdf"}[rng.IntN(2)]
		ext := "." + format
		got := exportName(sb.String(), format)
		requireTrue(t, utf8.ValidString(got) && strings.HasSuffix(got, ext), "invalid exportName %q", got)
		stem := strings.TrimSuffix(got, ext)
		requireTrue(t, stem != "" && !strings.HasSuffix(stem, ".") && !strings.HasSuffix(stem, " ") &&
			utf8.RuneCountInString(stem) <= 100 && !strings.ContainsAny(stem, `<>:"/\|?*`+"\x7f"), "bad stem %q", stem)
	}
}

func TestPropertySingleFileOpenedFilesAndRecoveryStateMachines(t *testing.T) {
	skipOnWindows(t)
	dir := realTempDir(t)
	realFile := filepath.Join(dir, "real.md")
	mustWriteText(t, realFile, "# V1\n")
	aliasDir := filepath.Join(t.TempDir(), "alias")
	mustSymlink(t, dir, aliasDir)
	aliasFile := filepath.Join(aliasDir, "real.md")

	hashes := newDiskHashes()
	single := NewSingleFileService()
	single.useDiskHashes(hashes)
	requireEqual(t, single.offer(""), "")
	relOffer := single.offer("relative/note.md")
	_, err := single.AcceptSingleFile("relative/note.md", relOffer)
	requireErr(t, err)

	signals := 0
	fakeWin := &mygo.Window{}
	opened := newOpenedFiles(func() *mygo.Window { return fakeWin }, func(*mygo.Window, bool) error { signals++; return nil })
	opened.addWithOffer(realFile, single.offer(realFile))
	offer2 := single.offer(aliasFile)
	opened.addWithOffer(aliasFile, offer2)
	requireEqual(t, signals, 1)
	pending := opened.TakePendingOpenedFilesWithOffers()
	requireTrue(t, len(pending) == 1 && pending[0].OfferID == offer2, "pending = %+v", pending)

	offer3 := single.offer(aliasFile)
	requireTrue(t, single.takeOfferedFolder(dir), "takeOfferedFolder missed canonical dir")
	_, err = single.AcceptSingleFile(aliasFile, offer3)
	requireErr(t, err)

	recDir := filepath.Join(t.TempDir(), "recovery")
	mustMkdirAll(t, recDir)
	rec := NewRecovery(newRecoveryStoreIn(recDir), single, hashes)
	rec.useWorkspace(func() string { return dir }, func() int { return 1 })
	id := recoveryID(recoveryKindWorkspace, dir, "real.md")
	mustSymlink(t, filepath.Join(recDir, "does-not-exist-target"), filepath.Join(recDir, id+".json"))

	savedID := saveTestCopy(t, rec, RecoveryCopy{Kind: recoveryKindWorkspace, Root: dir, Path: "real.md", LineEnding: "\n", Text: "unsaved draft"}, 1)
	requireEqual(t, savedID, id)
	list := must2(rec.List(1))(t)
	requireTrue(t, len(list.Items) == 1 && list.Items[0].Text == "unsaved draft", "list = %+v", list)
}

func TestPropertyAssetsCleanupCaseParenAndOverrideOracle(t *testing.T) {
	rng := rand.New(rand.NewPCG(0x117a, 0x117b))
	specialNames := []string{
		"fig(1).png", "nested (a) (b).jpg", "space & percnt%20.webp",
		"literal%2e.png", "中文 (草稿) 1.svg",
		norm.NFD.String("café (1).png"), norm.NFC.String("café (1).png"),
	}
	candidates := make([]UnusedImageEntry, len(specialNames))
	for i, name := range specialNames {
		candidates[i] = UnusedImageEntry{Path: "assets/" + name, Name: name}
	}
	matcher := newAssetReferenceMatcher(candidates)
	for i, c := range candidates {
		mdPath := must2(markdownImagePath("notes/doc.md", c.Path))(t)
		requireTrue(t, !strings.ContainsAny(mdPath, "() \t\r\n"), "unescaped delimiter in %q", mdPath)
		doc := strings.Repeat("这是一段用于压力测试宽窗口边界的中文正文内容。", rng.IntN(40)+10) + fmt.Sprintf("\n![说明](%s)\n", mdPath)
		requireTrue(t, slices.Contains(matcher.findReferenced(doc), i), "missed %q", mdPath)
	}

	root := realTempDir(t)
	upperAssets := filepath.Join(root, "Assets")
	mustMkdirAll(t, upperAssets)
	if info, err := os.Lstat(filepath.Join(root, "assets")); err == nil && info != nil {
		pngBytes := []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n', 0, 0, 0, 0}
		mustWriteFile(t, filepath.Join(upperAssets, "used(1).png"), pngBytes)
		mustWriteFile(t, filepath.Join(upperAssets, "unused.png"), pngBytes)
		mustWriteText(t, filepath.Join(root, "note.md"), "# Empty on disk\n")

		ws := openTestWorkspace(t, root)
		gen := ws.openGeneration()
		assetsSvc := NewAssets(ws)
		usedPath := must2(markdownImagePath("note.md", "Assets/used(1).png"))(t)
		rep := must2(assetsSvc.ScanUnusedImages(gen, map[string]string{
			"note.md":          "# Still empty\n",
			"single:1:note.md": "![x](" + usedPath + ")\n",
		}))(t)
		requireTrue(t, rep.BlockedReason == "" && rep.TotalAssets == 2 && len(rep.Unused) == 1 && path.Base(rep.Unused[0].Path) == "unused.png", "rep = %+v", rep)

		origTrash := trashWorkspaceItem
		var trashed []string
		trashWorkspaceItem = func(abs string) error { trashed = append(trashed, abs); return os.Remove(abs) }
		t.Cleanup(func() { trashWorkspaceItem = origTrash })

		res := must2(assetsSvc.TrashUnusedImages([]string{rep.Unused[0].Path}, gen))(t)
		requireTrue(t, len(res.Failed) == 0 && len(res.Trashed) == 1 && len(trashed) == 1, "res = %+v", res)
	}
}

func TestPropertyReferenceRenameRollbackAndTrimSearchParts(t *testing.T) {
	rng := rand.New(rand.NewPCG(0x118a, 0x118b))
	for failAt := range 3 {
		files := map[string]string{
			"target.md": "# Target\n[self](target.md)\n",
			"a.md":      "See [t](target.md)\n",
			"sub/b.md":  "See [t](../target.md)\n",
		}
		ws, root, gen := newTestWorkspace(t, files)
		hashes := newDiskHashes()
		ws.useDiskHashes(hashes)
		for rel := range files {
			must2(ws.ReadFile(rel))(t)
		}
		req := referenceRequest(t, ws, "target.md", "renamed.md", []WorkspaceReferenceDocument{
			{Path: "target.md", Content: "# Target\n[self](renamed.md)\n"},
			{Path: "a.md", Content: "See [t](renamed.md)\n"},
			{Path: "sub/b.md", Content: "See [t](../renamed.md)\n"},
		})
		req.Generation = gen
		_, err := ws.renameEntryWithReferences(req, func(index int, _ string) error {
			if index == failAt {
				return errors.New("injected failure")
			}
			return nil
		})
		requireErr(t, err)
		requireNotExist(t, filepath.Join(root, "renamed.md"))
		for rel, want := range files {
			abs := filepath.Join(root, filepath.FromSlash(rel))
			requireFileText(t, abs, want)
			if sum, ok := hashes.lookup(abs); ok {
				requireEqual(t, sum, hashBytesHex([]byte(want)))
			}
		}
	}

	for range 120 {
		partCount := rng.IntN(6)
		parts := make([]SearchPart, partCount)
		totalIn := 0
		for i := range partCount {
			mCount := rng.IntN(5) + 1
			matches := make([]SearchMatch, mCount)
			for j := range mCount {
				matches[j] = SearchMatch{Column: i*10 + j, Length: 1}
			}
			parts[i] = SearchPart{Type: "line", Path: fmt.Sprintf("f%d.md", i), Line: i + 1, Matches: matches}
			totalIn += mCount
		}
		limit := rng.IntN(totalIn+4) - 1
		trimmed := trimSearchParts(parts, limit)
		gotCount := 0
		for _, p := range trimmed {
			gotCount += len(p.Matches)
		}
		requireEqual(t, gotCount, min(totalIn, max(0, limit)))
		if last := len(trimmed) - 1; last >= 0 && len(trimmed[last].Matches) > 0 {
			orig := parts[last].Matches[0].Column
			trimmed[last].Matches[0].Column = -999
			requireTrue(t, len(trimmed[last].Matches) >= len(parts[last].Matches) || parts[last].Matches[0].Column == orig, "aliased truncated slice")
		}
	}
}

func TestPropertySettingsFieldIsolationTabsGetCSSAndSearchHighlight(t *testing.T) {
	badValues := map[string]string{
		"writingPreferences": `"wrong"`, "theme": `123`, "codeTheme": `[]`, "background": `"none"`,
		"editorMode": `999`, "outlineVisible": `"yes"`, "formatToolbarVisible": `1`, "showAllFiles": `"true"`,
		"hideMarkdownExtension": `{}`, "uiFont": `42`, "readingFont": `false`, "codeFont": `[]`,
		"slashEnabled": `"all"`, "sidebarWidth": `252.5`, "recentFolders": `123`,
		"expandedFolders": `["bad"]`, "workspaceClosed": `"no"`,
	}
	for badKey, badRaw := range badValues {
		env := newTestSettingsEnv(t)
		wsDir := filepath.Join(env.dir, "notes")
		mustMkdirAll(t, wsDir)
		fields := map[string]string{
			"theme": `"dark"`, "codeTheme": `"github"`, "editorMode": `"source"`,
			"outlineVisible": `true`, "formatToolbarVisible": `true`, "showAllFiles": `false`,
			"hideMarkdownExtension": `true`, "uiFont": `"Inter"`, "readingFont": `"Lora"`,
			"codeFont": `"JetBrains Mono"`, "sidebarWidth": `310`,
			"recentFolders": fmt.Sprintf(`[%q]`, wsDir), "workspaceClosed": `true`,
		}
		fields[badKey] = badRaw
		parts := make([]string, 0, len(fields))
		for k, v := range fields {
			parts = append(parts, fmt.Sprintf("%q:%s", k, v))
		}
		env.writeRaw("{" + strings.Join(parts, ",") + "}")
		got := must2(env.svc.Get())(t)
		requireEqual(t, len(mustGlob(t, env.file+corruptBackupMarker+"*")), 0)
		requireTrue(t, badKey == "theme" || got.Theme == themeDark, "bad %s wiped theme", badKey)
		requireTrue(t, badKey == "sidebarWidth" || got.SidebarWidth == 310, "bad %s wiped sidebarWidth", badKey)
		requireTrue(t, badKey == "uiFont" || got.UIFont == "Inter", "bad %s wiped uiFont", badKey)
	}

	backupDir := t.TempDir()
	siblingBackup := filepath.Join(backupDir, "other.json"+corruptBackupMarker+"0001")
	mustWriteText(t, siblingBackup, "keep")
	targetJSON := filepath.Join(backupDir, "settings.json")
	for range 25 {
		mustWriteText(t, targetJSON, "{corrupt")
		_, _, err := readJSONFileWithBackup[map[string]any]("settings", targetJSON)
		requireNoErr(t, err)
	}
	requireExists(t, siblingBackup)
	requireTrue(t, len(mustGlob(t, targetJSON+corruptBackupMarker+"*")) <= maxCorruptBackups, "too many backups")

	tabsFilePath := filepath.Join(t.TempDir(), "tabs.json")
	wsRoot := filepath.Join(t.TempDir(), "ws")
	mustMkdirAll(t, wsRoot)
	tabsSvc := NewWorkspaceTabs(newTabsStoreIn(tabsFilePath))
	tabsSvc.useCurrentRoot(func() string { return wsRoot })
	mustWriteText(t, tabsFilePath, fmt.Sprintf(`{"roots":{%q:{"tabs":[{"kind":"markdown","path":".git/config"},{"kind":"markdown","path":".nicole-0123456789abcdef.tmp"},{"kind":"markdown","path":"sub/../note.md"},{"kind":"markdown","path":"note.md","scrollTopOffset":-5},{"kind":"markdown","path":"note.md","scrollTopOffset":12}],"active":".git/config","recentFiles":[".git/HEAD","note.md","note.md"]}}}`, filepath.Clean(wsRoot)))
	loadedTabs := must2(tabsSvc.Get(wsRoot))(t)
	requireTrue(t, len(loadedTabs.Tabs) == 1 && loadedTabs.Tabs[0].Path == "note.md" &&
		loadedTabs.Tabs[0].ScrollTopOffset == 0 && loadedTabs.Active == "" && len(loadedTabs.RecentFiles) == 1, "tabs = %+v", loadedTabs)

	requireTrue(t, isUnsafeWritingCSS(`p { background: red/**/image/*x*/("https://evil.test/a.png"); }`), "missed comment-adjacent image()")
	requireTrue(t, !isUnsafeWritingCSS(`/* @author: nicole */ p { color: red; }`), "rejected safe comment with @")

	for _, polyglot := range []string{
		`<?xml ><html><script>alert(1)</script><!-- ?><svg xmlns="http://www.w3.org/2000/svg"/>`,
		`<!DOCTYPE svg [ <? ><html><script>alert(1)</script><!-- ?> ]><svg xmlns="http://www.w3.org/2000/svg"/>`,
		`<!--><svg xmlns="http://www.w3.org/2000/svg"/>`,
		`<!---><svg xmlns="http://www.w3.org/2000/svg"/>`,
		`<!-- ok --!><svg xmlns="http://www.w3.org/2000/svg"/>`,
		`<!-- a -- b --><svg xmlns="http://www.w3.org/2000/svg"/>`,
	} {
		requireTrue(t, !isSVG([]byte(polyglot)), "accepted polyglot %q", polyglot)
	}

	matcher := must2(compileSearchMatcher(SearchRequest{Query: "needle", CaseSensitive: true}))(t)
	longLine := strings.Repeat("a", 95) + "needle" + strings.Repeat("b", 394) + "needle" + strings.Repeat("c", 30)
	var emitted []SearchPart
	_, _, err := searchFile("long.md", longLine, matcher, 20, func(part SearchPart) error {
		emitted = append(emitted, part)
		return nil
	}, func() bool { return false })
	requireNoErr(t, err)
	requireTrue(t, len(emitted) == 1 && len(emitted[0].Matches) == 2, "emitted = %+v", emitted)
	snippetUnits := must2(utf16LengthChecked(emitted[0].Text, func() bool { return false }))(t)
	for i, m := range emitted[0].Matches {
		if m.HighlightStart == -1 && m.HighlightEnd == -1 {
			continue
		}
		requireTrue(t, m.HighlightStart >= 0 && m.HighlightEnd <= snippetUnits && m.HighlightStart < m.HighlightEnd, "match[%d] highlight [%d,%d] len=%d", i, m.HighlightStart, m.HighlightEnd, snippetUnits)
	}
}
