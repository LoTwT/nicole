package app

import (
	"path/filepath"
	"testing"

	"github.com/egoist/mygo"
)

func TestOpenedFilesDeliveryDeduplicationAndOffers(t *testing.T) {
	requireEqual(t, appOpenFile.Name(), "app:open-file")

	t.Run("notifiesMainWindowOnceAndCoalescesDuplicates", func(t *testing.T) {
		mainWin := &mygo.Window{}
		p := filepath.Join(t.TempDir(), "first.md")
		var notified *mygo.Window
		var signals int
		svc := newOpenedFiles(func() *mygo.Window { return mainWin }, func(win *mygo.Window, sig bool) error {
			notified = win
			if sig {
				signals++
			}
			return nil
		})
		svc.addWithOffer(p, "offer-1")
		svc.addWithOffer(p, "offer-1")

		requireTrue(t, notified == mainWin && signals == 1, "notified=%p signals=%d", notified, signals)
		requireDeepEqual(t, svc.TakePendingOpenedFilesWithOffers(), []PendingOpenedFile{{Path: p, OfferID: "offer-1"}})
		requireEqual(t, len(svc.TakePendingOpenedFilesWithOffers()), 0)
	})

	t.Run("staysPendingWithoutWindowAndKeepsLatestValidOffer", func(t *testing.T) {
		p := filepath.Join(t.TempDir(), "note.md")
		headless := newOpenedFiles(func() *mygo.Window { return nil }, func(*mygo.Window, bool) error {
			t.Fatal("emitted without a window")
			return nil
		})
		headless.addWithOffer(p, "offer-1")
		requireDeepEqual(t, headless.TakePendingOpenedFilesWithOffers(), []PendingOpenedFile{{Path: p, OfferID: "offer-1"}})

		var signals int
		svc := newOpenedFiles(func() *mygo.Window { return &mygo.Window{} }, func(*mygo.Window, bool) error {
			signals++
			return nil
		})
		svc.addWithOffer(p, "")
		svc.addWithOffer("", "offer-1")
		requireTrue(t, signals == 0 && len(svc.TakePendingOpenedFilesWithOffers()) == 0, "accepted empty offer or path")

		svc.addWithOffer(p, "offer-1")
		svc.addWithOffer(p, "offer-2")
		svc.addWithOffer(p, "")
		requireDeepEqual(t, svc.TakePendingOpenedFilesWithOffers(), []PendingOpenedFile{{Path: p, OfferID: "offer-2"}})
		requireEqual(t, len(svc.TakePendingOpenedFilesWithOffers()), 0)
	})

	t.Run("normalizesRelativePathsWithSingleFileOffer", func(t *testing.T) {
		root := realTempDir(t)
		target := filepath.Join(root, "sub", "note.md")
		mustWriteText(t, target, "# Relative\n")
		t.Chdir(root)

		singles := NewSingleFileService()
		requireEqual(t, singles.offer(""), "")

		opened := newOpenedFiles(func() *mygo.Window { return nil }, func(*mygo.Window, bool) error { return nil })
		relInput := filepath.Join("sub", "note.md")
		offerID := singles.offer(relInput)
		requireTrue(t, offerID != "", "empty offerID")
		opened.addWithOffer(relInput, offerID)

		entries := opened.TakePendingOpenedFilesWithOffers()
		requireDeepEqual(t, entries, []PendingOpenedFile{{Path: target, OfferID: offerID}})
		requireEqual(t, must2(singles.AcceptSingleFile(entries[0].Path, entries[0].OfferID))(t).Path, target)
		_, err := singles.AcceptSingleFile(entries[0].Path, entries[0].OfferID)
		requireErrIs(t, err, errSingleFileNotGranted)
	})
}
