package app

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"unicode/utf8"

	"github.com/egoist/mygo"
)

const (
	searchMatchLimit = 1000

	searchSnippetLimit = 400
	searchSnippetLead  = 100

	searchCheckInterval = 4096
)

type SearchRequest struct {
	Generation    int    `json:"generation"`
	Query         string `json:"query"`
	CaseSensitive bool   `json:"caseSensitive"`
	Regex         bool   `json:"regex"`
}

type SearchMatch struct {
	Column                int    `json:"column"`
	Length                int    `json:"length"`
	Fingerprint           string `json:"fingerprint"`
	EndLine               int    `json:"endLine"`
	EndLineFingerprint    string `json:"endLineFingerprint"`
	StartsAtDocumentStart bool   `json:"startsAtDocumentStart"`
	StartsAtLineStart     bool   `json:"startsAtLineStart"`
	EndsAtDocumentEnd     bool   `json:"endsAtDocumentEnd"`
	EndsAtLineEnd         bool   `json:"endsAtLineEnd"`
	HighlightStart        int    `json:"highlightStart"`
	HighlightEnd          int    `json:"highlightEnd"`
}

type SearchPart struct {
	Type            string        `json:"type"`
	Path            string        `json:"path,omitempty"`
	Line            int           `json:"line,omitempty"`
	Text            string        `json:"text,omitempty"`
	LineFingerprint string        `json:"lineFingerprint,omitempty"`
	PrefixTruncated bool          `json:"prefixTruncated,omitempty"`
	SuffixTruncated bool          `json:"suffixTruncated,omitempty"`
	Matches         []SearchMatch `json:"matches,omitempty"`
	FileCount       int           `json:"fileCount,omitempty"`
	MatchCount      int           `json:"matchCount,omitempty"`
	Truncated       bool          `json:"truncated,omitempty"`
}

var errSearchStopped = errors.New("workspace: search stopped")

var errSearchSkip = errors.New("workspace: search skipped an ineligible path")

var errFileReadLimit = errors.New("workspace: file exceeds the read limit")

var (
	errVerifiedNotDir      = errors.New("workspace: entry is not a regular directory")
	errVerifiedDirChanged  = errors.New("workspace: directory changed while opening")
	errVerifiedNotRegular  = errors.New("workspace: entry is not a regular file")
	errVerifiedFileChanged = errors.New("workspace: file changed while reading")
)

func (w *Workspace) Search(ctx context.Context, request SearchRequest, parts *mygo.Channel[SearchPart]) error {
	if parts == nil {
		return errors.New("workspace: search needs a channel")
	}
	err := w.search(ctx, request, parts.Send)
	if err != nil && (errors.Is(err, mygo.ErrChannelClosed) || ctx.Err() != nil) {
		return nil
	}
	return err
}

func (w *Workspace) search(ctx context.Context, request SearchRequest, emit func(SearchPart) error) error {
	root, err := w.currentRoot(request.Generation)
	if err != nil {
		return err
	}
	if request.Query == "" {
		return errors.New("workspace: search needs a query")
	}
	matcher, err := compileSearchMatcher(request)
	if err != nil {
		return err
	}
	rootFS, err := os.OpenRoot(root)
	if err != nil {
		return err
	}
	defer rootFS.Close()

	stale := func() bool {
		currentRoot, generation := w.state.snapshot()
		return currentRoot != root || generation != request.Generation
	}
	return searchRootMatched(rootFS, matcher, emit, func() bool {
		return ctx.Err() != nil || stale()
	})
}

type searchMatcher struct {
	re               *regexp.Regexp
	literal          string
	literalBytes     []byte
	lowerASCII       string
	firstLower       byte
	firstUpper       byte
	caseSensitive    bool
	literalFast      bool
	needsUnicodeFold bool
	hasNewline       bool
}

func isASCIIString(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] >= 0x80 {
			return false
		}
	}
	return true
}

func isASCIIBytes(b []byte) bool {
	for i := 0; i < len(b); i++ {
		if b[i] >= 0x80 {
			return false
		}
	}
	return true
}

func compileSearchMatcher(request SearchRequest) (*searchMatcher, error) {
	pattern := request.Query
	if !request.Regex {
		pattern = regexp.QuoteMeta(pattern)
	}
	if !request.CaseSensitive {
		pattern = "(?i)" + pattern
	}
	re, err := regexp.Compile(pattern)
	if err != nil {
		return nil, fmt.Errorf("workspace: invalid search pattern: %w", err)
	}
	m := &searchMatcher{
		re:            re,
		caseSensitive: request.CaseSensitive,
		hasNewline:    strings.ContainsAny(request.Query, "\r\n"),
	}
	if !request.Regex && len(request.Query) > 0 {
		if request.CaseSensitive {
			m.literal = request.Query
			m.literalBytes = []byte(request.Query)
			m.literalFast = true
		} else if isASCIIString(request.Query) {
			lower := strings.ToLower(request.Query)
			m.lowerASCII = lower
			m.firstLower = lower[0]
			if lower[0] >= 'a' && lower[0] <= 'z' {
				m.firstUpper = lower[0] - ('a' - 'A')
			} else {
				m.firstUpper = lower[0]
			}
			m.needsUnicodeFold = strings.ContainsAny(lower, "ks")
			m.literalFast = true
		}
	}
	return m, nil
}

func indexCaseFoldByteSlice(b []byte, lower, upper byte) int {
	if lower == upper {
		return bytes.IndexByte(b, lower)
	}
	i1 := bytes.IndexByte(b, lower)
	i2 := bytes.IndexByte(b, upper)
	if i1 < 0 {
		return i2
	}
	if i2 < 0 || i1 < i2 {
		return i1
	}
	return i2
}

func hasASCIIFoldPrefixBytes(b []byte, lowerNeedle string) bool {
	if len(b) < len(lowerNeedle) {
		return false
	}
	for i := 0; i < len(lowerNeedle); i++ {
		c := b[i]
		if c >= 'A' && c <= 'Z' {
			c += 'a' - 'A'
		}
		if c != lowerNeedle[i] {
			return false
		}
	}
	return true
}

func (m *searchMatcher) mayMatchBytes(data []byte) bool {
	if !m.literalFast {
		if bytes.IndexByte(data, '\r') >= 0 {
			return true
		}
		return m.re.Match(data)
	}
	if m.hasNewline {
		return true
	}
	if m.caseSensitive {
		return bytes.Contains(data, m.literalBytes)
	}
	if m.needsUnicodeFold && !isASCIIBytes(data) {
		return true
	}
	needle := m.lowerASCII
	nLen := len(needle)
	offset := 0
	for offset+nLen <= len(data) {
		idx := indexCaseFoldByteSlice(data[offset:], m.firstLower, m.firstUpper)
		if idx < 0 {
			return false
		}
		pos := offset + idx
		if pos+nLen > len(data) {
			return false
		}
		if hasASCIIFoldPrefixBytes(data[pos:], needle) {
			return true
		}
		offset = pos + 1
	}
	return false
}

func indexCaseFoldByte(s string, lower, upper byte) int {
	if lower == upper {
		return strings.IndexByte(s, lower)
	}
	i1 := strings.IndexByte(s, lower)
	i2 := strings.IndexByte(s, upper)
	if i1 < 0 {
		return i2
	}
	if i2 < 0 || i1 < i2 {
		return i1
	}
	return i2
}

func hasASCIIFoldPrefix(s, lowerNeedle string) bool {
	if len(s) < len(lowerNeedle) {
		return false
	}
	for i := 0; i < len(lowerNeedle); i++ {
		b := s[i]
		if b >= 'A' && b <= 'Z' {
			b += 'a' - 'A'
		}
		if b != lowerNeedle[i] {
			return false
		}
	}
	return true
}

func (m *searchMatcher) hasMatch(text string) bool {
	if !m.literalFast {
		return m.re.FindStringIndex(text) != nil
	}
	if m.caseSensitive {
		return strings.Contains(text, m.literal)
	}
	if m.needsUnicodeFold && !isASCIIString(text) {
		return m.re.FindStringIndex(text) != nil
	}
	needle := m.lowerASCII
	nLen := len(needle)
	offset := 0
	for offset+nLen <= len(text) {
		idx := indexCaseFoldByte(text[offset:], m.firstLower, m.firstUpper)
		if idx < 0 {
			return false
		}
		pos := offset + idx
		if pos+nLen > len(text) {
			return false
		}
		if hasASCIIFoldPrefix(text[pos:], needle) {
			return true
		}
		offset = pos + 1
	}
	return false
}

func (m *searchMatcher) findAll(text string, limit int) [][2]int {
	if !m.literalFast {
		raw := m.re.FindAllStringIndex(text, limit)
		if len(raw) == 0 {
			return nil
		}
		out := make([][2]int, len(raw))
		for i, loc := range raw {
			out[i] = [2]int{loc[0], loc[1]}
		}
		return out
	}
	if m.caseSensitive {
		needle := m.literal
		nLen := len(needle)
		var out [][2]int
		offset := 0
		for len(out) < limit && offset+nLen <= len(text) {
			idx := strings.Index(text[offset:], needle)
			if idx < 0 {
				break
			}
			pos := offset + idx
			out = append(out, [2]int{pos, pos + nLen})
			offset = pos + nLen
		}
		return out
	}
	if m.needsUnicodeFold && !isASCIIString(text) {
		raw := m.re.FindAllStringIndex(text, limit)
		if len(raw) == 0 {
			return nil
		}
		out := make([][2]int, len(raw))
		for i, loc := range raw {
			out[i] = [2]int{loc[0], loc[1]}
		}
		return out
	}
	needle := m.lowerASCII
	nLen := len(needle)
	var out [][2]int
	offset := 0
	for len(out) < limit && offset+nLen <= len(text) {
		idx := indexCaseFoldByte(text[offset:], m.firstLower, m.firstUpper)
		if idx < 0 {
			break
		}
		pos := offset + idx
		if pos+nLen > len(text) {
			break
		}
		if hasASCIIFoldPrefix(text[pos:], needle) {
			out = append(out, [2]int{pos, pos + nLen})
			offset = pos + nLen
		} else {
			offset = pos + 1
		}
	}
	return out
}

func searchRoot(
	root *os.Root,
	pattern *regexp.Regexp,
	emit func(SearchPart) error,
	stop func() bool,
) error {
	return searchRootMatched(root, &searchMatcher{re: pattern}, emit, stop)
}

func searchRootMatched(
	root *os.Root,
	matcher *searchMatcher,
	emit func(SearchPart) error,
	stop func() bool,
) error {
	var paths []string
	stopped := false

	err := fs.WalkDir(root.FS(), ".", func(name string, entry fs.DirEntry, walkErr error) error {
		if stop() {
			stopped = true
			return fs.SkipAll
		}
		if walkErr != nil {
			return walkErr
		}
		if name == "." {
			return nil
		}
		if entry.IsDir() {
			if ignoredFolder(entry.Name()) {
				return fs.SkipDir
			}
			return nil
		}
		if !entry.Type().IsRegular() || !isMarkdownName(entry.Name()) {
			return nil
		}
		paths = append(paths, name)
		return nil
	})
	if err != nil {
		return err
	}
	if stopped || stop() {
		return nil
	}

	total := 0
	files := 0
	truncated := false

	type fileSearchOutcome struct {
		text      string
		parts     []SearchPart
		found     int
		truncated bool
		err       error
	}

	workers := runtime.GOMAXPROCS(0)
	if workers < 1 {
		workers = 1
	}
	const batchSize = 64

	dirCache := newVerifiedDirCache(root)
	defer dirCache.close()

	for batchStart := 0; batchStart < len(paths); batchStart += batchSize {
		if stop() {
			return nil
		}
		batchEnd := batchStart + batchSize
		if batchEnd > len(paths) {
			batchEnd = len(paths)
		}
		batch := paths[batchStart:batchEnd]
		remaining := searchMatchLimit - total

		outcomes := make([]fileSearchOutcome, len(batch))
		workerCount := workers
		if workerCount > len(batch) {
			workerCount = len(batch)
		}
		var nextIndex atomic.Int64
		var wg sync.WaitGroup
		wg.Add(workerCount)
		for w := 0; w < workerCount; w++ {
			go func() {
				defer wg.Done()
				var scratch []byte
				for {
					i := int(nextIndex.Add(1) - 1)
					if i >= len(batch) {
						return
					}
					if stop() {
						outcomes[i].err = errSearchStopped
						return
					}
					name := batch[i]
					data, readErr := readRegularFileCached(dirCache, name, 0, stop, scratch[:0])
					if readErr != nil {
						if errors.Is(readErr, errSearchSkip) || errors.Is(readErr, fs.ErrNotExist) {
							continue
						}
						outcomes[i].err = readErr
						return
					}
					if cap(data) <= 512*1024 {
						scratch = data
					}
					if !matcher.mayMatchBytes(data) {
						continue
					}
					text := normalizeNewlines(string(data))
					var parts []SearchPart
					found, fileTruncated, searchErr := searchFile(
						name,
						text,
						matcher,
						remaining,
						func(part SearchPart) error {
							parts = append(parts, part)
							return nil
						},
						stop,
					)
					outcomes[i] = fileSearchOutcome{
						text:      text,
						parts:     parts,
						found:     found,
						truncated: fileTruncated,
						err:       searchErr,
					}
				}
			}()
		}
		wg.Wait()

		for i, outcome := range outcomes {
			if stop() {
				return nil
			}
			if outcome.err != nil {
				if errors.Is(outcome.err, errSearchStopped) {
					return nil
				}
				return outcome.err
			}
			if outcome.found == 0 && !outcome.truncated {
				continue
			}
			rem := searchMatchLimit - total
			parts := outcome.parts
			found := outcome.found
			fileTruncated := outcome.truncated
			if found > rem || (rem == 0 && (found > 0 || fileTruncated)) {
				parts = nil
				var reErr error
				found, fileTruncated, reErr = searchFile(
					batch[i],
					outcome.text,
					matcher,
					rem,
					func(part SearchPart) error {
						parts = append(parts, part)
						return nil
					},
					stop,
				)
				if reErr != nil {
					if errors.Is(reErr, errSearchStopped) {
						return nil
					}
					return reErr
				}
			}
			for _, part := range parts {
				if stop() {
					return nil
				}
				if err := emit(part); err != nil {
					return err
				}
			}
			if found > 0 {
				files++
			}
			total += found
			if fileTruncated {
				truncated = true
				goto done
			}
		}
	}

done:
	if stop() {
		return nil
	}
	return emit(SearchPart{
		Type:       "done",
		FileCount:  files,
		MatchCount: total,
		Truncated:  truncated,
	})
}

func openSearchFile(root *os.Root, name string) (*os.File, error) {
	return root.OpenFile(name, os.O_RDONLY|searchOpenNonblock, 0)
}

func openVerifiedDir(parent *os.Root, name string) (*os.Root, error) {
	before, err := parent.Lstat(name)
	if err != nil {
		return nil, err
	}
	if before.Mode()&fs.ModeSymlink != 0 || !before.IsDir() {
		return nil, errVerifiedNotDir
	}
	dir, err := parent.OpenRoot(name)
	if err != nil {
		return nil, err
	}
	opened, statErr := dir.Stat(".")
	after, afterErr := parent.Lstat(name)
	if statErr != nil || afterErr != nil ||
		after.Mode()&fs.ModeSymlink != 0 || !after.IsDir() ||
		!os.SameFile(before, opened) || !os.SameFile(opened, after) {
		_ = dir.Close()
		if statErr != nil {
			return nil, statErr
		}
		if afterErr != nil {
			return nil, afterErr
		}
		return nil, errVerifiedDirChanged
	}
	return dir, nil
}

const maxCachedVerifiedDirs = 512

type verifiedDirEntry struct {
	once sync.Once
	dir  *os.Root
	err  error
}

type verifiedDirCache struct {
	root *os.Root
	mu   sync.Mutex
	dirs map[string]*verifiedDirEntry
}

func newVerifiedDirCache(root *os.Root) *verifiedDirCache {
	return &verifiedDirCache{
		root: root,
		dirs: make(map[string]*verifiedDirEntry),
	}
}

func (c *verifiedDirCache) openDir(dirPath string, stop func() bool) (*os.Root, func(), error) {
	if dirPath == "" || dirPath == "." {
		return c.root, nil, nil
	}
	if stop != nil && stop() {
		return nil, nil, errSearchStopped
	}
	c.mu.Lock()
	entry, ok := c.dirs[dirPath]
	overflow := false
	if !ok {
		if len(c.dirs) >= maxCachedVerifiedDirs {
			overflow = true
		} else {
			entry = &verifiedDirEntry{}
			c.dirs[dirPath] = entry
		}
	}
	c.mu.Unlock()

	if overflow {
		parent, releaseParent, err := c.openDir(path.Dir(dirPath), stop)
		if err != nil {
			return nil, nil, err
		}
		dir, err := openVerifiedDir(parent, path.Base(dirPath))
		if err != nil {
			if releaseParent != nil {
				releaseParent()
			}
			return nil, nil, err
		}
		return dir, func() {
			_ = dir.Close()
			if releaseParent != nil {
				releaseParent()
			}
		}, nil
	}

	entry.once.Do(func() {
		parentDir := path.Dir(dirPath)
		base := path.Base(dirPath)
		parent, releaseParent, err := c.openDir(parentDir, stop)
		if err != nil {
			entry.err = err
			return
		}
		entry.dir, entry.err = openVerifiedDir(parent, base)
		if releaseParent != nil {
			releaseParent()
		}
	})
	if entry.err != nil {
		return nil, nil, entry.err
	}
	return entry.dir, nil, nil
}

func (c *verifiedDirCache) close() {
	c.mu.Lock()
	keys := make([]string, 0, len(c.dirs))
	for k := range c.dirs {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool {
		return len(keys[i]) > len(keys[j])
	})
	for _, k := range keys {
		if d := c.dirs[k].dir; d != nil {
			_ = d.Close()
		}
	}
	c.dirs = nil
	c.mu.Unlock()
}

func readVerifiedRegularLeaf(current *os.Root, name string, maxBytes int64, stop func() bool, dst []byte) ([]byte, fs.FileInfo, error) {
	if stop != nil && stop() {
		return nil, nil, errSearchStopped
	}
	before, err := current.Lstat(name)
	if err != nil {
		return nil, nil, err
	}
	if before.Mode()&fs.ModeSymlink != 0 || !before.Mode().IsRegular() {
		return nil, nil, errVerifiedNotRegular
	}
	file, err := openSearchFile(current, name)
	if err != nil {
		return nil, nil, err
	}
	defer file.Close()
	opened, err := file.Stat()
	if err != nil {
		return nil, nil, err
	}
	after, err := current.Lstat(name)
	if err != nil {
		return nil, nil, err
	}
	if !opened.Mode().IsRegular() || after.Mode()&fs.ModeSymlink != 0 ||
		!after.Mode().IsRegular() || !os.SameFile(before, opened) ||
		!os.SameFile(opened, after) {
		return nil, nil, errVerifiedFileChanged
	}

	initialCap := 4096
	if size := opened.Size(); size > 0 {
		if maxBytes > 0 && size > maxBytes {
			size = maxBytes
		}
		if size > 8*1024*1024 {
			size = 8 * 1024 * 1024
		}
		initialCap = int(size) + 1
	}
	var buf []byte
	if cap(dst) >= initialCap {
		buf = dst[:0]
	} else {
		buf = make([]byte, 0, initialCap)
	}
	chunkPtr := readChunkPool.Get().(*[]byte)
	chunk := *chunkPtr
	defer readChunkPool.Put(chunkPtr)
	for {
		if stop != nil && stop() {
			return nil, nil, errSearchStopped
		}
		n, readErr := file.Read(chunk)
		if n > 0 {
			if maxBytes > 0 && int64(len(buf))+int64(n) > maxBytes {
				return nil, nil, errFileReadLimit
			}
			buf = append(buf, chunk[:n]...)
		}
		if errors.Is(readErr, io.EOF) {
			break
		}
		if readErr != nil {
			return nil, nil, readErr
		}
	}
	postAfter, err := current.Lstat(name)
	if err != nil || postAfter.Mode()&fs.ModeSymlink != 0 ||
		!postAfter.Mode().IsRegular() || !os.SameFile(opened, postAfter) {
		return nil, nil, errVerifiedFileChanged
	}
	if stop != nil && stop() {
		return nil, nil, errSearchStopped
	}
	return buf, opened, nil
}

func readVerifiedRegularFile(root *os.Root, rel string, maxBytes int64, stop func() bool) ([]byte, fs.FileInfo, error) {
	if stop != nil && stop() {
		return nil, nil, errSearchStopped
	}
	parts := strings.Split(rel, "/")
	current := root
	var owned []*os.Root
	defer func() {
		for _, opened := range owned {
			_ = opened.Close()
		}
	}()

	for _, part := range parts[:len(parts)-1] {
		if stop != nil && stop() {
			return nil, nil, errSearchStopped
		}
		next, err := openVerifiedDir(current, part)
		if err != nil {
			return nil, nil, err
		}
		owned = append(owned, next)
		current = next
	}

	return readVerifiedRegularLeaf(current, parts[len(parts)-1], maxBytes, stop, nil)
}

func readRegularFileCached(cache *verifiedDirCache, rel string, maxBytes int64, stop func() bool, dst []byte) ([]byte, error) {
	if err := validateWorkspaceFile(rel); err != nil {
		return nil, errSearchSkip
	}
	dirPath := path.Dir(rel)
	dirRoot, releaseDir, err := cache.openDir(dirPath, stop)
	if err != nil {
		if errors.Is(err, errVerifiedNotDir) || errors.Is(err, errVerifiedDirChanged) {
			return nil, errSearchSkip
		}
		return nil, err
	}
	if releaseDir != nil {
		defer releaseDir()
	}
	data, _, err := readVerifiedRegularLeaf(dirRoot, path.Base(rel), maxBytes, stop, dst)
	if err != nil {
		if errors.Is(err, errVerifiedNotRegular) || errors.Is(err, errVerifiedFileChanged) {
			return nil, errSearchSkip
		}
		return nil, err
	}
	return data, nil
}

var readChunkPool = sync.Pool{
	New: func() any {
		b := make([]byte, 64*1024)
		return &b
	},
}

func readRegularFile(root *os.Root, rel string, maxBytes int64, stop func() bool) ([]byte, error) {
	if err := validateWorkspaceFile(rel); err != nil {
		return nil, errSearchSkip
	}
	data, _, err := readVerifiedRegularFile(root, rel, maxBytes, stop)
	if err != nil {
		if errors.Is(err, errVerifiedNotDir) ||
			errors.Is(err, errVerifiedDirChanged) ||
			errors.Is(err, errVerifiedNotRegular) ||
			errors.Is(err, errVerifiedFileChanged) {
			return nil, errSearchSkip
		}
		return nil, err
	}
	return data, nil
}

func searchFile(
	path string,
	text string,
	matcher *searchMatcher,
	remaining int,
	emit func(SearchPart) error,
	stop func() bool,
) (int, bool, error) {
	if remaining <= 0 {
		if stop() {
			return 0, false, errSearchStopped
		}
		if matcher.hasMatch(text) {
			return 0, true, nil
		}
		return 0, false, nil
	}

	var (
		lineStartBytes   []int
		lineStartUnits   []int
		lineFingerprints = map[int]string{}
		pending          *SearchPart
		pendingMatches   []SearchMatch
		pendingStart     int
		pendingLength    int
		currentLine      = -1
	)
	lineFingerprint := func(index int) (string, error) {
		if fingerprint, ok := lineFingerprints[index]; ok {
			return fingerprint, nil
		}
		lineText := text[lineStartBytes[index]:lineEndByte(lineStartBytes, index, len(text))]
		fingerprint, err := searchSignature(lineText, stop)
		if err != nil {
			return "", err
		}
		lineFingerprints[index] = fingerprint
		return fingerprint, nil
	}
	flush := func() error {
		if pending == nil {
			return nil
		}
		if stop() {
			return errSearchStopped
		}
		part := *pending
		part.Matches = pendingMatches
		pending = nil
		pendingMatches = nil
		return emit(part)
	}

	found := 0
	if stop() {
		return 0, false, errSearchStopped
	}

	locations := matcher.findAll(text, remaining+1)
	if stop() {
		return 0, false, errSearchStopped
	}
	truncated := len(locations) > remaining
	if truncated {
		locations = locations[:remaining]
	}

	for _, location := range locations {
		if stop() {
			return found, false, errSearchStopped
		}
		start := location[0]
		end := location[1]
		if lineStartBytes == nil {
			var err error
			lineStartBytes, lineStartUnits, err = lineOffsets(text, stop)
			if err != nil {
				return found, false, err
			}
		}
		line := lineIndexAt(lineStartBytes, start)
		startDelta, err := utf16LengthChecked(text[lineStartBytes[line]:start], stop)
		if err != nil {
			return found, false, err
		}
		startUnit := lineStartUnits[line] + startDelta
		endLine := lineIndexAt(lineStartBytes, end)
		endDelta, err := utf16LengthChecked(text[lineStartBytes[endLine]:end], stop)
		if err != nil {
			return found, false, err
		}
		endUnit := lineStartUnits[endLine] + endDelta
		if line != currentLine {
			if err := flush(); err != nil {
				return found, false, err
			}
			currentLine = line
			lineText := text[lineStartBytes[line]:lineEndByte(lineStartBytes, line, len(text))]
			firstInLine := startUnit - lineStartUnits[line]
			snippet, snippetStart, snippetEnd, prefix, suffix, err := snippetWindow(lineText, firstInLine, stop)
			if err != nil {
				return found, false, err
			}
			fingerprint, err := lineFingerprint(line)
			if err != nil {
				return found, false, err
			}
			pending = &SearchPart{
				Type:            "line",
				Path:            path,
				Line:            line + 1,
				Text:            snippet,
				LineFingerprint: fingerprint,
				PrefixTruncated: prefix,
				SuffixTruncated: suffix,
			}
			pendingStart = snippetStart
			pendingLength = snippetEnd - snippetStart
		}
		lineStartUnit := lineStartUnits[line]
		highlightStart := startUnit - lineStartUnit - pendingStart
		highlightEnd := endUnit - lineStartUnit - pendingStart
		if highlightStart < 0 || highlightStart > pendingLength {
			highlightStart = -1
			highlightEnd = -1
		} else {
			highlightEnd = min(max(highlightEnd, highlightStart), pendingLength)
		}
		fingerprint, err := searchSignature(text[start:end], stop)
		if err != nil {
			return found, false, err
		}
		endLineFingerprint, err := lineFingerprint(endLine)
		if err != nil {
			return found, false, err
		}
		endLineEnd := lineEndByte(lineStartBytes, endLine, len(text))
		pendingMatches = append(pendingMatches, SearchMatch{
			Column:                startUnit - lineStartUnit,
			Length:                endUnit - startUnit,
			Fingerprint:           fingerprint,
			EndLine:               endLine + 1,
			EndLineFingerprint:    endLineFingerprint,
			StartsAtDocumentStart: start == 0,
			StartsAtLineStart:     start == lineStartBytes[line],
			EndsAtDocumentEnd:     end == len(text),
			EndsAtLineEnd:         end == endLineEnd,
			HighlightStart:        highlightStart,
			HighlightEnd:          highlightEnd,
		})
		found++
	}
	if err := flush(); err != nil {
		return found, false, err
	}
	return found, truncated, nil
}

func normalizeNewlines(text string) string {
	if !strings.ContainsRune(text, '\r') {
		return text
	}
	return strings.ReplaceAll(strings.ReplaceAll(text, "\r\n", "\n"), "\r", "\n")
}

func lineOffsets(text string, stop func() bool) ([]int, []int, error) {
	bytes := []int{0}
	units := []int{0}
	unit := 0
	seen := 0
	for index, r := range text {
		if seen%searchCheckInterval == 0 && stop() {
			return nil, nil, errSearchStopped
		}
		seen++
		if r == '\n' {
			bytes = append(bytes, index+1)
			units = append(units, unit+1)
		}
		unit += runeUTF16Length(r)
	}
	if stop() {
		return nil, nil, errSearchStopped
	}
	return bytes, units, nil
}

func lineEndByte(starts []int, index, textLength int) int {
	if index+1 < len(starts) {
		return starts[index+1] - 1
	}
	return textLength
}

func lineIndexAt(starts []int, offset int) int {
	return sort.Search(len(starts), func(index int) bool {
		return starts[index] > offset
	}) - 1
}

func snippetWindow(line string, firstStart int, stop func() bool) (string, int, int, bool, bool, error) {
	targetStart := firstStart - searchSnippetLead
	if targetStart < 0 {
		targetStart = 0
	}
	targetEnd := targetStart + searchSnippetLimit
	startByte := 0
	actualStart := 0
	startSet := targetStart == 0
	endByte := len(line)
	actualEnd := 0
	endSet := false
	unit := 0
	seen := 0
	for index := 0; index < len(line); {
		if seen%searchCheckInterval == 0 && stop() {
			return "", 0, 0, false, false, errSearchStopped
		}
		seen++
		r, size := utf8.DecodeRuneInString(line[index:])
		nextUnit := unit + runeUTF16Length(r)
		if !startSet {
			if unit >= targetStart || nextUnit > targetStart {
				startByte = index
				actualStart = unit
				startSet = true
			}
		}
		index += size
		unit = nextUnit
		if !endSet && unit >= targetEnd {
			endByte = index
			actualEnd = unit
			endSet = true
			break
		}
	}
	if !startSet {
		startByte = len(line)
		actualStart = unit
	}
	if !endSet {
		endByte = len(line)
		actualEnd = unit
	}
	return line[startByte:endByte], actualStart, actualEnd, startByte > 0, endByte < len(line), nil
}

func utf16LengthChecked(text string, stop func() bool) (int, error) {
	units := 0
	seen := 0
	for _, r := range text {
		if seen%searchCheckInterval == 0 && stop() {
			return 0, errSearchStopped
		}
		seen++
		units += runeUTF16Length(r)
	}
	return units, nil
}

func runeUTF16Length(r rune) int {
	if r > 0xFFFF {
		return 2
	}
	return 1
}

func searchSignature(text string, stop func() bool) (string, error) {
	const (
		offset64 uint64 = 14695981039346656037
		prime64  uint64 = 1099511628211
	)
	first := offset64
	second := offset64
	seen := 0
	for _, r := range text {
		if seen%searchCheckInterval == 0 && stop() {
			return "", errSearchStopped
		}
		seen++
		if r > 0xFFFF {
			r -= 0x10000
			hi := uint16(0xD800 + (r >> 10))
			lo := uint16(0xDC00 + (r & 0x3FF))
			for _, u := range [2]uint16{hi, lo} {
				b0, b1 := uint64(byte(u)), uint64(byte(u>>8))
				first = ((first^b0)*prime64 ^ b1) * prime64
				second = ((second*prime64)^b0)*prime64 ^ b1
			}
		} else {
			u := uint16(r)
			b0, b1 := uint64(byte(u)), uint64(byte(u>>8))
			first = ((first^b0)*prime64 ^ b1) * prime64
			second = ((second*prime64)^b0)*prime64 ^ b1
		}
	}
	return fmt.Sprintf("%016x%016x", first, second), nil
}
