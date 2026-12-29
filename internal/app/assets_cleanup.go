package app

import (
	"errors"
	"fmt"
	"html"
	"io"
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

	"golang.org/x/text/unicode/norm"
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

func canonicalOverrideDocPath(key string) string {
	const prefix = "single:"
	if !strings.HasPrefix(key, prefix) {
		return key
	}
	rest := key[len(prefix):]
	colon := strings.IndexByte(rest, ':')
	if colon <= 0 || colon+1 >= len(rest) {
		return key
	}
	for i := 0; i < colon; i++ {
		if rest[i] < '0' || rest[i] > '9' {
			return key
		}
	}
	return rest[colon+1:]
}

func openSnippetMarkdownScan(rootFS *os.Root, maxAllowed int) (*os.Root, func(), []string, string) {
	nicoleDir, err := openVerifiedDir(rootFS, snippetsParentDir)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, nil, nil, ""
		}
		if errors.Is(err, errVerifiedNotDir) {
			return nil, nil, nil, ".nicole 不是普通文件夹，为避免误删已取消扫描"
		}
		return nil, nil, nil, "无法安全读取 .nicole，为避免误删已取消扫描"
	}

	snippetsRoot, err := openVerifiedDir(nicoleDir, snippetsDir)
	if err != nil {
		_ = nicoleDir.Close()
		if errors.Is(err, fs.ErrNotExist) {
			return nil, nil, nil, ""
		}
		if errors.Is(err, errVerifiedNotDir) {
			return nil, nil, nil, ".nicole/snippets 不是普通文件夹，为避免误删已取消扫描"
		}
		return nil, nil, nil, "无法安全读取 .nicole/snippets，为避免误删已取消扫描"
	}

	closeAll := func() {
		_ = snippetsRoot.Close()
		_ = nicoleDir.Close()
	}

	dirFile, err := snippetsRoot.Open(".")
	if err != nil {
		closeAll()
		return nil, nil, nil, "无法安全读取 .nicole/snippets，为避免误删已取消扫描"
	}

	names := make([]string, 0, 16)
	for {
		entries, readErr := dirFile.ReadDir(64)
		for _, entry := range entries {
			if !isMarkdownName(entry.Name()) {
				continue
			}
			names = append(names, entry.Name())
			if len(names) > maxAllowed {
				_ = dirFile.Close()
				closeAll()
				return nil, nil, nil, fmt.Sprintf("工作区 Markdown 文件超过 %d 个，为避免误删已取消扫描", maxUnusedScanFiles)
			}
		}
		if errors.Is(readErr, io.EOF) {
			break
		}
		if readErr != nil {
			_ = dirFile.Close()
			closeAll()
			return nil, nil, nil, "无法安全读取 .nicole/snippets，为避免误删已取消扫描"
		}
	}
	_ = dirFile.Close()

	if len(names) == 0 {
		closeAll()
		return nil, nil, nil, ""
	}
	sort.Strings(names)
	return snippetsRoot, closeAll, names, ""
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

	snippetsRoot, closeSnippets, snippetNames, snippetBlocked := openSnippetMarkdownScan(rootFS, maxUnusedScanFiles-len(mdFiles))
	if closeSnippets != nil {
		defer closeSnippets()
	}
	if snippetBlocked != "" {
		report.BlockedReason = snippetBlocked
		return report, nil
	}

	knownDocs := make(map[string]struct{}, len(mdFiles)+len(snippetNames)+len(unsavedOverrides))
	for _, file := range mdFiles {
		knownDocs[file] = struct{}{}
	}
	for _, name := range snippetNames {
		knownDocs[path.Join(snippetsParentDir, snippetsDir, name)] = struct{}{}
	}

	overrideKeys := make([]string, 0, len(unsavedOverrides))
	for key := range unsavedOverrides {
		overrideKeys = append(overrideKeys, key)
	}
	sort.Strings(overrideKeys)
	for _, key := range overrideKeys {
		docPath := canonicalOverrideDocPath(key)
		if _, exists := knownDocs[docPath]; !exists {
			knownDocs[docPath] = struct{}{}
			if len(knownDocs) > maxUnusedScanFiles {
				report.BlockedReason = fmt.Sprintf("工作区 Markdown 文件超过 %d 个，为避免误删已取消扫描", maxUnusedScanFiles)
				return report, nil
			}
		}
	}

	matcher := newAssetReferenceMatcher(candidates)
	used := make([]atomic.Bool, len(candidates))
	var remaining atomic.Int32
	remaining.Store(int32(len(candidates)))
	var totalBytes int64

	markUsed := func(indices []int) {
		for _, idx := range indices {
			if used[idx].CompareAndSwap(false, true) {
				remaining.Add(-1)
			}
		}
	}

	for _, key := range overrideKeys {
		override := unsavedOverrides[key]
		docPath := canonicalOverrideDocPath(key)
		if len(override) > maxUnusedScanFileBytes {
			report.BlockedReason = fmt.Sprintf("%s 的未保存内容超过扫描上限，为避免误删已取消扫描", docPath)
			return report, nil
		}
		if !utf8.ValidString(override) {
			report.BlockedReason = fmt.Sprintf("%s 不是有效的 UTF-8 文本，为避免误删已取消扫描", docPath)
			return report, nil
		}
		totalBytes += int64(len(override))
		if totalBytes > maxUnusedScanTotalBytes {
			report.BlockedReason = "工作区 Markdown 总大小超过扫描上限，为避免误删已取消扫描"
			return report, nil
		}
		if remaining.Load() > 0 && override != "" {
			markUsed(matcher.findReferenced(override))
		}
	}

	for _, name := range snippetNames {
		relPath := path.Join(snippetsParentDir, snippetsDir, name)
		data, _, err := readVerifiedRegularLeaf(snippetsRoot, name, maxUnusedScanFileBytes, nil, nil)
		if err != nil {
			switch {
			case errors.Is(err, errFileReadLimit):
				report.BlockedReason = fmt.Sprintf("%s 超过扫描上限，为避免误删已取消扫描", relPath)
			case errors.Is(err, errVerifiedNotRegular):
				report.BlockedReason = fmt.Sprintf("%s 不是普通文件，为避免误删已取消扫描", relPath)
			default:
				report.BlockedReason = fmt.Sprintf("无法完整读取 %s，为避免误删已取消扫描", relPath)
			}
			return report, nil
		}
		if !utf8.Valid(data) {
			report.BlockedReason = fmt.Sprintf("%s 不是有效的 UTF-8 文本，为避免误删已取消扫描", relPath)
			return report, nil
		}
		totalBytes += int64(len(data))
		if totalBytes > maxUnusedScanTotalBytes {
			report.BlockedReason = "工作区 Markdown 总大小超过扫描上限，为避免误删已取消扫描"
			return report, nil
		}
		if remaining.Load() > 0 && len(data) > 0 {
			markUsed(matcher.findReferenced(string(data)))
		}
	}

	type diskFileResult struct {
		size          int64
		blockedReason string
	}
	diskResults := make([]diskFileResult, len(mdFiles))

	if len(mdFiles) > 0 {
		dirCache := newVerifiedDirCache(rootFS)
		defer dirCache.close()
		var scannedBytes atomic.Int64
		scannedBytes.Store(totalBytes)
		var stopWorkers atomic.Bool
		runParallel(len(mdFiles), stopWorkers.Load, func(idx int, scratch *[]byte) bool {
			file := mdFiles[idx]
			data, err := readRegularFileCached(dirCache, file, maxUnusedScanFileBytes, stopWorkers.Load, (*scratch)[:0])
			if err != nil {
				if errors.Is(err, errSearchStopped) && stopWorkers.Load() {
					return false
				}
				if errors.Is(err, errFileReadLimit) {
					diskResults[idx].blockedReason = fmt.Sprintf("%s 超过扫描上限，为避免误删已取消扫描", file)
				} else {
					diskResults[idx].blockedReason = fmt.Sprintf("无法完整读取 %s，为避免误删已取消扫描", file)
				}
				stopWorkers.Store(true)
				return false
			}
			if cap(data) <= 512*1024 {
				*scratch = data
			}
			if !utf8.Valid(data) {
				diskResults[idx].blockedReason = fmt.Sprintf("%s 不是有效的 UTF-8 文本，为避免误删已取消扫描", file)
				stopWorkers.Store(true)
				return false
			}
			diskResults[idx].size = int64(len(data))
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

	for idx := range mdFiles {
		res := diskResults[idx]
		if res.blockedReason != "" {
			report.BlockedReason = res.blockedReason
			return report, nil
		}
		totalBytes += res.size
		if totalBytes > maxUnusedScanTotalBytes {
			report.BlockedReason = "工作区 Markdown 总大小超过扫描上限，为避免误删已取消扫描"
			return report, nil
		}
	}

	report.ScannedMarkdown = len(knownDocs)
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

func normalizeAssetKey(s string) string {
	if isASCII(s) {
		for i := 0; i < len(s); i++ {
			if s[i] >= 'A' && s[i] <= 'Z' {
				return strings.ToLower(s)
			}
		}
		return s
	}
	if !utf8.ValidString(s) {
		return strings.ToLower(s)
	}
	if !norm.NFC.IsNormalString(s) {
		s = norm.NFC.String(s)
	}
	lower := strings.ToLower(s)
	if !norm.NFC.IsNormalString(lower) {
		return norm.NFC.String(lower)
	}
	return lower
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
		canonical := normalizeAssetKey(candidate.Name)
		ext := strings.ToLower(path.Ext(canonical))
		add(rawMap, ext, canonical, i)
		add(decodedMap, ext, canonical, i)

		variants := []string{candidate.Name}
		if utf8.ValidString(candidate.Name) && !isASCII(candidate.Name) {
			if nfc := norm.NFC.String(candidate.Name); nfc != candidate.Name {
				variants = append(variants, nfc)
			}
			if nfd := norm.NFD.String(candidate.Name); nfd != candidate.Name && (len(variants) < 2 || nfd != variants[1]) {
				variants = append(variants, nfd)
			}
		}
		seenEncoded := map[string]bool{canonical: true}
		for _, variant := range variants {
			nicoleEncoded := strings.ToLower(encodePathSegmentLikeJS(variant))
			if !seenEncoded[nicoleEncoded] {
				seenEncoded[nicoleEncoded] = true
				add(rawMap, ext, nicoleEncoded, i)
			}
			goEncoded := strings.ToLower(url.PathEscape(variant))
			if !seenEncoded[goEncoded] {
				seenEncoded[goEncoded] = true
				add(rawMap, ext, goEncoded, i)
			}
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
		return normalizeAssetKey(text[start:end])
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

func isASCIIAlphaNum(b byte) bool {
	return isASCIIAlpha(b) || (b >= '0' && b <= '9')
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
		if dot == 0 {
			continue
		}
		bucket, end := matchExtensionAtDot(text, dot, extLengths, byExt)
		if bucket == nil {
			continue
		}
		wideStart := max(0, end-bucket.maxLen*4)
		hasNonASCII := !isASCII(text[wideStart:end])
		minStart := max(0, end-bucket.maxLen)
		maxStart := min(dot-1, end-bucket.minLen)
		if hasNonASCII {
			minStart = wideStart
			maxStart = min(dot-1, end-max(1, bucket.minLen/4))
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

func unescapeAssetMarkup(text string) string {
	unescaped := text
	if strings.ContainsRune(unescaped, '&') {
		unescaped = html.UnescapeString(unescaped)
	}
	return unescapeCommonMarkPunctuation(unescaped)
}

func decodeAssetViewSinglePass(s string) string {
	if !strings.ContainsAny(s, "&\\%") {
		return s
	}
	var b strings.Builder
	b.Grow(len(s))
	for i := 0; i < len(s); {
		switch s[i] {
		case '\\':
			if i+1 < len(s) && isASCIIPunctuation(s[i+1]) {
				b.WriteByte(s[i+1])
				i += 2
				continue
			}
			b.WriteByte(s[i])
			i++
		case '%':
			if i+2 < len(s) {
				if hi, ok1 := hexNibble(s[i+1]); ok1 {
					if lo, ok2 := hexNibble(s[i+2]); ok2 {
						b.WriteByte((hi << 4) | lo)
						i += 3
						continue
					}
				}
			}
			b.WriteByte(s[i])
			i++
		case '&':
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
			b.WriteByte(s[i])
			i++
		default:
			b.WriteByte(s[i])
			i++
		}
	}
	return b.String()
}

func (m *assetReferenceMatcher) scanDecodedViews(seg string, matched []int) []int {
	unescaped := unescapeAssetMarkup(seg)
	if unescaped != seg {
		matched = scanAssetAnchor(unescaped, m.extLengths, m.decodedByExt, matched)
	}
	singlePass := decodeAssetViewSinglePass(seg)
	if singlePass != seg && singlePass != unescaped {
		matched = scanAssetAnchor(singlePass, m.extLengths, m.decodedByExt, matched)
	}
	chained := decodePercentTolerant(unescaped)
	if chained != seg && chained != unescaped && chained != singlePass {
		matched = scanAssetAnchor(chained, m.extLengths, m.decodedByExt, matched)
	}
	return matched
}

func (m *assetReferenceMatcher) findReferenced(text string) []int {
	matched := scanAssetAnchor(text, m.extLengths, m.rawByExt, nil)
	if !strings.ContainsAny(text, "&\\%") || len(m.decodedByExt) == 0 {
		return matched
	}
	if hasEncodedDotMarker(text) {
		return m.scanDecodedViews(text, matched)
	}
	maxWindow := m.maxDecodedLen*16 + 128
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
		matched = m.scanDecodedViews(text[winStart:tailEnd], matched)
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
