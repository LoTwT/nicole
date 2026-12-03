package app

import (
	"errors"
	"fmt"
	"html"
	"io/fs"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	maxUnusedScanFiles      = 2000
	maxUnusedScanFileBytes  = 2 * 1024 * 1024
	maxUnusedScanTotalBytes = 32 * 1024 * 1024
)

var errNotAssetImage = errors.New("assets: path is not an image inside assets")

// UnusedImageEntry describes one unreferenced image inside workspace `assets/`.
type UnusedImageEntry struct {
	Path       string `json:"path"`
	Name       string `json:"name"`
	Size       int64  `json:"size"`
	ModifiedAt string `json:"modifiedAt"`
}

// UnusedImagesReport summarizes an explicit unused-image scan for the current
// workspace. When BlockedReason is non-empty, Unused is empty so incomplete
// scans never misclassify referenced images.
type UnusedImagesReport struct {
	Unused          []UnusedImageEntry `json:"unused"`
	TotalAssets     int                `json:"totalAssets"`
	ScannedMarkdown int                `json:"scannedMarkdown"`
	BlockedReason   string             `json:"blockedReason,omitempty"`
}

// TrashUnusedFailure records a single asset file that failed to move to trash.
type TrashUnusedFailure struct {
	Path  string `json:"path"`
	Error string `json:"error"`
}

// TrashUnusedResult reports per-file outcomes so partial failures never lose
// track of items that were already moved to the system trash.
type TrashUnusedResult struct {
	Trashed []string             `json:"trashed"`
	Failed  []TrashUnusedFailure `json:"failed"`
}

// ScanUnusedImages inspects `<root>/assets/` and all visible workspace
// Markdown files (applying unsavedOverrides for open dirty tabs) to find
// unreferenced images. It fails closed whenever any Markdown file cannot be
// verified so referenced images are never reported as unused.
func (a *Assets) ScanUnusedImages(generation int, unsavedOverrides map[string]string) (UnusedImagesReport, error) {
	root, err := a.workspace.currentRoot(generation)
	if err != nil {
		return UnusedImagesReport{}, err
	}
	rootFS, err := os.OpenRoot(root)
	if err != nil {
		return UnusedImagesReport{}, err
	}
	defer rootFS.Close()

	assetsInfo, err := rootFS.Lstat(assetsFolder)
	if errors.Is(err, fs.ErrNotExist) {
		return UnusedImagesReport{Unused: []UnusedImageEntry{}}, nil
	}
	if err != nil {
		return UnusedImagesReport{}, err
	}
	if assetsInfo.Mode()&os.ModeSymlink != 0 || !assetsInfo.IsDir() {
		return UnusedImagesReport{
			Unused:        []UnusedImageEntry{},
			BlockedReason: "assets 不是普通文件夹，已跳过扫描",
		}, nil
	}

	assetsDir, err := rootFS.Open(assetsFolder)
	if err != nil {
		return UnusedImagesReport{}, err
	}
	entries, err := assetsDir.ReadDir(-1)
	assetsDir.Close()
	if err != nil {
		return UnusedImagesReport{}, err
	}

	candidates := make([]UnusedImageEntry, 0, len(entries))
	for _, entry := range entries {
		name := entry.Name()
		if strings.HasPrefix(name, ".") {
			continue
		}
		if _, ok := imageContentType(name); !ok {
			continue
		}
		rel := path.Join(assetsFolder, name)
		info, err := rootFS.Lstat(rel)
		if err != nil || !info.Mode().IsRegular() {
			continue
		}
		candidates = append(candidates, UnusedImageEntry{
			Path:       rel,
			Name:       name,
			Size:       info.Size(),
			ModifiedAt: info.ModTime().UTC().Format(time.RFC3339),
		})
	}
	sort.Slice(candidates, func(i, j int) bool {
		return candidates[i].Path < candidates[j].Path
	})

	report := UnusedImagesReport{
		Unused:      []UnusedImageEntry{},
		TotalAssets: len(candidates),
	}
	if len(candidates) == 0 {
		return report, nil
	}

	if len(unsavedOverrides) > maxUnusedScanFiles {
		report.BlockedReason = fmt.Sprintf("未保存标签数量超过 %d 个，为避免误删已取消扫描", maxUnusedScanFiles)
		return report, nil
	}

	mdFiles, err := listMarkdownFiles(rootFS)
	if err != nil {
		return UnusedImagesReport{}, err
	}
	if len(mdFiles) > maxUnusedScanFiles {
		report.BlockedReason = fmt.Sprintf("工作区 Markdown 文件超过 %d 个，为避免误删已取消扫描", maxUnusedScanFiles)
		return report, nil
	}

	used := make([]bool, len(candidates))
	remaining := len(candidates)
	totalBytes := 0
	seenOverride := make(map[string]bool, len(unsavedOverrides))

	scanText := func(text string) {
		if remaining == 0 || text == "" {
			return
		}
		views := buildAssetReferenceViews(text)
		for i, candidate := range candidates {
			if used[i] {
				continue
			}
			if views.referencesAsset(candidate.Name) {
				used[i] = true
				remaining--
			}
		}
	}

	for _, file := range mdFiles {
		if override, ok := unsavedOverrides[file]; ok {
			seenOverride[file] = true
			if len(override) > maxUnusedScanFileBytes {
				report.BlockedReason = fmt.Sprintf("%s 的未保存内容超过扫描上限，为避免误删已取消扫描", file)
				return report, nil
			}
			totalBytes += len(override)
			if totalBytes > maxUnusedScanTotalBytes {
				report.BlockedReason = "工作区 Markdown 总大小超过扫描上限，为避免误删已取消扫描"
				return report, nil
			}
			report.ScannedMarkdown++
			scanText(override)
			continue
		}
		data, err := readRegularFile(rootFS, file, maxUnusedScanFileBytes, func() bool { return false })
		if err != nil {
			report.BlockedReason = fmt.Sprintf("无法完整读取 %s，为避免误删已取消扫描", file)
			return report, nil
		}
		if !utf8.Valid(data) {
			report.BlockedReason = fmt.Sprintf("%s 不是有效的 UTF-8 文本，为避免误删已取消扫描", file)
			return report, nil
		}
		totalBytes += len(data)
		if totalBytes > maxUnusedScanTotalBytes {
			report.BlockedReason = "工作区 Markdown 总大小超过扫描上限，为避免误删已取消扫描"
			return report, nil
		}
		report.ScannedMarkdown++
		scanText(string(data))
	}

	// Scan any extra unsaved open tabs (e.g. unsaved new files not yet on disk).
	for key, override := range unsavedOverrides {
		if seenOverride[key] {
			continue
		}
		if len(override) > maxUnusedScanFileBytes {
			report.BlockedReason = fmt.Sprintf("%s 的未保存内容超过扫描上限，为避免误删已取消扫描", key)
			return report, nil
		}
		totalBytes += len(override)
		if totalBytes > maxUnusedScanTotalBytes {
			report.BlockedReason = "工作区 Markdown 总大小超过扫描上限，为避免误删已取消扫描"
			return report, nil
		}
		report.ScannedMarkdown++
		scanText(override)
	}

	for i, candidate := range candidates {
		if !used[i] {
			report.Unused = append(report.Unused, candidate)
		}
	}
	return report, nil
}

type assetReferenceViews struct {
	rawLower     string
	decodedLower string
}

// buildAssetReferenceViews creates both a raw lowercase view and a normalized
// lowercase view with HTML entities, CommonMark punctuation escapes, and valid
// percent-escapes decoded. Checking both views guarantees zero false negatives
// across encodePathSegment (`%40`, `%28`, `%29`), partial percent-encoding
// (`截图%201.png`), CommonMark backslash escapes (`shot\ \(1\).png`), and HTML
// attributes (`a&amp;b.png`).
func buildAssetReferenceViews(text string) assetReferenceViews {
	rawLower := strings.ToLower(text)
	unescaped := html.UnescapeString(text)
	unescaped = unescapeCommonMarkPunctuation(unescaped)
	decoded := decodePercentTolerant(unescaped)
	decodedLower := strings.ToLower(decoded)
	return assetReferenceViews{
		rawLower:     rawLower,
		decodedLower: decodedLower,
	}
}

func (v assetReferenceViews) referencesAsset(name string) bool {
	lowerName := strings.ToLower(name)
	if containsBoundedToken(v.rawLower, lowerName) || containsBoundedToken(v.decodedLower, lowerName) {
		return true
	}
	nicoleEncoded := strings.ToLower(encodePathSegmentLikeJS(name))
	if nicoleEncoded != lowerName && containsBoundedToken(v.rawLower, nicoleEncoded) {
		return true
	}
	goEncoded := strings.ToLower(url.PathEscape(name))
	if goEncoded != lowerName && goEncoded != nicoleEncoded && containsBoundedToken(v.rawLower, goEncoded) {
		return true
	}
	return false
}

// encodePathSegmentLikeJS mirrors src/app/paths.ts `encodePathSegment`
// (`encodeURIComponent(part)` plus `[!'()*]`).
func encodePathSegmentLikeJS(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for i := 0; i < len(s); i++ {
		c := s[i]
		if (c >= 'A' && c <= 'Z') ||
			(c >= 'a' && c <= 'z') ||
			(c >= '0' && c <= '9') ||
			c == '-' || c == '_' || c == '.' || c == '~' {
			b.WriteByte(c)
		} else {
			fmt.Fprintf(&b, "%%%02X", c)
		}
	}
	return b.String()
}

func isASCIIPunctuation(b byte) bool {
	return (b >= '!' && b <= '/') ||
		(b >= ':' && b <= '@') ||
		(b >= '[' && b <= '`') ||
		(b >= '{' && b <= '~')
}

func unescapeCommonMarkPunctuation(s string) string {
	if !strings.ContainsRune(s, '\\') {
		return s
	}
	var b strings.Builder
	b.Grow(len(s))
	for i := 0; i < len(s); i++ {
		if s[i] == '\\' && i+1 < len(s) && isASCIIPunctuation(s[i+1]) {
			b.WriteByte(s[i+1])
			i++
			continue
		}
		b.WriteByte(s[i])
	}
	return b.String()
}

// decodePercentTolerant decodes every valid `%XX` hex byte sequence while
// leaving malformed `%` sequences literal.
func decodePercentTolerant(s string) string {
	if !strings.ContainsRune(s, '%') {
		return s
	}
	out := make([]byte, 0, len(s))
	for i := 0; i < len(s); i++ {
		if s[i] == '%' && i+2 < len(s) {
			if val, err := strconv.ParseUint(s[i+1:i+3], 16, 8); err == nil {
				out = append(out, byte(val))
				i += 2
				continue
			}
		}
		out = append(out, s[i])
	}
	return string(out)
}

func containsBoundedToken(haystack, needle string) bool {
	if needle == "" {
		return false
	}
	offset := 0
	for {
		idx := strings.Index(haystack[offset:], needle)
		if idx == -1 {
			return false
		}
		start := offset + idx
		end := start + len(needle)
		leftOK := start == 0 || isAssetLeftBoundary(haystack[start-1])
		rightOK := end == len(haystack) || isAssetRightBoundary(haystack[end])
		if leftOK && rightOK {
			return true
		}
		offset = start + 1
	}
}

func isAssetLeftBoundary(b byte) bool {
	switch b {
	case '/', '\\', '(', '"', '\'', '<', '[', '{', ',', ';', ' ', '\t', '\n', '\r', ':', '=':
		return true
	default:
		return false
	}
}

func isAssetRightBoundary(b byte) bool {
	switch b {
	case ')', '"', '\'', '>', ']', '}', ',', ';', '#', '?', ' ', '\t', '\n', '\r', '|':
		return true
	default:
		return false
	}
}

// TrashUnusedImages moves selected unreferenced image files inside `<root>/assets/`
// to the system trash. Every path is validated before any file is moved, and
// per-file trash errors are returned in Failed alongside Trashed so partial
// progress is preserved.
func (a *Assets) TrashUnusedImages(paths []string, generation int) (TrashUnusedResult, error) {
	a.workspace.referenceMu.Lock()
	defer a.workspace.referenceMu.Unlock()

	root, err := a.workspace.currentRoot(generation)
	if err != nil {
		return TrashUnusedResult{}, err
	}
	result := TrashUnusedResult{
		Trashed: []string{},
		Failed:  []TrashUnusedFailure{},
	}
	if len(paths) == 0 {
		return result, nil
	}

	resolved := make([]string, 0, len(paths))
	seen := make(map[string]bool, len(paths))
	for _, rel := range paths {
		target, info, err := resolveTreeEntry(root, rel)
		if err != nil {
			return TrashUnusedResult{}, err
		}
		if path.Dir(target) != assetsFolder || !info.Mode().IsRegular() {
			return TrashUnusedResult{}, fmt.Errorf("%w: %q", errNotAssetImage, rel)
		}
		if _, ok := imageContentType(path.Base(target)); !ok {
			return TrashUnusedResult{}, fmt.Errorf("%w: %q", errNotAssetImage, rel)
		}
		if seen[target] {
			continue
		}
		seen[target] = true
		resolved = append(resolved, target)
	}

	for _, target := range resolved {
		if err := trashWorkspaceItem(filepath.Join(root, filepath.FromSlash(target))); err != nil {
			result.Failed = append(result.Failed, TrashUnusedFailure{
				Path:  target,
				Error: err.Error(),
			})
			continue
		}
		result.Trashed = append(result.Trashed, target)
	}
	return result, nil
}
