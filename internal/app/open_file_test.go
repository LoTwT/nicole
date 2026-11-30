package app

import (
	"path/filepath"
	"testing"

	"github.com/egoist/mygo"
)

func TestOpenedFilesNotifyTheMainWindowWithoutFocus(t *testing.T) {
	mainWindow := &mygo.Window{}
	first := filepath.Join(t.TempDir(), "first.md")
	var notified *mygo.Window
	var signals int

	service := newOpenedFiles(
		func() *mygo.Window { return mainWindow },
		func(win *mygo.Window, signal bool) error {
			notified = win
			if signal {
				signals++
			}
			return nil
		},
	)
	service.addWithOffer(first, "offer-1")

	if notified != mainWindow {
		t.Fatalf("notified window = %p, want the main window %p", notified, mainWindow)
	}
	if signals != 1 {
		t.Errorf("signals = %d, want one", signals)
	}
	if got := service.TakePendingOpenedFilesWithOffers(); len(got) != 1 || got[0] != (PendingOpenedFile{Path: first, OfferID: "offer-1"}) {
		t.Errorf("TakePendingOpenedFilesWithOffers() = %+v, want [{Path:%q OfferID:offer-1}]", got, first)
	}
	if got := service.TakePendingOpenedFilesWithOffers(); len(got) != 0 {
		t.Errorf("second TakePendingOpenedFilesWithOffers() = %+v, want empty", got)
	}
}

func TestOpenedFilesDeliverAFileOnce(t *testing.T) {
	mainWindow := &mygo.Window{}
	path := filepath.Join(t.TempDir(), "note.md")
	var signals int
	service := newOpenedFiles(
		func() *mygo.Window { return mainWindow },
		func(*mygo.Window, bool) error {
			signals++
			return nil
		},
	)

	service.addWithOffer(path, "offer-1")
	service.addWithOffer(path, "offer-1")

	if signals != 1 {
		t.Errorf("signals = %d, want one for a duplicate pending file", signals)
	}
	got := service.TakePendingOpenedFilesWithOffers()
	if len(got) != 1 || got[0] != (PendingOpenedFile{Path: path, OfferID: "offer-1"}) {
		t.Errorf("TakePendingOpenedFilesWithOffers() = %+v, want [{Path:%q OfferID:offer-1}]", got, path)
	}
	if got := service.TakePendingOpenedFilesWithOffers(); len(got) != 0 {
		t.Errorf("second TakePendingOpenedFilesWithOffers() = %+v, want empty", got)
	}
}

func TestOpenedFilesStayPendingWithoutAWindow(t *testing.T) {
	path := filepath.Join(t.TempDir(), "note.md")
	service := newOpenedFiles(
		func() *mygo.Window { return nil },
		func(*mygo.Window, bool) error {
			t.Fatal("emitted without a window")
			return nil
		},
	)
	service.addWithOffer(path, "offer-1")
	if got := service.TakePendingOpenedFilesWithOffers(); len(got) != 1 || got[0] != (PendingOpenedFile{Path: path, OfferID: "offer-1"}) {
		t.Errorf("TakePendingOpenedFilesWithOffers() = %+v, want [{Path:%q OfferID:offer-1}]", got, path)
	}
}

func TestOpenedFilesKeepTheLatestOfferIdentity(t *testing.T) {
	path := filepath.Join(t.TempDir(), "note.md")
	service := newOpenedFiles(
		func() *mygo.Window { return &mygo.Window{} },
		func(*mygo.Window, bool) error { return nil },
	)

	service.addWithOffer(path, "offer-1")
	service.addWithOffer(path, "offer-2")
	entries := service.TakePendingOpenedFilesWithOffers()
	if len(entries) != 1 {
		t.Fatalf("pending entries = %+v, want one", entries)
	}
	if entries[0].Path != path || entries[0].OfferID != "offer-2" {
		t.Errorf("pending entry = %+v, want path with newest offer", entries[0])
	}
	if got := service.TakePendingOpenedFilesWithOffers(); len(got) != 0 {
		t.Errorf("second drain = %+v, want empty", got)
	}
}

func TestOpenFileEventName(t *testing.T) {
	if got := appOpenFile.Name(); got != "app:open-file" {
		t.Errorf("event name = %q, want app:open-file", got)
	}
}
