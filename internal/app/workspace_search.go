package app

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"hash/fnv"
	"io"
	"io/fs"
	"os"
	"regexp"
	"sort"
	"strings"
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
	pattern, err := compileSearchPattern(request)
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
	return searchRoot(rootFS, pattern, emit, func() bool {
		return ctx.Err() != nil || stale()
	})
}

func compileSearchPattern(request SearchRequest) (*regexp.Regexp, error) {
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
	return re, nil
}

func searchRoot(
	root *os.Root,
	pattern *regexp.Regexp,
	emit func(SearchPart) error,
	stop func() bool,
) error {
	total := 0
	files := 0
	truncated := false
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
		data, err := readRegularFile(root, name, 0, stop)
		if err != nil {
			if errors.Is(err, errSearchSkip) || errors.Is(err, fs.ErrNotExist) {

				return nil
			}
			if errors.Is(err, errSearchStopped) {
				stopped = true
				return fs.SkipAll
			}
			return err
		}
		found, fileTruncated, err := searchFile(
			name,
			normalizeNewlines(string(data)),
			pattern,
			searchMatchLimit-total,
			emit,
			stop,
		)
		if err != nil {
			if errors.Is(err, errSearchStopped) {
				stopped = true
				return fs.SkipAll
			}
			return err
		}
		if found > 0 {
			files++
		}
		total += found
		if fileTruncated {
			truncated = true
			stopped = true
			return fs.SkipAll
		}
		return nil
	})
	if err != nil {
		return err
	}
	if stopped && !truncated {
		return nil
	}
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

	name := parts[len(parts)-1]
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

	var data bytes.Buffer
	chunk := make([]byte, 64*1024)
	for {
		if stop != nil && stop() {
			return nil, nil, errSearchStopped
		}
		n, readErr := file.Read(chunk)
		if n > 0 {
			if maxBytes > 0 && int64(data.Len())+int64(n) > maxBytes {
				return nil, nil, errFileReadLimit
			}
			_, _ = data.Write(chunk[:n])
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
	return data.Bytes(), opened, nil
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
	pattern *regexp.Regexp,
	remaining int,
	emit func(SearchPart) error,
	stop func() bool,
) (int, bool, error) {
	if remaining <= 0 {
		if stop() {
			return 0, false, errSearchStopped
		}
		if pattern.FindStringIndex(text) != nil {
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
	byteCursor := 0
	unitCursor := 0
	unitsAt := func(offset int) (int, error) {
		if offset > byteCursor {
			length, err := utf16LengthChecked(text[byteCursor:offset], stop)
			if err != nil {
				return 0, err
			}
			unitCursor += length
			byteCursor = offset
		}
		return unitCursor, nil
	}

	if stop() {
		return 0, false, errSearchStopped
	}

	locations := pattern.FindAllStringIndex(text, remaining+1)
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
		startUnit, err := unitsAt(start)
		if err != nil {
			return found, false, err
		}
		endUnit, err := unitsAt(end)
		if err != nil {
			return found, false, err
		}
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
		endLine := lineIndexAt(lineStartBytes, end)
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
	lineLength, err := utf16LengthChecked(line, stop)
	if err != nil {
		return "", 0, 0, false, false, err
	}
	startUnit := firstStart - searchSnippetLead
	if startUnit < 0 {
		startUnit = 0
	}
	endUnit := startUnit + searchSnippetLimit
	if endUnit > lineLength {
		endUnit = lineLength
	}
	startByte, err := byteOffsetAtUTF16(line, startUnit, stop)
	if err != nil {
		return "", 0, 0, false, false, err
	}
	endByte, err := byteOffsetAfterUTF16(line, endUnit, stop)
	if err != nil {
		return "", 0, 0, false, false, err
	}
	text := line[startByte:endByte]
	actualStart, err := utf16LengthChecked(line[:startByte], stop)
	if err != nil {
		return "", 0, 0, false, false, err
	}
	textLength, err := utf16LengthChecked(text, stop)
	if err != nil {
		return "", 0, 0, false, false, err
	}
	return text, actualStart, actualStart + textLength, startByte > 0, endByte < len(line), nil
}

func byteOffsetAtUTF16(text string, offset int, stop func() bool) (int, error) {
	unit := 0
	seen := 0
	for index := 0; index < len(text); {
		if seen%searchCheckInterval == 0 && stop() {
			return 0, errSearchStopped
		}
		seen++
		if unit >= offset {
			return index, nil
		}
		r, size := utf8.DecodeRuneInString(text[index:])
		unit += runeUTF16Length(r)
		if unit > offset {
			return index, nil
		}
		index += size
	}
	return len(text), nil
}

func byteOffsetAfterUTF16(text string, offset int, stop func() bool) (int, error) {
	if offset <= 0 {
		return 0, nil
	}
	unit := 0
	seen := 0
	for index := 0; index < len(text); {
		if seen%searchCheckInterval == 0 && stop() {
			return 0, errSearchStopped
		}
		seen++
		r, size := utf8.DecodeRuneInString(text[index:])
		unit += runeUTF16Length(r)
		index += size
		if unit >= offset {
			return index, nil
		}
	}
	return len(text), nil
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
	first := fnv.New64a()
	second := fnv.New64()
	var unit [2]byte
	seen := 0
	writeUnit := func(value uint16) {
		unit[0] = byte(value)
		unit[1] = byte(value >> 8)
		_, _ = first.Write(unit[:])
		_, _ = second.Write(unit[:])
	}
	for _, r := range text {
		if seen%searchCheckInterval == 0 && stop() {
			return "", errSearchStopped
		}
		seen++
		if r > 0xFFFF {
			r -= 0x10000
			writeUnit(uint16(0xD800 + (r >> 10)))
			writeUnit(uint16(0xDC00 + (r & 0x3FF)))
		} else {
			writeUnit(uint16(r))
		}
	}
	return fmt.Sprintf("%016x%016x", first.Sum64(), second.Sum64()), nil
}
