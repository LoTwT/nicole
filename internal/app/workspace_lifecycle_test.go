package app

import (
	"context"
	"errors"
	"net/http"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

func TestCloseWorkspaceClearsRootAndDependentServices(t *testing.T) {
	root := realTempDir(t)
	mustWriteText(t, filepath.Join(root, "a.md"), "# A\n")
	env := newTestSettingsEnv(t)
	tabsStore := newTabsStoreIn(filepath.Join(t.TempDir(), tabsFileName))
	requireNoErr(t, tabsStore.save(root, StoredTabs{
		Tabs: []StoredTab{{Kind: tabKindMarkdown, Path: "a.md"}}, Active: "a.md",
	}))

	ws := NewWorkspace()
	hashes := newDiskHashes()
	ws.useDiskHashes(hashes)
	ws.useSettings(env.store)
	ws.lastPicked = root
	must2(ws.OpenFolder(root))(t)
	oldGen := ws.openGeneration()
	must2(ws.ReadFile("a.md"))(t)
	_, hasHash := hashes.lookup(filepath.Join(root, "a.md"))
	requireTrue(t, hasHash, "missing recorded hash")

	requireNoErr(t, ws.CloseWorkspace())
	requireEqual(t, ws.openRoot(), "")
	requireTrue(t, ws.openGeneration() > oldGen, "gen did not advance")
	_, hasHash = hashes.lookup(filepath.Join(root, "a.md"))
	requireTrue(t, !hasHash, "disk hash kept after close")

	s := env.mustGet()
	requireTrue(t, s.WorkspaceClosed && len(s.RecentFolders) > 0 && s.RecentFolders[0] == root, "settings = %+v", s)

	for _, call := range []func() error{
		func() error { _, err := ws.ListFiles(); return err },
		func() error { _, err := ws.ReadFile("a.md"); return err },
		func() error { return ws.WriteFile("a.md", "x", oldGen) },
		func() error { _, err := ws.ListDirectory("."); return err },
		func() error { _, err := ws.CreateFile(".", "new", oldGen); return err },
		func() error { _, err := ws.CreateFolder(".", "new", oldGen); return err },
		func() error { _, err := ws.RenameEntry("a.md", "b.md", oldGen); return err },
		func() error { return ws.TrashEntry("a.md", oldGen) },
		func() error { return ws.OpenWithDefaultApp(context.Background(), "a.md", oldGen) },
		func() error { return ws.RevealEntry("a.md", oldGen) },
		func() error { return ws.RevealImage("a.png", oldGen) },
		func() error { _, err := ws.InspectVisibleFile("a.txt", oldGen); return err },
		func() error { _, err := ws.InspectTreeFile("a.txt", oldGen); return err },
		func() error { _, err := ws.ReadPreviewText("a.txt", oldGen); return err },
		func() error { return ws.Watch(context.Background(), oldGen, nil) },
		func() error { _, err := NewAssets(ws).PasteImage("a.md", oldGen); return err },
		func() error { _, err := NewAssets(ws).ImportImages("a.md", oldGen, "token"); return err },
	} {
		requireErrIs(t, call(), errNoWorkspace)
	}

	requireEqual(t, imageRequest(ws.state, http.MethodGet, imageURL(oldGen, "a.png")).Code, http.StatusNotFound)

	tabs := NewWorkspaceTabs(newTabsStoreIn(filepath.Join(t.TempDir(), tabsFileName)))
	tabs.useCurrentRoot(ws.openRoot)
	_, err := tabs.Get(root)
	requireErrIs(t, err, errTabsRootNotCurrent)
	requireErrIs(t, tabs.Save(root, nil, "", nil), errTabsRootNotCurrent)

	stored := must2(tabsStore.get(root))(t)
	requireTrue(t, len(stored.Tabs) == 1 && stored.Tabs[0].Path == "a.md", "stored = %+v", stored)

	requireErrIs(t, NewWorkspace().CloseWorkspace(), errNoWorkspace)
}

func TestClosingKeepsSingleFileHashesAndWorkspaceClosedFlagLifecycle(t *testing.T) {
	root := realTempDir(t)
	singlePath := filepath.Join(root, "single.md")
	mustWriteText(t, singlePath, "# Single\n")
	env := newTestSettingsEnv(t)
	requireTrue(t, !env.mustGet().WorkspaceClosed, "default WorkspaceClosed = true")
	requireNoErr(t, env.store.markWorkspaceClosed())
	requireEqual(t, env.readJSONMap()["workspaceClosed"], any(true))
	requireTrue(t, env.mustGet().WorkspaceClosed, "markWorkspaceClosed not read back")
	requireNoErr(t, env.store.clearWorkspaceClosed())
	_, exists := env.readJSONMap()["workspaceClosed"]
	requireTrue(t, !exists, "workspaceClosed remained in JSON")

	ws := NewWorkspace()
	hashes := newDiskHashes()
	ws.useDiskHashes(hashes)
	ws.useSettings(env.store)
	singles := NewSingleFileService()
	singles.useDiskHashes(hashes)
	file := must2(singles.grant(singlePath))(t)
	ws.useOpenSingleFiles(singles.grantedPaths)
	ws.lastPicked = root
	must2(ws.OpenFolder(root))(t)
	must2(singles.ReadSingleFile(file.Path))(t)
	requireNoErr(t, ws.CloseWorkspace())
	_, ok := hashes.lookup(file.Path)
	requireTrue(t, ok && env.mustGet().WorkspaceClosed, "single-file hash or WorkspaceClosed lost")

	folder := must2(ws.OpenFolder(root))(t)
	requireTrue(t, folder.Generation > 0 && !env.mustGet().WorkspaceClosed, "reopen failed to clear WorkspaceClosed")
}

func TestFolderDropTokensAndAssetDropHandler(t *testing.T) {
	ws := NewWorkspace()
	now := time.Now()
	ws.now = func() time.Time { return now }
	folder, other := realTempDir(t), realTempDir(t)
	file := filepath.Join(folder, "note.md")
	mustWriteText(t, file, "# note\n")

	for _, paths := range [][]string{{folder, other}, {file}, {filepath.Join(folder, "missing")}} {
		_, ok := ws.acceptFolderDrop(paths)
		requireTrue(t, !ok, "accepted invalid drop %v", paths)
	}
	if runtime.GOOS != "windows" {
		link := filepath.Join(t.TempDir(), "link")
		mustSymlink(t, folder, link)
		_, ok := ws.acceptFolderDrop([]string{link})
		requireTrue(t, !ok, "accepted symlink folder drop")
	}

	token, ok := ws.acceptFolderDrop([]string{folder})
	requireTrue(t, ok, "single folder got no token")
	must2(ws.OpenDroppedFolder(token))(t)
	requireEqual(t, ws.openRoot(), folder)
	_, err := ws.OpenDroppedFolder(token)
	requireErrIs(t, err, errFolderDrop)
	_, err = ws.OpenFolder(other)
	requireErrIs(t, err, errFolderNotChosen)

	token, ok = ws.acceptFolderDrop([]string{other})
	requireTrue(t, ok, "second drop got no token")
	now = now.Add(dropTokenLifetime + time.Second)
	_, err = ws.OpenDroppedFolder(token)
	requireErrIs(t, err, errFolderDrop)

	t.Run("failedDropConsumesTokenAndDropClearsWorkspaceClosed", func(t *testing.T) {
		dropWS := NewWorkspace()
		doomed := realTempDir(t)
		tok, ok := dropWS.acceptFolderDrop([]string{doomed})
		requireTrue(t, ok, "no token")
		mustRemoveAll(t, doomed)
		_, err := dropWS.OpenDroppedFolder(tok)
		requireTrue(t, err != nil && !errors.Is(err, errFolderDrop), "err = %v", err)
		_, err = dropWS.OpenDroppedFolder(tok)
		requireErrIs(t, err, errFolderDrop)
		requireEqual(t, dropWS.openRoot(), "")

		env := newTestSettingsEnv(t)
		requireNoErr(t, env.store.markWorkspaceClosed())
		closedWS := NewWorkspace()
		closedWS.useSettings(env.store)
		validTok, ok := closedWS.acceptFolderDrop([]string{realTempDir(t)})
		requireTrue(t, ok, "no token")
		must2(closedWS.OpenDroppedFolder(validTok))(t)
		requireTrue(t, !env.mustGet().WorkspaceClosed, "OpenDroppedFolder did not clear WorkspaceClosed")
	})

	t.Run("assetDropHandlerFolderToken", func(t *testing.T) {
		dropWS := NewWorkspace()
		var emitted AssetDrop
		handler := newAssetDropHandler(NewAssets(dropWS), dropWS, func(d AssetDrop) error { emitted = d; return nil })
		handler(&mygo.FileDropEvent{Paths: []string{folder}})
		requireTrue(t, emitted.Token != "" && emitted.FolderToken != "", "emitted = %+v", emitted)

		emitted = AssetDrop{}
		handler(&mygo.FileDropEvent{Paths: []string{folder, file}})
		requireTrue(t, emitted.Token != "" && emitted.FolderToken == "", "emitted = %+v", emitted)
	})
}

func TestRecoveryListWithoutRootShowsOnlySingleFileCopies(t *testing.T) {
	env := newTestRecoveryEnv(t, true, map[string]string{"a.md": "# A\n"})
	must2(env.ws.ReadFile("a.md"))(t)
	env.saveWS("a.md", "# A\nedited\n")

	file := env.grantSingle(filepath.Join(env.root, "single.md"), "# Single\n")
	env.saveSingle(file.Path, "# Single\nedited\n")

	requireNoErr(t, env.ws.CloseWorkspace())
	listing := must2(env.rec.List(0))(t)
	requireTrue(t, len(listing.Items) == 1 && listing.Items[0].Kind == recoveryKindSingle && listing.OtherFolders == 1, "listing = %+v", listing)
	_, err := env.rec.Save(RecoveryCopy{Kind: recoveryKindWorkspace, Root: env.root, Path: "a.md", LineEnding: "\n", Text: "x"}, env.gen)
	requireErrIs(t, err, errRecoveryGeneration)
}
