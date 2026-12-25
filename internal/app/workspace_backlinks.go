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

type WorkspaceBacklinkCandidate struct {
	Path    string `json:"path"`
	Content string `json:"content"`
}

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

func mayContainMarkdownOrWikiLink(data []byte) bool {
	return bytes.Contains(data, inlineLinkMarker) ||
		bytes.Contains(data, referenceLinkMarker) ||
		bytes.Contains(data, wikiLinkMarker)
}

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
