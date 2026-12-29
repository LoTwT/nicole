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
	"strings"
	"sync/atomic"
	"time"
	"unicode/utf8"
)

const (
	maxUnusedScanFiles      = 2000
	maxUnusedScanFileBytes  = 2 * 1024 * 1024
	maxUnusedScanTotalBytes = 32 * 1024 * 1024
)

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

	matcher := newAssetReferenceMatcher(candidates)
	used := make([]atomic.Bool, len(candidates))
	var remaining atomic.Int32
	remaining.Store(int32(len(candidates)))
	totalBytes := 0
	seenOverride := make(map[string]bool, len(unsavedOverrides))

	markUsed := func(indices []int) {
		for _, idx := range indices {
			if used[idx].CompareAndSwap(false, true) {
				remaining.Add(-1)
			}
		}
	}

	type diskFileTask struct {
		file string
		pos  int
	}
	type diskFileResult struct {
		size          int
		blockedReason string
	}

	scanOverride := func(file, override string) bool {
		if len(override) > maxUnusedScanFileBytes {
			report.BlockedReason = fmt.Sprintf("%s 的未保存内容超过扫描上限，为避免误删已取消扫描", file)
			return false
		}
		totalBytes += len(override)
		if totalBytes > maxUnusedScanTotalBytes {
			report.BlockedReason = "工作区 Markdown 总大小超过扫描上限，为避免误删已取消扫描"
			return false
		}
		report.ScannedMarkdown++
		if remaining.Load() > 0 && override != "" {
			markUsed(matcher.findReferenced(override))
		}
		return true
	}

	diskTasks := make([]diskFileTask, 0, len(mdFiles))
	diskResults := make([]diskFileResult, len(mdFiles))
	for pos, file := range mdFiles {
		if override, ok := unsavedOverrides[file]; ok {
			seenOverride[file] = true
			if !scanOverride(file, override) {
				return report, nil
			}
			continue
		}
		diskTasks = append(diskTasks, diskFileTask{file: file, pos: pos})
	}

	extraOverrideKeys := make([]string, 0, len(unsavedOverrides))
	for key := range unsavedOverrides {
		if !seenOverride[key] {
			extraOverrideKeys = append(extraOverrideKeys, key)
		}
	}
	sort.Strings(extraOverrideKeys)
	for _, key := range extraOverrideKeys {
		if !scanOverride(key, unsavedOverrides[key]) {
			return report, nil
		}
	}

	if len(diskTasks) > 0 {
		dirCache := newVerifiedDirCache(rootFS)
		defer dirCache.close()
		var scannedBytes atomic.Int64
		scannedBytes.Store(int64(totalBytes))
		var stopWorkers atomic.Bool
		runParallel(len(diskTasks), stopWorkers.Load, func(idx int, scratch *[]byte) bool {
			task := diskTasks[idx]
			data, err := readRegularFileCached(dirCache, task.file, maxUnusedScanFileBytes, stopWorkers.Load, (*scratch)[:0])
			if err != nil {
				if stopWorkers.Load() {
					return false
				}
				diskResults[task.pos].blockedReason = fmt.Sprintf("无法完整读取 %s，为避免误删已取消扫描", task.file)
				stopWorkers.Store(true)
				return false
			}
			if cap(data) <= 512*1024 {
				*scratch = data
			}
			if !utf8.Valid(data) {
				diskResults[task.pos].blockedReason = fmt.Sprintf("%s 不是有效的 UTF-8 文本，为避免误删已取消扫描", task.file)
				stopWorkers.Store(true)
				return false
			}
			diskResults[task.pos].size = len(data)
			if scannedBytes.Add(int64(len(data))) > maxUnusedScanTotalBytes {
				stopWorkers.Store(true)
				return false
			}
			if remaining.Load() > 0 && len(data) > 0 {
				markUsed(matcher.findReferenced(string(data)))
			}
			return true
		})
	}

	for _, task := range diskTasks {
		res := diskResults[task.pos]
		if res.blockedReason != "" {
			report.BlockedReason = res.blockedReason
			return report, nil
		}
		totalBytes += res.size
		if totalBytes > maxUnusedScanTotalBytes {
			report.BlockedReason = "工作区 Markdown 总大小超过扫描上限，为避免误删已取消扫描"
			return report, nil
		}
		report.ScannedMarkdown++
	}

	for i, candidate := range candidates {
		if !used[i].Load() {
			report.Unused = append(report.Unused, candidate)
		}
	}
	return report, nil
}

type assetExtensionBucket struct {
	ext      string
	minLen   int
	maxLen   int
	byNeedle map[string][]int
}

type assetReferenceMatcher struct {
	rawByExt      map[string]*assetExtensionBucket
	decodedByExt  map[string]*assetExtensionBucket
	extLengths    []int
	maxDecodedLen int
}

func newAssetReferenceMatcher(candidates []UnusedImageEntry) *assetReferenceMatcher {
	rawMap := make(map[string]map[string][]int)
	decodedMap := make(map[string]map[string][]int)
	extLenSeen := make(map[int]struct{})

	add := func(target map[string]map[string][]int, ext, needle string, index int) {
		if needle == "" || ext == "" {
			return
		}
		extLenSeen[len(ext)] = struct{}{}
		byNeedle := target[ext]
		if byNeedle == nil {
			byNeedle = make(map[string][]int)
			target[ext] = byNeedle
		}
		byNeedle[needle] = append(byNeedle[needle], index)
	}

	for i, candidate := range candidates {
		lowerName := strings.ToLower(candidate.Name)
		ext := strings.ToLower(path.Ext(lowerName))
		add(rawMap, ext, lowerName, i)
		add(decodedMap, ext, lowerName, i)
		nicoleEncoded := strings.ToLower(encodePathSegmentLikeJS(candidate.Name))
		if nicoleEncoded != lowerName {
			add(rawMap, ext, nicoleEncoded, i)
		}
		goEncoded := strings.ToLower(url.PathEscape(candidate.Name))
		if goEncoded != lowerName && goEncoded != nicoleEncoded {
			add(rawMap, ext, goEncoded, i)
		}
	}

	buildBuckets := func(source map[string]map[string][]int) (map[string]*assetExtensionBucket, int) {
		buckets := make(map[string]*assetExtensionBucket, len(source))
		globalMax := 0
		for ext, byNeedle := range source {
			minLen, maxLen := 0, 0
			for needle := range byNeedle {
				n := len(needle)
				if minLen == 0 || n < minLen {
					minLen = n
				}
				if n > maxLen {
					maxLen = n
				}
			}
			if maxLen > globalMax {
				globalMax = maxLen
			}
			buckets[ext] = &assetExtensionBucket{
				ext:      ext,
				minLen:   minLen,
				maxLen:   maxLen,
				byNeedle: byNeedle,
			}
		}
		return buckets, globalMax
	}

	rawByExt, _ := buildBuckets(rawMap)
	decodedByExt, maxDecodedLen := buildBuckets(decodedMap)
	extLengths := make([]int, 0, len(extLenSeen))
	for l := range extLenSeen {
		extLengths = append(extLengths, l)
	}
	sort.Ints(extLengths)

	return &assetReferenceMatcher{
		rawByExt:      rawByExt,
		decodedByExt:  decodedByExt,
		extLengths:    extLengths,
		maxDecodedLen: maxDecodedLen,
	}
}

func foldASCIIByte(b byte) byte {
	if b >= 'A' && b <= 'Z' {
		return b + ('a' - 'A')
	}
	return b
}

func lowerWindow(text string, start, end int, scratch []byte) string {
	n := end - start
	hasNonASCII := false
	hasUpper := false
	for i := start; i < end; i++ {
		c := text[i]
		if c >= 0x80 {
			hasNonASCII = true
			break
		}
		if c >= 'A' && c <= 'Z' {
			hasUpper = true
		}
	}
	if hasNonASCII {
		return strings.ToLower(text[start:end])
	}
	if !hasUpper {
		return text[start:end]
	}
	buf := scratch
	if n > len(buf) {
		buf = make([]byte, n)
	} else {
		buf = buf[:n]
	}
	for i := 0; i < n; i++ {
		buf[i] = foldASCIIByte(text[start+i])
	}
	return string(buf)
}

func isASCIIAlpha(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z')
}

func matchExtensionAtDot(text string, dot int, extLengths []int, byExt map[string]*assetExtensionBucket) (*assetExtensionBucket, int) {
	if dot+1 >= len(text) || !isASCIIAlpha(text[dot+1]) {
		return nil, 0
	}
	var extBuf [8]byte
	for _, extLen := range extLengths {
		end := dot + extLen
		if end > len(text) {
			break
		}
		if end < len(text) && !isAssetRightBoundary(text[end]) {
			continue
		}
		if extLen > len(extBuf) {
			if b, ok := byExt[strings.ToLower(text[dot:end])]; ok {
				return b, end
			}
			continue
		}
		extBuf[0] = '.'
		validASCII := true
		for i := 1; i < extLen; i++ {
			c := text[dot+i]
			if c >= 0x80 {
				validASCII = false
				break
			}
			extBuf[i] = foldASCIIByte(c)
		}
		if !validASCII {
			continue
		}
		if b, ok := byExt[string(extBuf[:extLen])]; ok {
			return b, end
		}
	}
	return nil, 0
}

func scanAssetAnchor(text string, extLengths []int, byExt map[string]*assetExtensionBucket, out []int) []int {
	if len(byExt) == 0 || len(text) == 0 {
		return out
	}
	var scratch [256]byte
	offset := 0
	for {
		rel := strings.IndexByte(text[offset:], '.')
		if rel < 0 {
			break
		}
		dot := offset + rel
		offset = dot + 1
		bucket, end := matchExtensionAtDot(text, dot, extLengths, byExt)
		if bucket == nil {
			continue
		}
		wideStart := max(0, end-bucket.maxLen*3)
		hasNonASCII := !isASCII(text[wideStart:end])
		minStart := max(0, end-bucket.maxLen)
		maxStart := end - bucket.minLen
		if hasNonASCII {
			minStart = wideStart
			maxStart = end - max(1, bucket.minLen/3)
		}
		if maxStart < minStart {
			continue
		}
		for start := maxStart; start >= minStart; start-- {
			if start == 0 || isAssetLeftBoundary(text[start-1]) {
				candidate := lowerWindow(text, start, end, scratch[:])
				if indices, ok := bucket.byNeedle[candidate]; ok {
					out = append(out, indices...)
				}
			}
		}
	}
	return out
}

func hasEncodedDotMarker(text string) bool {
	if strings.Contains(text, "&#") ||
		strings.Contains(text, "&period;") ||
		strings.Contains(text, "&percnt;") {
		return true
	}
	offset := 0
	for {
		idx := strings.IndexByte(text[offset:], '%')
		if idx < 0 {
			return false
		}
		pos := offset + idx
		if pos+2 < len(text) && text[pos+1] == '2' && (text[pos+2] == 'e' || text[pos+2] == 'E') {
			return true
		}
		offset = pos + 1
	}
}

func decodeAssetView(text string) string {
	unescaped := text
	if strings.ContainsRune(unescaped, '&') {
		unescaped = html.UnescapeString(unescaped)
	}
	unescaped = unescapeCommonMarkPunctuation(unescaped)
	return decodePercentTolerant(unescaped)
}

func (m *assetReferenceMatcher) findReferenced(text string) []int {
	matched := scanAssetAnchor(text, m.extLengths, m.rawByExt, nil)
	if !strings.ContainsAny(text, "&\\%") || len(m.decodedByExt) == 0 {
		return matched
	}
	if hasEncodedDotMarker(text) {
		decoded := decodeAssetView(text)
		if decoded != text {
			matched = scanAssetAnchor(decoded, m.extLengths, m.decodedByExt, matched)
		}
		return matched
	}
	maxWindow := m.maxDecodedLen*9 + 64
	offset := 0
	for {
		rel := strings.IndexByte(text[offset:], '.')
		if rel < 0 {
			break
		}
		dot := offset + rel
		offset = dot + 1
		tailLimit := min(len(text), dot+36)
		tailEnd := dot + 1
		for tailEnd < tailLimit {
			c := text[tailEnd]
			if c == '\n' || c == '\r' || c == ' ' || c == '\t' {
				break
			}
			tailEnd++
		}
		if tailEnd == dot+1 {
			continue
		}
		bucket, extEnd := matchExtensionAtDot(text, dot, m.extLengths, m.decodedByExt)
		if bucket == nil && !strings.ContainsAny(text[dot+1:tailEnd], "&\\%") {
			continue
		}
		if bucket != nil {
			tailEnd = extEnd
		}
		winStart := max(0, dot-maxWindow)
		if nl := strings.LastIndexByte(text[winStart:dot], '\n'); nl >= 0 {
			winStart += nl + 1
		}
		if !strings.ContainsAny(text[winStart:tailEnd], "&\\%") {
			continue
		}
		seg := text[winStart:tailEnd]
		decoded := decodeAssetView(seg)
		if decoded != seg {
			matched = scanAssetAnchor(decoded, m.extLengths, m.decodedByExt, matched)
		}
	}
	return matched
}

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

func hexNibble(b byte) (byte, bool) {
	switch {
	case b >= '0' && b <= '9':
		return b - '0', true
	case b >= 'a' && b <= 'f':
		return b - 'a' + 10, true
	case b >= 'A' && b <= 'F':
		return b - 'A' + 10, true
	default:
		return 0, false
	}
}

func decodePercentTolerant(s string) string {
	if !strings.ContainsRune(s, '%') {
		return s
	}
	out := make([]byte, 0, len(s))
	for i := 0; i < len(s); i++ {
		if s[i] == '%' && i+2 < len(s) {
			if hi, ok1 := hexNibble(s[i+1]); ok1 {
				if lo, ok2 := hexNibble(s[i+2]); ok2 {
					out = append(out, (hi<<4)|lo)
					i += 2
					continue
				}
			}
		}
		out = append(out, s[i])
	}
	return string(out)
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
