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
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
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

	diskTasks := make([]diskFileTask, 0, len(mdFiles))
	diskResults := make([]diskFileResult, len(mdFiles))
	for pos, file := range mdFiles {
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
			if remaining.Load() > 0 && override != "" {
				markUsed(matcher.findReferenced(override))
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
		override := unsavedOverrides[key]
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
		if remaining.Load() > 0 && override != "" {
			markUsed(matcher.findReferenced(override))
		}
	}

	if len(diskTasks) > 0 {
		dirCache := newVerifiedDirCache(rootFS)
		defer dirCache.close()
		workers := runtime.GOMAXPROCS(0)
		if workers > len(diskTasks) {
			workers = len(diskTasks)
		}
		if workers < 1 {
			workers = 1
		}
		var nextTask atomic.Int64
		var scannedBytes atomic.Int64
		scannedBytes.Store(int64(totalBytes))
		var stopWorkers atomic.Bool
		var wg sync.WaitGroup
		wg.Add(workers)
		for w := 0; w < workers; w++ {
			go func() {
				defer wg.Done()
				var scratch []byte
				for {
					if stopWorkers.Load() {
						return
					}
					idx := int(nextTask.Add(1) - 1)
					if idx >= len(diskTasks) {
						return
					}
					task := diskTasks[idx]
					data, err := readRegularFileCached(dirCache, task.file, maxUnusedScanFileBytes, stopWorkers.Load, scratch[:0])
					if err != nil {
						if stopWorkers.Load() {
							return
						}
						diskResults[task.pos].blockedReason = fmt.Sprintf("无法完整读取 %s，为避免误删已取消扫描", task.file)
						stopWorkers.Store(true)
						return
					}
					if cap(data) <= 512*1024 {
						scratch = data
					}
					if !utf8.Valid(data) {
						diskResults[task.pos].blockedReason = fmt.Sprintf("%s 不是有效的 UTF-8 文本，为避免误删已取消扫描", task.file)
						stopWorkers.Store(true)
						return
					}
					diskResults[task.pos].size = len(data)
					if scannedBytes.Add(int64(len(data))) > maxUnusedScanTotalBytes {
						stopWorkers.Store(true)
						return
					}
					if remaining.Load() > 0 && len(data) > 0 {
						markUsed(matcher.findReferenced(string(data)))
					}
				}
			}()
		}
		wg.Wait()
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
	lengths  []int
	byNeedle map[string][]int
}

type assetReferenceMatcher struct {
	rawBuckets     []assetExtensionBucket
	decodedBuckets []assetExtensionBucket
}

func newAssetReferenceMatcher(candidates []UnusedImageEntry) *assetReferenceMatcher {
	rawMap := make(map[string]map[string][]int)
	decodedMap := make(map[string]map[string][]int)

	add := func(target map[string]map[string][]int, ext, needle string, index int) {
		if needle == "" || ext == "" {
			return
		}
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

	buildBuckets := func(source map[string]map[string][]int) []assetExtensionBucket {
		buckets := make([]assetExtensionBucket, 0, len(source))
		for ext, byNeedle := range source {
			seenLen := make(map[int]struct{}, len(byNeedle))
			lengths := make([]int, 0, len(byNeedle))
			for needle := range byNeedle {
				if _, ok := seenLen[len(needle)]; !ok {
					seenLen[len(needle)] = struct{}{}
					lengths = append(lengths, len(needle))
				}
			}
			sort.Ints(lengths)
			buckets = append(buckets, assetExtensionBucket{
				ext:      ext,
				lengths:  lengths,
				byNeedle: byNeedle,
			})
		}
		return buckets
	}

	return &assetReferenceMatcher{
		rawBuckets:     buildBuckets(rawMap),
		decodedBuckets: buildBuckets(decodedMap),
	}
}

func scanAssetBuckets(haystack string, buckets []assetExtensionBucket, out []int) []int {
	for i := range buckets {
		bucket := &buckets[i]
		ext := bucket.ext
		extLen := len(ext)
		offset := 0
		for {
			idx := strings.Index(haystack[offset:], ext)
			if idx < 0 {
				break
			}
			end := offset + idx + extLen
			if end == len(haystack) || isAssetRightBoundary(haystack[end]) {
				for _, needleLen := range bucket.lengths {
					start := end - needleLen
					if start < 0 {
						break
					}
					if start == 0 || isAssetLeftBoundary(haystack[start-1]) {
						if indices, ok := bucket.byNeedle[haystack[start:end]]; ok {
							out = append(out, indices...)
						}
					}
				}
			}
			offset = offset + idx + 1
		}
	}
	return out
}

func (m *assetReferenceMatcher) findReferenced(text string) []int {
	rawLower := strings.ToLower(text)
	matched := scanAssetBuckets(rawLower, m.rawBuckets, nil)
	if strings.ContainsAny(text, "&\\%") {
		unescaped := html.UnescapeString(text)
		unescaped = unescapeCommonMarkPunctuation(unescaped)
		decoded := decodePercentTolerant(unescaped)
		decodedLower := strings.ToLower(decoded)
		if decodedLower != rawLower {
			matched = scanAssetBuckets(decodedLower, m.decodedBuckets, matched)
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
