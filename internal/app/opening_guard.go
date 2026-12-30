package app

import (
	"encoding/json"
	"errors"
	"os"
	"strings"
	"sync"
)

const openingGuardFileName, maxOpeningFieldBytes = "opening.json", 4096

type OpeningRecord struct {
	Kind string `json:"kind"`
	Root string `json:"root,omitempty"`
	Path string `json:"path"`
}

type OpeningGuard struct {
	mu       sync.Mutex
	filePath string
	token    int
}

func newOpeningGuard(filePath string) *OpeningGuard { return &OpeningGuard{filePath: filePath} }

func (g *OpeningGuard) Begin(kind, root, docPath string) (int, error) {
	if kind != "workspace" {
		return 0, errors.New("opening: kind must be workspace")
	}
	if root, docPath = strings.TrimSpace(root), strings.TrimSpace(docPath); docPath == "" {
		return 0, errors.New("opening: path is empty")
	}
	if len(root) > maxOpeningFieldBytes || len(docPath) > maxOpeningFieldBytes {
		return 0, errors.New("opening: field exceeds maximum length")
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if err := writeJSONFileAtomic(g.filePath, OpeningRecord{Kind: kind, Root: root, Path: docPath}); err != nil {
		return 0, err
	}
	g.token++
	return g.token, nil
}

func (g *OpeningGuard) Complete(token int) error {
	g.mu.Lock()
	defer g.mu.Unlock()
	if token == 0 || token == g.token {
		if err := os.Remove(g.filePath); !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	return nil
}

func (g *OpeningGuard) TakeInterrupted() (*OpeningRecord, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	data, err := os.ReadFile(g.filePath)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	_ = os.Remove(g.filePath)
	var rec OpeningRecord
	if err != nil || json.Unmarshal(data, &rec) != nil || rec.Kind != "workspace" || strings.TrimSpace(rec.Path) == "" {
		return nil, err
	}
	return &rec, nil
}
