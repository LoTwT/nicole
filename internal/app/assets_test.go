package app

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

func TestPasteImage(t *testing.T) {
	t.Run("savesPNGInAssetsFromNestedAndRootAndSymlinkDocs", func(t *testing.T) {
		ws, root, gen := newTestWorkspace(t, map[string]string{
			"notes/chapter.md":    "# Chapter",
			"root.md":             "# Root",
			"deep/nested/real.md": "# Real",
		})
		assets := testAssets(ws, pngClipboard())

		imgs := must2(assets.PasteImage("notes/chapter.md", gen))(t)
		requireEqual(t, len(imgs), 1)
		requireEqual(t, imgs[0].Path, "assets/image-20261101-120000.png")
		requireEqual(t, imgs[0].Markdown, "![](../assets/image-20261101-120000.png)")
		requireFileBytes(t, filepath.Join(root, "assets", "image-20261101-120000.png"), testPNG())

		rootImgs := must2(assets.PasteImage("root.md", gen))(t)
		requireEqual(t, rootImgs[0].Markdown, "![](assets/image-20261101-120000-2.png)")

		if err := os.Symlink(filepath.Join("deep", "nested", "real.md"), filepath.Join(root, "link.md")); err == nil {
			linkImgs := must2(assets.PasteImage("link.md", gen))(t)
			requireEqual(t, linkImgs[0].Markdown, "![](assets/image-20261101-120000-3.png)")
		}
	})

	t.Run("renamesCollisions", func(t *testing.T) {
		ws, _, gen := newTestWorkspace(t, map[string]string{"chapter.md": "# Chapter"})
		assets := testAssets(ws, pngClipboard())
		for _, want := range []string{
			"assets/image-20261101-120000.png",
			"assets/image-20261101-120000-2.png",
			"assets/image-20261101-120000-3.png",
		} {
			requireEqual(t, must2(assets.PasteImage("chapter.md", gen))(t)[0].Path, want)
		}
	})

	t.Run("rejectsStaleGeneration", func(t *testing.T) {
		ws, _, stale := newTestWorkspace(t, map[string]string{"chapter.md": "# First"})
		second := realTempDir(t)
		mustWriteText(t, filepath.Join(second, "chapter.md"), "# Second")
		must2(ws.open(second))(t)

		_, err := testAssets(ws, pngClipboard()).PasteImage("chapter.md", stale)
		requireErrIs(t, err, errWorkspaceChange)
		requireNotExist(t, filepath.Join(second, "assets"))
	})

	t.Run("requiresValidClipboardImage", func(t *testing.T) {
		ws, root, gen := newTestWorkspace(t, map[string]string{"chapter.md": "# Chapter"})
		_, err := testAssets(ws, fakeClipboard{}).PasteImage("chapter.md", gen)
		requireErrIs(t, err, errNoClipboardImage)
		_, err = testAssets(ws, fakeClipboard{image: []byte("not png")}).PasteImage("chapter.md", gen)
		requireErrIs(t, err, errUnsupportedImage)
		requireNotExist(t, filepath.Join(root, "assets"))
	})

	t.Run("rejectsDocumentOutsideWorkspace", func(t *testing.T) {
		ws, _, gen := newTestWorkspace(t, nil)
		for _, doc := range []string{"chapter.md", "../chapter.md", "notes/chapter.txt"} {
			_, err := testAssets(ws, pngClipboard()).PasteImage(doc, gen)
			requireErr(t, err)
		}
	})

	t.Run("rejectsSymlinkedAssetsFolder", func(t *testing.T) {
		root, outside := realTempDir(t), realTempDir(t)
		mustWriteText(t, filepath.Join(root, "chapter.md"), "# Chapter")
		mustSymlink(t, outside, filepath.Join(root, "assets"))
		ws := openTestWorkspace(t, root)

		_, err := testAssets(ws, pngClipboard()).PasteImage("chapter.md", ws.openGeneration())
		requireErrIs(t, err, errAssetsNotFolder)
		requireEqual(t, len(must2(os.ReadDir(outside))(t)), 0)
	})

	t.Run("failureLeavesNoFile", func(t *testing.T) {
		ws, root, gen := newTestWorkspace(t, map[string]string{"chapter.md": "# Chapter"})
		assets := testAssets(ws, pngClipboard())
		linkFailed := errors.New("link failed")
		assets.write = func(r *os.Root, target string, data []byte) error {
			hooks := defaultNewFileHooks()
			hooks.link = func(*os.Root, string, string) error { return linkFailed }
			return writeNewWorkspaceFileWithHooks(r, target, data, hooks)
		}
		_, err := assets.PasteImage("chapter.md", gen)
		requireErrIs(t, err, linkFailed)
		requireEqual(t, len(must2(os.ReadDir(filepath.Join(root, "assets")))(t)), 0)
	})

	t.Run("usesClipboardFilesBeforeBitmapAndBlocksNonImageFallback", func(t *testing.T) {
		ws, root, gen := newTestWorkspace(t, map[string]string{"chapter.md": "# Chapter"})
		source := filepath.Join(t.TempDir(), "copied.JPG")
		mustWriteFile(t, source, testJPEG())

		imgs := must2(testAssets(ws, fakeClipboard{image: testPNG(), files: []string{source}}).PasteImage("chapter.md", gen))(t)
		requireTrue(t, len(imgs) == 1 && imgs[0].Path == "assets/copied.jpg", "imgs = %+v", imgs)
		requireFileBytes(t, filepath.Join(root, "assets", "copied.jpg"), testJPEG())

		ws2, root2, gen2 := newTestWorkspace(t, map[string]string{"chapter.md": "# Chapter"})
		txt := filepath.Join(t.TempDir(), "notes.txt")
		mustWriteText(t, txt, "text")
		_, err := testAssets(ws2, fakeClipboard{image: testPNG(), files: []string{txt}}).PasteImage("chapter.md", gen2)
		requireErrIs(t, err, errNoClipboardImage)
		requireNotExist(t, filepath.Join(root2, "assets"))
	})
}

func TestWriteNewFileIgnoresPostLinkErrors(t *testing.T) {
	for _, tc := range []struct {
		name  string
		hooks newFileHooks
		check func(t *testing.T, rootDir string)
	}{
		{
			name: "tempCleanupFailure",
			hooks: newFileHooks{
				link:   func(r *os.Root, oldName, newName string) error { return r.Link(oldName, newName) },
				remove: func(*os.Root, string) error { return errors.New("remove failed") },
				sync:   syncRootDirectory,
			},
			check: func(t *testing.T, rootDir string) {
				requireFileBytes(t, filepath.Join(rootDir, "assets", "one.png"), testPNG())
			},
		},
		{
			name: "directorySyncFailure",
			hooks: newFileHooks{
				link:   func(r *os.Root, oldName, newName string) error { return r.Link(oldName, newName) },
				remove: (*os.Root).Remove,
				sync:   func(*os.Root, string) error { return errors.New("sync failed") },
			},
			check: func(t *testing.T, rootDir string) {
				entries := must2(os.ReadDir(filepath.Join(rootDir, "assets")))(t)
				requireTrue(t, len(entries) == 1 && entries[0].Name() == "one.png", "entries = %v", entries)
			},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rootDir := t.TempDir()
			root := must2(os.OpenRoot(rootDir))(t)
			defer root.Close()
			requireNoErr(t, root.Mkdir("assets", 0o777))
			requireNoErr(t, writeNewWorkspaceFileWithHooks(root, "assets/one.png", testPNG(), tc.hooks))
			tc.check(t, rootDir)
		})
	}
}

func acceptAndImport(t *testing.T, assets *Assets, doc string, gen int, paths ...string) ([]SavedImage, error) {
	t.Helper()
	token, ok := assets.acceptDrop(paths)
	requireTrue(t, ok, "acceptDrop(%v) failed", paths)
	return assets.ImportImages(doc, gen, token)
}

func TestImportImages(t *testing.T) {
	t.Run("copiesAndSkipsNonImages", func(t *testing.T) {
		ws, root, gen := newTestWorkspace(t, map[string]string{"notes/chapter.md": "# Chapter"})
		src := filepath.Join(t.TempDir(), "my photo.JPG")
		txt := filepath.Join(t.TempDir(), "notes.txt")
		mustWriteFile(t, src, testJPEG())
		mustWriteText(t, txt, "text")

		imgs := must2(acceptAndImport(t, testAssets(ws, fakeClipboard{}), "notes/chapter.md", gen, src, txt))(t)
		requireEqual(t, len(imgs), 1)
		requireEqual(t, imgs[0].Path, "assets/my-photo.jpg")
		requireEqual(t, imgs[0].Markdown, "![](../assets/my-photo.jpg)")
		requireFileBytes(t, filepath.Join(root, "assets", "my-photo.jpg"), testJPEG())
	})

	t.Run("renamesCollisions", func(t *testing.T) {
		ws, _, gen := newTestWorkspace(t, map[string]string{"chapter.md": "# Chapter"})
		first := filepath.Join(t.TempDir(), "photo.png")
		second := filepath.Join(t.TempDir(), "photo.png")
		mustWriteFile(t, first, testPNG())
		mustWriteFile(t, second, testPNG())

		imgs := must2(acceptAndImport(t, testAssets(ws, fakeClipboard{}), "chapter.md", gen, first, second))(t)
		requireEqual(t, len(imgs), 2)
		requireEqual(t, imgs[0].Path, "assets/photo.png")
		requireEqual(t, imgs[1].Path, "assets/photo-2.png")
	})

	t.Run("acceptsValidSVG", func(t *testing.T) {
		ws, _, gen := newTestWorkspace(t, map[string]string{"chapter.md": "# Chapter"})
		src := filepath.Join(t.TempDir(), "diagram.svg")
		mustWriteText(t, src, `<?xml version="1.0"?><!-- drawing --><svg xmlns="http://www.w3.org/2000/svg"></svg>`)
		imgs := must2(acceptAndImport(t, testAssets(ws, fakeClipboard{}), "chapter.md", gen, src))(t)
		requireTrue(t, len(imgs) == 1 && imgs[0].Path == "assets/diagram.svg", "imgs = %+v", imgs)
	})

	t.Run("rejectsInvalidPayloadsBeforeWriting", func(t *testing.T) {
		for _, tc := range []struct {
			name  string
			files func(t *testing.T) []string
		}{
			{
				name: "htmlDisguisedAsPNG",
				files: func(t *testing.T) []string {
					p := filepath.Join(t.TempDir(), "fake.png")
					mustWriteText(t, p, "<html><body>not an image</body></html>")
					return []string{p}
				},
			},
			{
				name: "goodFollowedByBadReadsAllBeforeWrite",
				files: func(t *testing.T) []string {
					good := filepath.Join(t.TempDir(), "good.png")
					bad := filepath.Join(t.TempDir(), "bad.png")
					mustWriteFile(t, good, testPNG())
					mustWriteText(t, bad, "not an image")
					return []string{good, bad}
				},
			},
			{
				name: "symlinkSource",
				files: func(t *testing.T) []string {
					outside := filepath.Join(t.TempDir(), "outside.png")
					mustWriteFile(t, outside, testPNG())
					link := filepath.Join(t.TempDir(), "link.png")
					mustSymlink(t, outside, link)
					return []string{link}
				},
			},
			{
				name: "svgWithHTMLRoot",
				files: func(t *testing.T) []string {
					p := filepath.Join(t.TempDir(), "fake.svg")
					mustWriteText(t, p, "\xef\xbb\xbf<?xml version=\"1.0\"?><!-- note -->\n<html><svg></svg></html>")
					return []string{p}
				},
			},
		} {
			t.Run(tc.name, func(t *testing.T) {
				ws, root, gen := newTestWorkspace(t, map[string]string{"chapter.md": "# Chapter"})
				_, err := acceptAndImport(t, testAssets(ws, fakeClipboard{}), "chapter.md", gen, tc.files(t)...)
				requireErrIs(t, err, errUnsupportedImage)
				requireNotExist(t, filepath.Join(root, "assets"))
			})
		}
	})

	t.Run("rollsBackBatchOnWriteFailure", func(t *testing.T) {
		ws, root, gen := newTestWorkspace(t, map[string]string{
			"chapter.md":     "# Chapter",
			"assets/two.png": "existing image",
		})
		first := filepath.Join(t.TempDir(), "one.png")
		second := filepath.Join(t.TempDir(), "two.png")
		mustWriteFile(t, first, testPNG())
		mustWriteFile(t, second, testPNG())

		writeFailed := errors.New("disk full")
		assets := testAssets(ws, fakeClipboard{})
		assets.write = func(r *os.Root, target string, data []byte) error {
			if target == "assets/two-2.png" {
				return writeFailed
			}
			return writeNewWorkspaceFile(r, target, data)
		}
		_, err := acceptAndImport(t, assets, "chapter.md", gen, first, second)
		requireErrIs(t, err, writeFailed)

		entries := must2(os.ReadDir(filepath.Join(root, "assets")))(t)
		requireTrue(t, len(entries) == 1 && entries[0].Name() == "two.png", "entries = %v", entries)
		requireFileText(t, filepath.Join(root, "assets", "two.png"), "existing image")
	})
}

func TestDropTokensAreOneTimeAndExpire(t *testing.T) {
	ws, root, gen := newTestWorkspace(t, map[string]string{"chapter.md": "# Chapter"})
	source := filepath.Join(t.TempDir(), "photo.png")
	mustWriteFile(t, source, testPNG())

	assets := testAssets(ws, fakeClipboard{})
	token, ok := assets.acceptDrop([]string{source})
	requireTrue(t, ok, "acceptDrop failed")

	_, err := assets.ImportImages("chapter.md", gen, "unknown")
	requireErrIs(t, err, errDropToken)
	must2(assets.ImportImages("chapter.md", gen, token))(t)
	_, err = assets.ImportImages("chapter.md", gen, token)
	requireErrIs(t, err, errDropToken)

	assets.now = func() time.Time { return time.Date(2026, time.November, 1, 12, 0, 11, 0, time.Local) }
	token, ok = assets.acceptDrop([]string{source})
	requireTrue(t, ok, "acceptDrop failed")
	assets.now = func() time.Time { return time.Date(2026, time.November, 1, 12, 0, 22, 0, time.Local) }
	_, err = assets.ImportImages("chapter.md", gen, token)
	requireErrIs(t, err, errDropToken)

	requireEqual(t, len(must2(os.ReadDir(filepath.Join(root, "assets")))(t)), 1)
}

func TestConcurrentPastesDoNotOverwrite(t *testing.T) {
	_, root, _ := newTestWorkspace(t, map[string]string{"chapter.md": "# Chapter"})
	firstWS := openTestWorkspace(t, root)
	secondWS := openTestWorkspace(t, root)

	first := testAssets(firstWS, fakeClipboard{image: append(testPNG(), []byte("one")...)})
	second := testAssets(secondWS, fakeClipboard{image: append(testPNG(), []byte("two")...)})
	baseWrite := first.write
	entered := make(chan struct{}, 2)
	release := make(chan struct{})
	barrier := func(r *os.Root, target string, data []byte) error {
		entered <- struct{}{}
		<-release
		return baseWrite(r, target, data)
	}
	first.write, second.write = barrier, barrier

	var wg sync.WaitGroup
	wg.Add(2)
	errs := make([]error, 2)
	go func() { defer wg.Done(); _, errs[0] = first.PasteImage("chapter.md", firstWS.openGeneration()) }()
	go func() { defer wg.Done(); _, errs[1] = second.PasteImage("chapter.md", secondWS.openGeneration()) }()
	<-entered
	<-entered
	close(release)
	wg.Wait()
	requireNoErr(t, errs[0])
	requireNoErr(t, errs[1])

	entries := must2(os.ReadDir(filepath.Join(root, "assets")))(t)
	requireEqual(t, len(entries), 2)
	contents := map[string]bool{}
	for _, entry := range entries {
		contents[mustReadText(t, filepath.Join(root, "assets", entry.Name()))] = true
	}
	requireEqual(t, len(contents), 2)
}

func TestSVGDetectionAndSanitizeImageBase(t *testing.T) {
	for _, tc := range []struct {
		name, data string
		want       bool
	}{
		{"plain", `<svg></svg>`, true},
		{"xml and comment", "\xef\xbb\xbf<?xml version=\"1.0\"?>\n<!-- x -->\n<svg version=\"1.1\"></svg>", true},
		{"doctype", `<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd"><svg></svg>`, true},
		{"html wrapper", `<html><svg></svg></html>`, false},
		{"prefix only", `<svgx></svgx>`, false},
		{"script before svg", `<script>alert(1)</script><svg></svg>`, false},
		{"unterminated declaration", `<?xml version="1.0"`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			requireEqual(t, isSVG([]byte(tc.data)), tc.want)
		})
	}

	for _, tc := range []struct{ name, want string }{
		{"photo", "photo"},
		{"my photo", "my-photo"},
		{"a:b*c?", "a-b-c"},
		{"  ..name..  ", "name"},
		{"照片", "照片"},
		{"line\nbreak", "line-break"},
		{strings.Repeat("a", 80), strings.Repeat("a", 60)},
	} {
		requireEqual(t, sanitizeImageBase(tc.name), tc.want)
	}
}

func TestAssetDropHandlerEmitsTokenAndImports(t *testing.T) {
	ws, _, gen := newTestWorkspace(t, map[string]string{"chapter.md": "# Chapter"})
	source := filepath.Join(t.TempDir(), "photo.png")
	mustWriteFile(t, source, testPNG())

	assets := testAssets(ws, fakeClipboard{})
	var emitted AssetDrop
	handler := newAssetDropHandler(assets, ws, func(drop AssetDrop) error {
		emitted = drop
		return nil
	})
	handler(&mygo.FileDropEvent{Paths: []string{source}, X: 12, Y: 34})
	requireTrue(t, emitted.Token != "" && emitted.X == 12 && emitted.Y == 34, "emitted = %+v", emitted)

	imgs := must2(assets.ImportImages("chapter.md", gen, emitted.Token))(t)
	requireTrue(t, len(imgs) == 1 && imgs[0].Path == "assets/photo.png", "imgs = %+v", imgs)
}

func TestSaveImagesSerializesOnWorkspaceReferenceLock(t *testing.T) {
	ws, root, gen := newTestWorkspace(t, map[string]string{"chapter.md": "# Chapter"})
	clipboardRead := make(chan struct{})
	assets := testAssets(ws, fakeClipboard{
		image:  testPNG(),
		onRead: func() { close(clipboardRead) },
	})

	ws.referenceMu.Lock()
	done := make(chan error, 1)
	go func() {
		_, err := assets.PasteImage("chapter.md", gen)
		done <- err
	}()

	<-clipboardRead
	select {
	case err := <-done:
		ws.referenceMu.Unlock()
		t.Fatalf("PasteImage finished while referenceMu was held: %v", err)
	case <-time.After(30 * time.Millisecond):
	}
	if _, err := os.Stat(filepath.Join(root, "assets")); !errors.Is(err, os.ErrNotExist) {
		ws.referenceMu.Unlock()
		t.Fatalf("assets folder created while referenceMu was held: %v", err)
	}

	ws.referenceMu.Unlock()
	requireNoErr(t, <-done)
	requireExists(t, filepath.Join(root, "assets", "image-20261101-120000.png"))
}
