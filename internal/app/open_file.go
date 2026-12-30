package app

import (
	"path/filepath"
	"sync"

	"github.com/egoist/mygo"
)

var appOpenFile = mygo.NewEvent[bool]("app:open-file")

type PendingOpenedFile struct {
	Path    string `json:"path"`
	OfferID string `json:"offerId"`
}

type OpenedFiles struct {
	mu      sync.Mutex
	pending []PendingOpenedFile
	window  func() *mygo.Window
	emit    func(*mygo.Window, bool) error
}

func NewOpenedFiles() *OpenedFiles {
	return newOpenedFiles(func() *mygo.Window {
		if wins := mygo.Windows(); len(wins) > 0 {
			return wins[0]
		}
		return nil
	}, func(win *mygo.Window, signal bool) error { return appOpenFile.Emit(win, signal) })
}

func newOpenedFiles(window func() *mygo.Window, emit func(*mygo.Window, bool) error) *OpenedFiles {
	return &OpenedFiles{window: window, emit: emit}
}

func (s *OpenedFiles) addWithOffer(path, offerID string) {
	if path == "" || offerID == "" {
		return
	}
	if abs, err := filepath.Abs(path); err == nil {
		path = abs
	}
	if path = filepath.Clean(path); !filepath.IsAbs(path) {
		return
	}
	canonical := evalClean(path)
	s.mu.Lock()
	for i, p := range s.pending {
		if p.Path == path || evalClean(p.Path) == canonical {
			s.pending[i] = PendingOpenedFile{Path: path, OfferID: offerID}
			s.mu.Unlock()
			return
		}
	}
	s.pending = append(s.pending, PendingOpenedFile{Path: path, OfferID: offerID})
	s.mu.Unlock()
	if win := s.window(); win != nil {
		_ = s.emit(win, true)
	}
}

func (s *OpenedFiles) TakePendingOpenedFilesWithOffers() []PendingOpenedFile {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := append([]PendingOpenedFile{}, s.pending...)
	s.pending = nil
	return out
}
