package app

import (
	"cmp"
	"errors"
	"fmt"
	"html"
	"io/fs"
	"maps"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

const maxUnusedScanFiles, maxUnusedScanFileBytes = 2000, 2 << 20

var errNotAssetImage = errors.New("assets: path is not an image inside assets")

type UnusedImageEntry struct {
	Path       string `json:"path"`
	Name       string `json:"name"`
	Size       int64  `json:"size"`
	ModifiedAt string `json:"modifiedAt"`
}
type UnusedImagesReport struct {
	Unused          []UnusedImageEntry `json:"unused"`
	TotalAssets     int                `json:"totalAssets"`
	ScannedMarkdown int                `json:"scannedMarkdown"`
	BlockedReason   string             `json:"blockedReason,omitempty"`
}
type TrashUnusedFailure struct {
	Path  string `json:"path"`
	Error string `json:"error"`
}
type TrashUnusedResult struct {
	Trashed []string             `json:"trashed"`
	Failed  []TrashUnusedFailure `json:"failed"`
}

func (a *Assets) ScanUnusedImages(generation int, unsavedOverrides map[string]string) (UnusedImagesReport, error) {
	return withRoot(a.workspace, generation, false, func(root string, rootFS *os.Root) (UnusedImagesReport, error) {
		report := UnusedImagesReport{Unused: []UnusedImageEntry{}}
		blocked := func(format string, args ...any) (UnusedImagesReport, error) {
			report.BlockedReason = fmt.Sprintf(format, args...)
			return report, nil
		}
		actualAssets, assetsInfo, err := resolveTreeEntryIn(root, rootFS, assetsFolder)
		var assetsRoot *os.Root
		if err == nil && assetsInfo.IsDir() {
			assetsRoot, err = openVerifiedDir(rootFS, actualAssets)
		}
		if errors.Is(err, fs.ErrNotExist) {
			return report, nil
		}
		if errors.Is(err, errSymlinkEntry) || errors.Is(err, errVerifiedNotDir) || errors.Is(err, errVerifiedDirChanged) || (err == nil && !assetsInfo.IsDir()) {
			return blocked("assets 不是普通文件夹，已跳过扫描")
		}
		if err != nil {
			return UnusedImagesReport{}, err
		}
		defer assetsRoot.Close()
		entries, err := fs.ReadDir(assetsRoot.FS(), ".")
		if err != nil {
			return UnusedImagesReport{}, err
		}
		var candidates []UnusedImageEntry
		for _, entry := range entries {
			if name := entry.Name(); !strings.HasPrefix(name, ".") && imageContentTypes[strings.ToLower(path.Ext(name))] != "" {
				if info, err := assetsRoot.Lstat(name); err == nil && isRegularFileInfo(info) {
					candidates = append(candidates, UnusedImageEntry{Path: path.Join(actualAssets, name), Name: name, Size: info.Size(), ModifiedAt: info.ModTime().UTC().Format(time.RFC3339)})
				}
			}
		}
		slices.SortFunc(candidates, func(a, b UnusedImageEntry) int { return cmp.Compare(a.Path, b.Path) })
		if report.TotalAssets = len(candidates); len(candidates) == 0 {
			return report, nil
		}
		if len(unsavedOverrides) > maxUnusedScanFiles {
			return blocked("未保存标签数量超过 %d 个，为避免误删已取消扫描", maxUnusedScanFiles)
		}
		const tooManyMD = "工作区 Markdown 文件超过 %d 个，为避免误删已取消扫描"
		mdFiles, err := listMarkdownFiles(rootFS)
		if err != nil {
			return UnusedImagesReport{}, err
		}
		if len(mdFiles) > maxUnusedScanFiles {
			return blocked(tooManyMD, maxUnusedScanFiles)
		}
		snippetsRoot, closeSnippets, snippetNames, stage, err := openVerifiedSnippets(rootFS, maxUnusedScanFiles-len(mdFiles), nil)
		if closeSnippets != nil {
			defer closeSnippets()
		}
		if err != nil {
			if errors.Is(err, errSnippetTooMany) {
				return blocked(tooManyMD, maxUnusedScanFiles)
			}
			target := cmp.Or(stage, ".nicole/snippets")
			if stage == "read" {
				target = ".nicole/snippets"
			} else if errors.Is(err, errVerifiedNotDir) {
				return blocked("%s 不是普通文件夹，为避免误删已取消扫描", target)
			}
			return blocked("无法安全读取 %s，为避免误删已取消扫描", target)
		}
		knownDocs, overrideKeys := map[string]bool{}, slices.Sorted(maps.Keys(unsavedOverrides))
		overridePath := func(k string) string {
			if d, rest, ok := strings.Cut(strings.TrimPrefix(k, "single:"), ":"); strings.HasPrefix(k, "single:") && ok && d != "" && rest != "" && strings.TrimLeft(d, "0123456789") == "" {
				return rest
			}
			return k
		}
		for _, f := range mdFiles {
			knownDocs[f] = true
		}
		for _, n := range snippetNames {
			knownDocs[path.Join(snippetsParentDir, snippetsDir, n)] = true
		}
		for _, k := range overrideKeys {
			knownDocs[overridePath(k)] = true
		}
		if len(knownDocs) > maxUnusedScanFiles {
			return blocked(tooManyMD, maxUnusedScanFiles)
		}
		matcher, used, remaining, totalBytes := newAssetReferenceMatcher(candidates), make([]bool, len(candidates)), len(candidates), int64(0)
		checkDoc := func(p, label, content string, readErr error) bool {
			if errors.Is(readErr, errFileReadLimit) || (readErr == nil && len(content) > maxUnusedScanFileBytes) {
				report.BlockedReason = fmt.Sprintf("%s%s超过扫描上限，为避免误删已取消扫描", p, label)
			} else if errors.Is(readErr, errVerifiedNotRegular) {
				report.BlockedReason = fmt.Sprintf("%s 不是普通文件，为避免误删已取消扫描", p)
			} else if readErr != nil {
				report.BlockedReason = fmt.Sprintf("无法完整读取 %s，为避免误删已取消扫描", p)
			} else if !utf8.ValidString(content) {
				report.BlockedReason = fmt.Sprintf("%s 不是有效的 UTF-8 文本，为避免误删已取消扫描", p)
			} else if totalBytes += int64(len(content)); totalBytes > 32<<20 {
				report.BlockedReason = "工作区 Markdown 总大小超过扫描上限，为避免误删已取消扫描"
			} else if remaining > 0 && content != "" {
				for _, idx := range matcher.findReferenced(content) {
					if !used[idx] {
						used[idx], remaining = true, remaining-1
					}
				}
			}
			return report.BlockedReason == ""
		}
		for _, k := range overrideKeys {
			if !checkDoc(overridePath(k), " 的未保存内容", unsavedOverrides[k], nil) {
				return report, nil
			}
		}
		for _, n := range snippetNames {
			if d, _, e := readVerifiedRegularLeaf(snippetsRoot, n, maxUnusedScanFileBytes, nil); !checkDoc(path.Join(snippetsParentDir, snippetsDir, n), " ", string(d), e) {
				return report, nil
			}
		}
		dirCache := newVerifiedDirCache(rootFS)
		defer dirCache.close()
		for _, f := range mdFiles {
			if d, e := readRegularFileCached(dirCache, f, maxUnusedScanFileBytes, nil); !checkDoc(f, " ", string(d), e) {
				return report, nil
			}
		}
		report.ScannedMarkdown = len(knownDocs)
		for i, c := range candidates {
			if !used[i] {
				report.Unused = append(report.Unused, c)
			}
		}
		return report, nil
	})
}

type assetReferenceMatcher struct {
	exts         []string
	maxLen       int
	hasLineBreak bool
	raw, decoded map[string][]int
}

func isASCII(s string) bool {
	return strings.IndexFunc(s, func(r rune) bool { return r >= utf8.RuneSelf }) < 0
}
func normalizeAssetKey(s string) string {
	if isASCII(s) || !utf8.ValidString(s) {
		return strings.ToLower(s)
	}
	return norm.NFC.String(strings.ToLower(norm.NFC.String(s)))
}
func newAssetReferenceMatcher(candidates []UnusedImageEntry) *assetReferenceMatcher {
	m, extSeen := &assetReferenceMatcher{raw: make(map[string][]int, len(candidates)*2), decoded: make(map[string][]int, len(candidates))}, map[string]bool{}
	add := func(target map[string][]int, needle string, idx int) {
		target[needle] = append(target[needle], idx)
		m.maxLen, m.hasLineBreak = max(m.maxLen, len(needle)), m.hasLineBreak || strings.ContainsAny(needle, "\r\n")
	}
	for i, c := range candidates {
		canonical := normalizeAssetKey(c.Name)
		if ext := strings.ToLower(path.Ext(canonical)); canonical != "" && ext != "" {
			extSeen[ext] = true
			add(m.raw, canonical, i)
			add(m.decoded, canonical, i)
			variants, seen := []string{c.Name}, map[string]bool{canonical: true}
			if utf8.ValidString(c.Name) && !isASCII(c.Name) {
				variants = append(variants, norm.NFC.String(c.Name), norm.NFD.String(c.Name))
			}
			for _, v := range variants {
				for _, enc := range []string{strings.ToLower(encodePathSegmentLikeJS(v)), strings.ToLower(url.PathEscape(v))} {
					if !seen[enc] {
						seen[enc] = true
						add(m.raw, enc, i)
					}
				}
			}
		}
	}
	m.exts = slices.Sorted(maps.Keys(extSeen))
	return m
}

func isASCIIAlpha(b byte) bool         { return b|0x20 >= 'a' && b|0x20 <= 'z' }
func isASCIIAlphaNum(b byte) bool      { return isASCIIAlpha(b) || (b >= '0' && b <= '9') }
func isAssetLeftBoundary(b byte) bool  { return strings.IndexByte("/\\(\"'<[{,; \t\n\r:=", b) >= 0 }
func isAssetRightBoundary(b byte) bool { return strings.IndexByte(")\"'>]},;#? \t\n\r|", b) >= 0 }

func (m *assetReferenceMatcher) scan(text string, table map[string][]int, out []int) []int {
	if len(table) == 0 || text == "" {
		return out
	}
	for offset := 0; ; {
		rel := strings.IndexByte(text[offset:], '.')
		if rel < 0 {
			return out
		}
		dot := offset + rel
		if offset = dot + 1; dot == 0 || dot+1 >= len(text) || !isASCIIAlpha(text[dot+1]) {
			continue
		}
		end := 0
		for _, ext := range m.exts {
			if e := dot + len(ext); e <= len(text) && (e == len(text) || isAssetRightBoundary(text[e])) && strings.EqualFold(text[dot:e], ext) {
				end = e
				break
			}
		}
		for start, limit := dot-1, max(0, end-m.maxLen*4); end > 0 && start >= limit; start-- {
			if c := text[start]; c == '/' || (!m.hasLineBreak && (c == '\n' || c == '\r')) {
				break
			}
			if start == 0 || isAssetLeftBoundary(text[start-1]) {
				out = append(out, table[normalizeAssetKey(text[start:end])]...)
			}
		}
	}
}

func unhex(c byte) int {
	if '0' <= c && c <= '9' {
		return int(c - '0')
	} else if 'a' <= c|0x20 && c|0x20 <= 'f' {
		return int((c|0x20)-'a') + 10
	}
	return -1
}
func decodeAssetText(s string, backslash, percent, entities bool) string {
	var b strings.Builder
	b.Grow(len(s))
	for i := 0; i < len(s); {
		if backslash && s[i] == '\\' && i+1 < len(s) {
			if c := s[i+1]; (c >= '!' && c <= '/') || (c >= ':' && c <= '@') || (c >= '[' && c <= '`') || (c >= '{' && c <= '~') {
				b.WriteByte(c)
				i += 2
				continue
			}
		}
		if percent && s[i] == '%' && i+2 < len(s) && unhex(s[i+1]) >= 0 && unhex(s[i+2]) >= 0 {
			b.WriteByte(byte(unhex(s[i+1])<<4 | unhex(s[i+2])))
			i += 3
			continue
		}
		if entities && s[i] == '&' {
			end := i + 1
			if end < len(s) && s[end] == '#' {
				end++
			}
			for end < len(s) && isASCIIAlphaNum(s[end]) {
				end++
			}
			if end < len(s) && s[end] == ';' {
				end++
			}
			if end > i+1 {
				b.WriteString(html.UnescapeString(s[i:end]))
				i = end
				continue
			}
		}
		b.WriteByte(s[i])
		i++
	}
	return b.String()
}
func unescapeCommonMarkPunctuation(s string) string { return decodeAssetText(s, true, false, false) }
func decodePercentTolerant(s string) string         { return decodeAssetText(s, false, true, false) }

func (m *assetReferenceMatcher) findReferenced(text string) []int {
	matched := m.scan(text, m.raw, nil)
	if !strings.ContainsAny(text, "&\\%") || len(m.decoded) == 0 {
		return matched
	}
	segments := []string{text}
	if !m.hasLineBreak {
		segments = strings.Split(text, "\n")
	}
	for _, seg := range segments {
		if strings.ContainsAny(seg, "&\\%") {
			u := seg
			if strings.ContainsRune(u, '&') {
				u = html.UnescapeString(u)
			}
			u = unescapeCommonMarkPunctuation(u)
			for i, view := range []string{u, decodeAssetText(seg, true, true, true), decodePercentTolerant(u)} {
				if view != seg && (i == 0 || view != u) {
					matched = m.scan(view, m.decoded, matched)
				}
			}
		}
	}
	return matched
}

func encodePathSegmentLikeJS(s string) string {
	var b strings.Builder
	for i := range len(s) {
		if c := s[i]; isASCIIAlphaNum(c) || c == '-' || c == '_' || c == '.' || c == '~' {
			b.WriteByte(c)
		} else {
			fmt.Fprintf(&b, "%%%02X", c)
		}
	}
	return b.String()
}

func (a *Assets) TrashUnusedImages(paths []string, generation int) (TrashUnusedResult, error) {
	return withRoot(a.workspace, generation, true, func(root string, rootFS *os.Root) (TrashUnusedResult, error) {
		res, seen, resolved := TrashUnusedResult{Trashed: []string{}, Failed: []TrashUnusedFailure{}}, map[string]bool{}, []string(nil)
		for _, rel := range paths {
			target, info, err := resolveTreeEntryIn(root, rootFS, rel)
			if _, ok := imageContentType(path.Base(target)); err != nil || !ok || !strings.EqualFold(path.Dir(target), assetsFolder) || !info.Mode().IsRegular() {
				return TrashUnusedResult{}, cmpError(err, fmt.Errorf("%w: %q", errNotAssetImage, rel))
			}
			if !seen[target] {
				seen[target], resolved = true, append(resolved, target)
			}
		}
		for _, target := range resolved {
			if err := trashWorkspaceItem(filepath.Join(root, filepath.FromSlash(target))); err != nil {
				res.Failed = append(res.Failed, TrashUnusedFailure{Path: target, Error: err.Error()})
			} else {
				res.Trashed = append(res.Trashed, target)
			}
		}
		return res, nil
	})
}
