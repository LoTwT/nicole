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
	return newOpenedFiles(firstAppWindow, func(win *mygo.Window, signal bool) error {
		return appOpenFile.Emit(win, signal)
	})
}

func newOpenedFiles(window func() *mygo.Window, emit func(*mygo.Window, bool) error) *OpenedFiles {
	return &OpenedFiles{window: window, emit: emit}
}

func firstAppWindow() *mygo.Window {
	windows := mygo.Windows()
	if len(windows) == 0 {
		return nil
	}
	return windows[0]
}

func (s *OpenedFiles) addWithOffer(path, offerID string) {
	if path == "" || offerID == "" {
		return
	}
	if absolute, err := filepath.Abs(path); err == nil {
		path = absolute
	}
	path = filepath.Clean(path)
	if !filepath.IsAbs(path) {
		return
	}

	s.mu.Lock()
	for index, pending := range s.pending {
		if pending.Path == path {
			s.pending[index].OfferID = offerID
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
	pending := s.pending
	s.pending = nil
	if pending == nil {
		return []PendingOpenedFile{}
	}
	return append([]PendingOpenedFile(nil), pending...)
}
