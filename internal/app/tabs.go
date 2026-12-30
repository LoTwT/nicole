package app

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"path"
	"path/filepath"
	"slices"
	"sync"
)

const (
	tabsFileName, tabKindMarkdown, tabKindPreview    = "tabs.json", "markdown", "preview"
	maxStoredTabs, maxRecentFiles, maxSelectionBytes = 200, 20, 1 << 20
)

var errTabsRootNotCurrent, errInvalidTabsRootPath = errors.New("tabs: the root must be the open workspace"), errors.New("tabs: workspace root must be absolute")

type StoredTab struct {
	Kind            string          `json:"kind"`
	Path            string          `json:"path"`
	Size            int64           `json:"size,omitempty"`
	Selection       json.RawMessage `json:"selection,omitempty"`
	ScrollTopLine   int             `json:"scrollTopLine,omitempty"`
	ScrollTopOffset float64         `json:"scrollTopOffset,omitempty"`
}

type StoredTabs struct {
	Tabs        []StoredTab `json:"tabs"`
	Active      string      `json:"active,omitempty"`
	RecentFiles []string    `json:"recentFiles,omitempty"`
}

type WorkspaceTabs struct {
	store       *tabsStore
	currentRoot func() string
}

func NewWorkspaceTabs(store *tabsStore) *WorkspaceTabs     { return &WorkspaceTabs{store: store} }
func (t *WorkspaceTabs) useCurrentRoot(root func() string) { t.currentRoot = root }
func (t *WorkspaceTabs) validRoot(root string) (string, error) {
	if root = filepath.Clean(root); root == "." || !filepath.IsAbs(root) {
		return "", fmt.Errorf("%w: %q", errInvalidTabsRootPath, root)
	}
	if t.currentRoot == nil || root != filepath.Clean(t.currentRoot()) {
		return "", fmt.Errorf("%w: %q", errTabsRootNotCurrent, root)
	}
	return root, nil
}
func (t *WorkspaceTabs) Get(root string) (StoredTabs, error) {
	clean, err := t.validRoot(root)
	if err != nil {
		return StoredTabs{}, err
	}
	return t.store.get(clean)
}
func (t *WorkspaceTabs) Save(root string, tabs []StoredTab, active string, recentFiles []string) error {
	clean, err := t.validRoot(root)
	if err != nil {
		return err
	}
	return t.store.save(clean, sanitizeStoredTabs(tabs, active, recentFiles))
}

type tabsStore struct {
	mu       sync.Mutex
	filePath string
}
type tabsFile struct {
	Roots map[string]StoredTabs `json:"roots"`
}

func newTabsStoreIn(filePath string) *tabsStore { return &tabsStore{filePath: filePath} }
func (s *tabsStore) get(root string) (StoredTabs, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	file, ok, err := readJSONFileWithBackup[tabsFile]("tabs", s.filePath)
	if state, exists := file.Roots[root]; err == nil && ok && exists {
		return sanitizeStoredTabs(state.Tabs, state.Active, state.RecentFiles), nil
	}
	return StoredTabs{Tabs: []StoredTab{}}, err
}
func (s *tabsStore) save(root string, state StoredTabs) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	file, ok, err := readJSONFileWithBackup[tabsFile]("tabs", s.filePath)
	if err != nil {
		return err
	}
	if !ok || file.Roots == nil {
		file.Roots = map[string]StoredTabs{}
	}
	if len(state.Tabs) == 0 && len(state.RecentFiles) == 0 {
		delete(file.Roots, root)
	} else {
		file.Roots[root] = state
	}
	return writeJSONFileAtomic(s.filePath, file)
}

func sanitizeStoredTabs(tabs []StoredTab, active string, recentFiles []string) StoredTabs {
	kept, seen, budget, nextActive := make([]StoredTab, 0, min(len(tabs), maxStoredTabs)), map[string]bool{}, 8<<20, ""
	for _, tab := range tabs {
		if len(kept) < maxStoredTabs && (tab.Kind == tabKindMarkdown || tab.Kind == tabKindPreview) && validStoredTabPath(tab.Path) && !seen[tab.Path] {
			seen[tab.Path] = true
			clean := StoredTab{Kind: tab.Kind, Path: tab.Path, ScrollTopLine: max(0, tab.ScrollTopLine)}
			if tab.Kind == tabKindPreview {
				clean.Size = max(0, tab.Size)
			}
			if !math.IsNaN(tab.ScrollTopOffset) && !math.IsInf(tab.ScrollTopOffset, 0) && tab.ScrollTopOffset > 0 {
				clean.ScrollTopOffset = tab.ScrollTopOffset
			}
			if tab.Kind == tabKindMarkdown && len(tab.Selection) > 0 && len(tab.Selection) <= min(maxSelectionBytes, budget) && json.Valid(tab.Selection) {
				clean.Selection, budget = slices.Clone(tab.Selection), budget-len(tab.Selection)
			}
			if tab.Path == active {
				nextActive = tab.Path
			}
			kept = append(kept, clean)
		}
	}
	var recent []string
	seenRecent := map[string]bool{}
	for _, p := range recentFiles {
		if len(recent) < maxRecentFiles && validStoredTabPath(p) && !seenRecent[p] {
			seenRecent[p], recent = true, append(recent, p)
		}
	}
	return StoredTabs{Tabs: kept, Active: nextActive, RecentFiles: recent}
}

func validStoredTabPath(v string) bool {
	return len(v) <= 4096 && validateTreePath(v) == nil && path.Clean(v) == v
}
