package app

import (
	"errors"
	"os"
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

func TestOpenedFilesIgnoreEmptyOfferIdentity(t *testing.T) {
	path := filepath.Join(t.TempDir(), "note.md")
	var signals int
	service := newOpenedFiles(
		func() *mygo.Window { return &mygo.Window{} },
		func(*mygo.Window, bool) error {
			signals++
			return nil
		},
	)

	service.addWithOffer(path, "")
	service.addWithOffer("", "offer-1")
	if signals != 0 {
		t.Fatalf("signals = %d, want 0 for empty path or offer ID", signals)
	}
	if got := service.TakePendingOpenedFilesWithOffers(); len(got) != 0 {
		t.Fatalf("pending = %+v, want empty", got)
	}

	service.addWithOffer(path, "offer-1")
	service.addWithOffer(path, "")
	entries := service.TakePendingOpenedFilesWithOffers()
	if len(entries) != 1 || entries[0].OfferID != "offer-1" {
		t.Fatalf("pending after empty offer update = %+v, want offer-1 preserved", entries)
	}
}

func TestOpenedFilesAndSingleFileOfferNormalizeRelativePaths(t *testing.T) {
	root := resolveTestPath(t, t.TempDir())
	sub := filepath.Join(root, "sub")
	if err := os.MkdirAll(sub, 0o755); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(sub, "note.md")
	if err := os.WriteFile(target, []byte("# Relative\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Chdir(root)

	singles := NewSingleFileService()
	opened := newOpenedFiles(
		func() *mygo.Window { return nil },
		func(*mygo.Window, bool) error { return nil },
	)

	if badOffer := singles.offer(""); badOffer != "" {
		t.Fatalf("offer(\"\") = %q, want empty", badOffer)
	}

	relInput := filepath.Join("sub", "note.md")
	offerID := singles.offer(relInput)
	if offerID == "" {
		t.Fatal("offer(relative) returned empty offerID")
	}
	opened.addWithOffer(relInput, offerID)

	entries := opened.TakePendingOpenedFilesWithOffers()
	if len(entries) != 1 {
		t.Fatalf("pending entries = %+v, want 1", entries)
	}
	if entries[0].Path != target || entries[0].OfferID != offerID {
		t.Fatalf("pending entry = %+v, want Path=%q OfferID=%q", entries[0], target, offerID)
	}
	accepted, err := singles.AcceptSingleFile(entries[0].Path, entries[0].OfferID)
	if err != nil {
		t.Fatalf("AcceptSingleFile(normalized relative offer) = %v", err)
	}
	if accepted.Path != target {
		t.Errorf("accepted.Path = %q, want %q", accepted.Path, target)
	}
	if _, err := singles.AcceptSingleFile(entries[0].Path, entries[0].OfferID); !errors.Is(err, errSingleFileNotGranted) {
		t.Errorf("second AcceptSingleFile = %v, want %v", err, errSingleFileNotGranted)
	}
}
