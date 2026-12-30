package app

import (
	"os"
	"path/filepath"
	"testing"
)

func TestOpenFolderAuthorizationAndMissingPaths(t *testing.T) {
	t.Run("acceptsOnlyKnownAndRecordsRecent", func(t *testing.T) {
		root, other := realTempDir(t), realTempDir(t)
		ws := NewWorkspace()
		_, err := ws.OpenFolder(other)
		requireErrIs(t, err, errFolderNotChosen)

		env := newTestSettingsEnv(t)
		requireNoErr(t, env.store.update(func(s *AppSettings) { s.RecentFolders = []string{root} }))
		ws.useSettings(env.store)

		requireEqual(t, must2(ws.OpenFolder(root))(t).Root, root)
		_, err = ws.OpenFolder(other)
		requireErrIs(t, err, errFolderNotChosen)

		pickedWS := NewWorkspace()
		pickedEnv := newTestSettingsEnv(t)
		pickedWS.useSettings(pickedEnv.store)
		pickedWS.lastPicked = root
		must2(pickedWS.OpenFolder(root))(t)
		requireEqual(t, pickedWS.lastPicked, "")
		requireDeepEqual(t, pickedEnv.mustGet().RecentFolders, []string{root})
	})

	t.Run("reportsMissingFolder", func(t *testing.T) {
		parent := realTempDir(t)
		missingLeaf := filepath.Join(parent, "missing")
		missingNested := filepath.Join(missingLeaf, "nested")
		env := newTestSettingsEnv(t)
		requireNoErr(t, env.store.update(func(s *AppSettings) { s.RecentFolders = []string{missingLeaf, missingNested} }))
		ws := NewWorkspace()
		ws.useSettings(env.store)

		for _, r := range []string{missingLeaf, missingNested} {
			_, err := ws.OpenFolder(r)
			requireErrIs(t, err, errFolderMissing)
			requireEqual(t, err.Error(), "workspace: folder does not exist")
		}
	})

	t.Run("acceptsParentOfOfferedFile", func(t *testing.T) {
		root := realTempDir(t)
		file := filepath.Join(root, "note.md")
		mustWriteText(t, file, "text")
		svc := NewSingleFileService()
		svc.offer(file)
		ws := NewWorkspace()
		ws.useOfferedFiles(svc.offeredPaths, svc.takeOfferedFolder)

		requireEqual(t, must2(ws.OpenFolder(root))(t).Root, root)
		requireEqual(t, len(svc.offeredPaths()), 0)
	})
}

func TestForbiddenWorkspaceRootAndHomePolicies(t *testing.T) {
	if home, err := os.UserHomeDir(); err == nil {
		requireTrue(t, forbiddenWorkspaceRoot(string(filepath.Separator)), "root not forbidden")
		requireTrue(t, forbiddenWorkspaceRoot(filepath.Clean(home)), "home %q not forbidden", home)
		requireTrue(t, !forbiddenWorkspaceRoot(t.TempDir()), "tempDir treated as forbidden")
	}

	home := realTempDir(t)
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)

	pickedWS := NewWorkspace()
	pickedWS.lastPicked = home
	must2(pickedWS.OpenFolder(home))(t)
	must2(pickedWS.OpenFolder(home))(t)

	recentEnv := newTestSettingsEnv(t)
	requireNoErr(t, recentEnv.store.update(func(s *AppSettings) { s.RecentFolders = []string{home} }))
	recentWS := NewWorkspace()
	recentWS.useSettings(recentEnv.store)
	must2(recentWS.OpenFolder(home))(t)

	file := filepath.Join(home, "note.md")
	mustWriteText(t, file, "text")
	svc := NewSingleFileService()
	svc.offer(file)
	offeredWS := NewWorkspace()
	offeredWS.useOfferedFiles(svc.offeredPaths, svc.takeOfferedFolder)
	_, err := offeredWS.OpenFolder(home)
	requireErrIs(t, err, errFolderForbidden)
	root, _ := offeredWS.state.snapshot()
	requireEqual(t, root, "")
}
