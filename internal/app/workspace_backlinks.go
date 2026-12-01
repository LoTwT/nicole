package app

import (
	"bytes"
	"os"
	"unicode/utf8"
)

const (
	maxBacklinkFiles      = 2000
	maxBacklinkFileBytes  = 2 * 1024 * 1024
	maxBacklinkTotalBytes = 20 * 1024 * 1024
)

// WorkspaceBacklinkCandidate carries raw file bytes for a workspace Markdown
// document that passed the zero-false-negative link syntax pre-filter.
type WorkspaceBacklinkCandidate struct {
	Path    string `json:"path"`
	Content string `json:"content"`
}

// WorkspaceBacklinkSnapshot is a tolerant, bounded workspace snapshot for
// computing backlinks in the frontend without a second file-listing IPC.
type WorkspaceBacklinkSnapshot struct {
	Candidates       []WorkspaceBacklinkCandidate `json:"candidates"`
	AllMarkdownPaths []string                     `json:"allMarkdownPaths"`
	SkippedCount     int                          `json:"skippedCount"`
	Truncated        bool                         `json:"truncated"`
}

var (
	inlineLinkMarker    = []byte("](")
	referenceLinkMarker = []byte("]:")
	wikiLinkMarker      = []byte("[[")
)

// mayContainMarkdownOrWikiLink is a zero-false-negative pre-filter: every
// inline Markdown link contains "](", every link reference definition contains
// "]:", and every wiki link contains "[[". Skipping files lacking all three
// cannot drop percent-encoded, backslash-escaped, or entity-encoded links.
func mayContainMarkdownOrWikiLink(data []byte) bool {
	return bytes.Contains(data, inlineLinkMarker) ||
		bytes.Contains(data, referenceLinkMarker) ||
		bytes.Contains(data, wikiLinkMarker)
}

// ReadBacklinkCandidates reads candidate Markdown files from the open
// workspace under the same root, symlink, hidden-dir, and generation guards as
// ListFiles and ReadReferenceSnapshot. Unlike reference-rename snapshots, one
// unreadable, non-regular, non-UTF-8, or oversized file is skipped gracefully
// instead of aborting the scan.
func (w *Workspace) ReadBacklinkCandidates(generation int) (WorkspaceBacklinkSnapshot, error) {
	w.state.mu.RLock()
	defer w.state.mu.RUnlock()
	if w.state.root == "" {
		return WorkspaceBacklinkSnapshot{}, errNoWorkspace
	}
	if generation != w.state.generation {
		return WorkspaceBacklinkSnapshot{}, errWorkspaceChange
	}
	root, err := os.OpenRoot(w.state.root)
	if err != nil {
		return WorkspaceBacklinkSnapshot{}, err
	}
	defer root.Close()
	return readBacklinkCandidates(root, maxBacklinkFiles, maxBacklinkFileBytes, maxBacklinkTotalBytes)
}

func readBacklinkCandidates(
	root *os.Root,
	maxFiles int,
	maxFileBytes int64,
	maxTotalBytes int,
) (WorkspaceBacklinkSnapshot, error) {
	files, err := listMarkdownFiles(root)
	if err != nil {
		return WorkspaceBacklinkSnapshot{}, err
	}
	result := WorkspaceBacklinkSnapshot{
		Candidates:       make([]WorkspaceBacklinkCandidate, 0),
		AllMarkdownPaths: files,
	}
	totalBytes := 0
	for index, file := range files {
		if index >= maxFiles {
			result.Truncated = true
			break
		}
		data, err := readRegularFile(root, file, maxFileBytes, func() bool { return false })
		if err != nil {
			result.SkippedCount++
			continue
		}
		if !utf8.Valid(data) {
			result.SkippedCount++
			continue
		}
		if !mayContainMarkdownOrWikiLink(data) {
			continue
		}
		if totalBytes+len(data) > maxTotalBytes {
			result.Truncated = true
			break
		}
		totalBytes += len(data)
		result.Candidates = append(result.Candidates, WorkspaceBacklinkCandidate{
			Path:    file,
			Content: string(data),
		})
	}
	return result, nil
}
