package app

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/egoist/mygo"
)

const searchMaxFileBytes, searchSnippetLimit, searchCheckInterval = 8 << 20, 400, 4096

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

var (
	errSearchStopped, errSearchSkip, errFileReadLimit = errors.New("workspace: search stopped"), errors.New("workspace: search skipped an ineligible path"), errors.New("workspace: file exceeds the read limit")
	errVerifiedNotDir, errVerifiedDirChanged          = errors.New("workspace: entry is not a regular directory"), errors.New("workspace: directory changed while opening")
	errVerifiedNotRegular, errVerifiedFileChanged     = errors.New("workspace: entry is not a regular file"), errors.New("workspace: file changed while reading")
	errVerifiedNotFolder                              = fmt.Errorf("%w: not a folder", errVerifiedNotDir)
)

func isRegularFileInfo(info fs.FileInfo) bool {
	return info != nil && info.Mode()&fs.ModeSymlink == 0 && info.Mode().IsRegular()
}
func isRegularDirInfo(info fs.FileInfo) bool {
	return info != nil && info.Mode()&fs.ModeSymlink == 0 && info.IsDir()
}
func cmpError(errs ...error) error {
	for _, err := range errs {
		if err != nil {
			return err
		}
	}
	return nil
}

func (w *Workspace) Search(ctx context.Context, request SearchRequest, parts *mygo.Channel[SearchPart]) error {
	if parts == nil {
		return errors.New("workspace: search needs a channel")
	}
	if err := w.search(ctx, request, parts.Send); err != nil && !errors.Is(err, mygo.ErrChannelClosed) && ctx.Err() == nil {
		return err
	}
	return nil
}
func (w *Workspace) search(ctx context.Context, request SearchRequest, emit func(SearchPart) error) error {
	return w.runRoot(request.Generation, false, func(root string, rootFS *os.Root) error {
		if request.Query == "" {
			return errors.New("workspace: search needs a query")
		}
		matcher, err := compileSearchMatcher(request)
		if err != nil {
			return err
		}
		return searchRootMatched(rootFS, matcher, emit, func() bool {
			r, g := w.state.snapshot()
			return ctx.Err() != nil || r != root || g != request.Generation
		})
	})
}

type searchMatcher struct{ re *regexp.Regexp }

func compileSearchMatcher(req SearchRequest) (*searchMatcher, error) {
	p := req.Query
	if !req.Regex {
		p = regexp.QuoteMeta(p)
	}
	if !req.CaseSensitive {
		p = "(?i)" + p
	}
	re, err := regexp.Compile(p)
	if err != nil {
		return nil, fmt.Errorf("workspace: invalid search pattern: %w", err)
	}
	return &searchMatcher{re: re}, nil
}
func (m *searchMatcher) mayMatchBytes(data []byte) bool {
	return bytes.IndexByte(data, '\r') >= 0 || m.re.Match(data)
}
func (m *searchMatcher) hasMatch(text string) bool { return m.re.MatchString(text) }
func (m *searchMatcher) findAll(text string, limit int) (out [][2]int) {
	for _, loc := range m.re.FindAllStringIndex(text, limit) {
		out = append(out, [2]int{loc[0], loc[1]})
	}
	return out
}

func searchRootMatched(root *os.Root, matcher *searchMatcher, emit func(SearchPart) error, stop func() bool) error {
	paths, stopped, err := walkMarkdownFiles(root, false, stop)
	if err != nil || stopped || stop() {
		return err
	}
	total, files, truncated := 0, 0, false
	for _, name := range paths {
		if stop() {
			return nil
		}
		data, err := readRegularFile(root, name, searchMaxFileBytes, stop)
		if errors.Is(err, errSearchSkip) || errors.Is(err, fs.ErrNotExist) || (err == nil && !matcher.mayMatchBytes(data)) {
			continue
		}
		var found int
		if err == nil {
			found, truncated, err = searchFile(name, normalizeNewlines(string(data)), matcher, 1000-total, emit, stop)
		}
		if errors.Is(err, errSearchStopped) {
			return nil
		}
		if err != nil {
			return err
		}
		if found > 0 {
			files, total = files+1, total+found
		}
		if truncated {
			break
		}
	}
	if stop() {
		return nil
	}
	return emit(SearchPart{Type: "done", FileCount: files, MatchCount: total, Truncated: truncated})
}

func trimSearchParts(parts []SearchPart, limit int) []SearchPart {
	if limit <= 0 {
		return nil
	}
	trimmed, rem := make([]SearchPart, 0, len(parts)), limit
	for _, part := range parts {
		if len(part.Matches) > rem {
			part.Matches = append([]SearchMatch(nil), part.Matches[:rem]...)
			return append(trimmed, part)
		}
		trimmed = append(trimmed, part)
		if rem -= len(part.Matches); rem == 0 {
			break
		}
	}
	return trimmed
}

func openSearchFile(root *os.Root, name string) (*os.File, error) {
	return root.OpenFile(name, os.O_RDONLY|searchOpenNonblock, 0)
}
func openVerifiedDir(parent *os.Root, name string) (*os.Root, error) {
	before, err := parent.Lstat(name)
	if err != nil || before.Mode()&fs.ModeSymlink != 0 {
		return nil, cmpError(err, errVerifiedNotDir)
	}
	if !before.IsDir() {
		return nil, errVerifiedNotFolder
	}
	dir, err := parent.OpenRoot(name)
	if err != nil {
		return nil, err
	}
	opened, statErr := dir.Stat(".")
	after, afterErr := parent.Lstat(name)
	if statErr != nil || afterErr != nil || !isRegularDirInfo(after) || !os.SameFile(before, opened) || !os.SameFile(opened, after) {
		_ = dir.Close()
		return nil, cmpError(statErr, afterErr, errVerifiedDirChanged)
	}
	return dir, nil
}
func openVerifiedAncestors(root *os.Root, rel string, stop func() bool) (*os.Root, string, func(), error) {
	if stop != nil && stop() {
		return nil, "", nil, errSearchStopped
	}
	parts, cur, owned := strings.Split(rel, "/"), root, []*os.Root(nil)
	cleanup := func() {
		for i := len(owned) - 1; i >= 0; i-- {
			_ = owned[i].Close()
		}
	}
	for _, part := range parts[:len(parts)-1] {
		if stop != nil && stop() {
			cleanup()
			return nil, "", nil, errSearchStopped
		}
		next, err := openVerifiedDir(cur, part)
		if err != nil {
			cleanup()
			return nil, "", nil, err
		}
		owned, cur = append(owned, next), next
	}
	return cur, parts[len(parts)-1], cleanup, nil
}

func readVerifiedRegularLeaf(current *os.Root, name string, maxBytes int64, stop func() bool) ([]byte, fs.FileInfo, error) {
	if stop != nil && stop() {
		return nil, nil, errSearchStopped
	}
	file, opened, err := openVerifiedRootFile(current, name)
	if err != nil {
		return nil, nil, err
	}
	defer file.Close()
	same := func() error {
		if after, e := current.Lstat(name); e != nil || !isRegularFileInfo(after) || !os.SameFile(opened, after) {
			return errVerifiedFileChanged
		}
		return nil
	}
	if err := same(); err != nil {
		return nil, nil, err
	}
	if maxBytes > 0 && opened.Size() > maxBytes {
		return nil, opened, errFileReadLimit
	}
	var buf []byte
	var chunk [64 * 1024]byte
	for {
		if stop != nil && stop() {
			return nil, nil, errSearchStopped
		}
		n, readErr := file.Read(chunk[:])
		if maxBytes > 0 && int64(len(buf)+n) > maxBytes {
			return nil, opened, errFileReadLimit
		}
		buf = append(buf, chunk[:n]...)
		if errors.Is(readErr, io.EOF) {
			break
		}
		if readErr != nil {
			return nil, nil, readErr
		}
	}
	if err := same(); err != nil {
		return nil, nil, err
	}
	if stop != nil && stop() {
		return nil, nil, errSearchStopped
	}
	return buf, opened, nil
}
func readVerifiedRegularFile(root *os.Root, rel string, maxBytes int64, stop func() bool) ([]byte, fs.FileInfo, error) {
	parent, name, cleanup, err := openVerifiedAncestors(root, rel, stop)
	if err != nil {
		return nil, nil, err
	}
	defer cleanup()
	return readVerifiedRegularLeaf(parent, name, maxBytes, stop)
}
func readRegularFile(root *os.Root, rel string, maxBytes int64, stop func() bool) ([]byte, error) {
	if validateWorkspaceFile(rel) != nil {
		return nil, errSearchSkip
	}
	data, _, err := readVerifiedRegularFile(root, rel, maxBytes, stop)
	if errors.Is(err, errVerifiedNotDir) || errors.Is(err, errVerifiedDirChanged) || errors.Is(err, errVerifiedNotRegular) || errors.Is(err, errVerifiedFileChanged) {
		return nil, errSearchSkip
	}
	return data, err
}

func runeUTF16Length(r rune) int {
	if r > 0xFFFF {
		return 2
	}
	return 1
}

func searchFile(path, text string, matcher *searchMatcher, remaining int, emit func(SearchPart) error, stop func() bool) (int, bool, error) {
	if stop() {
		return 0, false, errSearchStopped
	}
	if remaining <= 0 {
		return 0, matcher.hasMatch(text), nil
	}
	locations := matcher.findAll(text, remaining+1)
	if stop() {
		return 0, false, errSearchStopped
	}
	truncated := len(locations) > remaining
	locations = locations[:min(len(locations), remaining)]
	type cursor struct{ pos, line, lineStartByte, lineStartUnit, unitInLine int }
	advance := func(c cursor, target int) (cursor, error) {
		for next := c.pos + searchCheckInterval; c.pos < target; {
			if c.pos >= next {
				if stop() {
					return c, errSearchStopped
				}
				next = c.pos + searchCheckInterval
			}
			if b := text[c.pos]; b == '\n' {
				c.line, c.lineStartByte, c.lineStartUnit, c.unitInLine, c.pos = c.line+1, c.pos+1, c.lineStartUnit+c.unitInLine+1, 0, c.pos+1
			} else if b < utf8.RuneSelf {
				c.unitInLine, c.pos = c.unitInLine+1, c.pos+1
			} else {
				r, sz := utf8.DecodeRuneInString(text[c.pos:])
				c.unitInLine, c.pos = c.unitInLine+runeUTF16Length(r), c.pos+sz
			}
		}
		return c, nil
	}
	var cur, endCur cursor
	var pending *SearchPart
	var pendingMatches []SearchMatch
	pendingStart, pendingLen, curLine, curLineEnd, found, lineFPs := 0, 0, -1, 0, 0, map[int]string{}
	lineEnd := func(s int) int {
		if nl := strings.IndexByte(text[s:], '\n'); nl >= 0 {
			return s + nl
		}
		return len(text)
	}
	lineFP := func(idx, s, e int) (string, error) {
		if fp, ok := lineFPs[idx]; ok {
			return fp, nil
		}
		fp, err := searchSignature(text[s:e], stop)
		if err == nil {
			lineFPs[idx] = fp
		}
		return fp, err
	}
	flush := func() error {
		if pending == nil {
			return nil
		}
		if stop() {
			return errSearchStopped
		}
		p := *pending
		p.Matches, pending, pendingMatches = pendingMatches, nil, nil
		return emit(p)
	}
	for _, loc := range locations {
		if stop() {
			return found, false, errSearchStopped
		}
		start, end, err := loc[0], loc[1], error(nil)
		if cur, err = advance(cur, start); err == nil {
			endCur, err = advance(cur, end)
		}
		if err != nil {
			return found, false, err
		}
		line, lineStartByte, lineStartUnit := cur.line, cur.lineStartByte, cur.lineStartUnit
		startUnit, endLine, endLineStartByte, endUnit := lineStartUnit+cur.unitInLine, endCur.line, endCur.lineStartByte, endCur.lineStartUnit+endCur.unitInLine
		if line != curLine {
			if err := flush(); err != nil {
				return found, false, err
			}
			curLine, curLineEnd = line, lineEnd(lineStartByte)
			snippet, sStart, sEnd, prefix, suffix, err1 := snippetWindow(text[lineStartByte:curLineEnd], startUnit-lineStartUnit, stop)
			fp, err2 := lineFP(line, lineStartByte, curLineEnd)
			if err := cmpError(err1, err2); err != nil {
				return found, false, err
			}
			pending = &SearchPart{Type: "line", Path: path, Line: line + 1, Text: snippet, LineFingerprint: fp, PrefixTruncated: prefix, SuffixTruncated: suffix}
			pendingStart, pendingLen = sStart, sEnd-sStart
		}
		hlStart := startUnit - lineStartUnit - pendingStart
		hlEnd := min(max(endUnit-lineStartUnit-pendingStart, hlStart), pendingLen)
		if endUnit <= startUnit {
			hlEnd = hlStart
		}
		if hlStart < 0 || (endUnit > startUnit && (hlStart >= pendingLen || start >= curLineEnd)) ||
			(endUnit <= startUnit && (hlStart > pendingLen || (hlStart == pendingLen && pending.SuffixTruncated))) {
			hlStart, hlEnd = -1, -1
		}
		endLineEnd := curLineEnd
		if endLine != line {
			endLineEnd = lineEnd(endLineStartByte)
		}
		fp, err1 := searchSignature(text[start:end], stop)
		endLineFP, err2 := lineFP(endLine, endLineStartByte, endLineEnd)
		if err := cmpError(err1, err2); err != nil {
			return found, false, err
		}
		pendingMatches = append(pendingMatches, SearchMatch{
			Column: startUnit - lineStartUnit, Length: endUnit - startUnit, Fingerprint: fp, EndLine: endLine + 1, EndLineFingerprint: endLineFP,
			StartsAtDocumentStart: start == 0, StartsAtLineStart: start == lineStartByte, EndsAtDocumentEnd: end == len(text), EndsAtLineEnd: end == endLineEnd,
			HighlightStart: hlStart, HighlightEnd: hlEnd,
		})
		found++
	}
	return found, truncated, flush()
}

func normalizeNewlines(text string) string {
	if !strings.ContainsRune(text, '\r') {
		return text
	}
	return strings.ReplaceAll(strings.ReplaceAll(text, "\r\n", "\n"), "\r", "\n")
}
func snippetWindow(line string, firstStart int, stop func() bool) (string, int, int, bool, bool, error) {
	targetStart := max(0, firstStart-100)
	targetEnd := targetStart + searchSnippetLimit
	startByte, actualStart, startSet, endByte, actualEnd, endSet, unit, seen := 0, 0, targetStart == 0, len(line), 0, false, 0, 0
	for idx := 0; idx < len(line); {
		if seen%searchCheckInterval == 0 && stop() {
			return "", 0, 0, false, false, errSearchStopped
		}
		seen++
		r, sz := utf8.DecodeRuneInString(line[idx:])
		next := unit + runeUTF16Length(r)
		if !startSet && next > targetStart {
			startByte, actualStart, startSet = idx, unit, true
		}
		if idx, unit = idx+sz, next; unit >= targetEnd {
			endByte, actualEnd, endSet = idx, unit, true
			break
		}
	}
	if !startSet {
		startByte, actualStart = len(line), unit
	}
	if !endSet {
		actualEnd = unit
	}
	return line[startByte:endByte], actualStart, actualEnd, startByte > 0, endByte < len(line), nil
}
func utf16LengthChecked(text string, stop func() bool) (int, error) {
	units, seen := 0, 0
	for _, r := range text {
		if seen%searchCheckInterval == 0 && stop() {
			return 0, errSearchStopped
		}
		seen, units = seen+1, units+runeUTF16Length(r)
	}
	return units, nil
}
func searchSignature(text string, stop func() bool) (string, error) {
	const off, prime = uint64(14695981039346656037), uint64(1099511628211)
	h1, h2, seen := off, off, 0
	unit := func(u uint16) {
		b0, b1 := uint64(byte(u)), uint64(u>>8)
		h1, h2 = ((h1^b0)*prime^b1)*prime, ((h2*prime)^b0)*prime^b1
	}
	for _, r := range text {
		if seen%searchCheckInterval == 0 && stop() {
			return "", errSearchStopped
		}
		if seen++; r > 0xFFFF {
			unit(uint16(0xD800 + ((r - 0x10000) >> 10)))
			unit(uint16(0xDC00 + ((r - 0x10000) & 0x3FF)))
		} else {
			unit(uint16(r))
		}
	}
	var raw [16]byte
	binary.BigEndian.PutUint64(raw[:8], h1)
	binary.BigEndian.PutUint64(raw[8:], h2)
	return hex.EncodeToString(raw[:]), nil
}
