package app

import (
	"encoding/json"
	"errors"
	"os"
	"strings"
	"sync"
)

const (
	openingGuardFileName = "opening.json"
	maxOpeningFieldBytes = 4096
)

var (
	errInvalidOpeningKind = errors.New("opening: kind must be workspace")
	errEmptyOpeningPath   = errors.New("opening: path is empty")
	errOpeningFieldLimit  = errors.New("opening: field exceeds maximum length")
)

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

func newOpeningGuard(filePath string) *OpeningGuard {
	return &OpeningGuard{filePath: filePath}
}

func startupOpeningGuard() (*OpeningGuard, error) {
	filePath, err := startupUserDataPath(openingGuardFileName)
	if err != nil {
		return nil, err
	}
	return newOpeningGuard(filePath), nil
}

func (g *OpeningGuard) Begin(kind, root, docPath string) (int, error) {
	if kind != "workspace" {
		return 0, errInvalidOpeningKind
	}
	root = strings.TrimSpace(root)
	docPath = strings.TrimSpace(docPath)
	if docPath == "" {
		return 0, errEmptyOpeningPath
	}
	if len(root) > maxOpeningFieldBytes || len(docPath) > maxOpeningFieldBytes {
		return 0, errOpeningFieldLimit
	}
	record := OpeningRecord{
		Kind: kind,
		Root: root,
		Path: docPath,
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if err := writeJSONFileAtomic(g.filePath, record); err != nil {
		return 0, err
	}
	g.token++
	return g.token, nil
}

func (g *OpeningGuard) Complete(token int) error {
	g.mu.Lock()
	defer g.mu.Unlock()
	if token != 0 && token != g.token {
		return nil
	}
	if err := os.Remove(g.filePath); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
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
	if err != nil {
		return nil, err
	}
	var record OpeningRecord
	if err := json.Unmarshal(data, &record); err != nil {
		return nil, nil
	}
	if record.Kind != "workspace" || strings.TrimSpace(record.Path) == "" {
		return nil, nil
	}
	return &record, nil
}
