package app

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestCreateFileAndFolder(t *testing.T) {
	ws, root, gen := newTestWorkspace(t, map[string]string{"notes/": ""})

	requireEqual(t, must2(ws.CreateFile(".", "first", gen))(t), "first.md")
	requireFileText(t, filepath.Join(root, "first.md"), "")
	requireEqual(t, must2(ws.CreateFile("notes", "draft.md", gen))(t), "notes/draft.md")

	_, err := ws.CreateFile(".", "first", gen)
	requireErrIs(t, err, errTargetExists)
	_, err = ws.CreateFile(".", "image.png", gen)
	requireErrIs(t, err, errNotMarkdown)
	for _, name := range []string{"", ".", "..", "../escape.md", "/absolute.md", `..\escape.md`, "a:b.md", ".DS_Store"} {
		_, err := ws.CreateFile(".", name, gen)
		requireErr(t, err)
	}
	_, err = ws.CreateFile("missing", "note", gen)
	requireErr(t, err)
	_, err = ws.CreateFile(".", "note", gen-1)
	requireErrIs(t, err, errWorkspaceChange)

	requireEqual(t, must2(ws.CreateFolder(".", "empty", gen))(t), "empty")
	requireTrue(t, requireExists(t, filepath.Join(root, "empty")).IsDir(), "not a dir")
	_, err = ws.CreateFolder(".", "empty", gen)
	requireErrIs(t, err, errTargetExists)
	_, err = ws.CreateFolder(".", "a/b", gen)
	requireErr(t, err)
	_, err = ws.CreateFolder(".", "note", gen-1)
	requireErrIs(t, err, errWorkspaceChange)
}

func TestRenameEntry(t *testing.T) {
	ws, root, gen := newTestWorkspace(t, map[string]string{
		"note.md":       "content",
		"other.md":      "other",
		"folder/child/": "",
		"a/":            "",
	})

	requireEqual(t, must2(ws.RenameEntry("note.md", "renamed.md", gen))(t), "renamed.md")
	requireFileText(t, filepath.Join(root, "renamed.md"), "content")
	requireNotExist(t, filepath.Join(root, "note.md"))

	_, err := ws.RenameEntry("renamed.md", "other.md", gen)
	requireErrIs(t, err, errTargetExists)
	requireEqual(t, must2(ws.RenameEntry("renamed.md", "renamed.md", gen))(t), "renamed.md")

	must2(ws.RenameEntry("folder", "renamed-folder", gen))(t)
	requireTrue(t, requireExists(t, filepath.Join(root, "renamed-folder", "child")).IsDir(), "lost child")

	for _, name := range []string{"", ".", "..", "a/b", `a\b`, "a:b", ".DS_Store"} {
		_, err := ws.RenameEntry("renamed.md", name, gen)
		requireErr(t, err)
	}
	_, err = ws.RenameEntry("renamed.md", "a/b", gen)
	requireErrIs(t, err, errInvalidName)
	requireNotExist(t, filepath.Join(root, "a", "b"))
	requireExists(t, filepath.Join(root, "renamed.md"))

	_, err = ws.RenameEntry("missing.md", "new.md", gen)
	requireErr(t, err)
	_, err = ws.RenameEntry("renamed.md", "new.md", gen-1)
	requireErrIs(t, err, errWorkspaceChange)
}

func TestTrashOpenAndRevealGuards(t *testing.T) {
	t.Run("trash", func(t *testing.T) {
		log := stubSystemActions(t)
		ws, root, gen := newTestWorkspace(t, map[string]string{"note.md": "x", "folder/": ""})
		requireNoErr(t, ws.TrashEntry("note.md", gen))
		requireNoErr(t, ws.TrashEntry("folder", gen))
		requireDeepEqual(t, log.trashed, []string{filepath.Join(root, "note.md"), filepath.Join(root, "folder")})
		for _, rel := range []string{".", "..", "../escape", "/absolute", ".git"} {
			requireErr(t, ws.TrashEntry(rel, gen))
		}
		requireErrIs(t, ws.TrashEntry("note.md", gen-1), errWorkspaceChange)
		requireEqual(t, len(log.trashed), 2)
	})

	t.Run("trashRejectsSymlink", func(t *testing.T) {
		skipOnWindows(t)
		stubSystemActions(t)
		ws, root, gen := newTestWorkspace(t, nil)
		outside := filepath.Join(realTempDir(t), "secret.md")
		mustWriteText(t, outside, "secret")
		mustSymlink(t, outside, filepath.Join(root, "secret.md"))
		requireErrIs(t, ws.TrashEntry("secret.md", gen), errSymlinkEntry)
	})

	t.Run("openAndReveal", func(t *testing.T) {
		log := stubSystemActions(t)
		ws, root, gen := newTestWorkspace(t, map[string]string{"image.png": "png", "folder/": ""})
		requireNoErr(t, ws.OpenWithDefaultApp(context.Background(), "image.png", gen))
		requireErrIs(t, ws.OpenWithDefaultApp(context.Background(), "folder", gen), errNotRegular)
		requireErr(t, ws.OpenWithDefaultApp(context.Background(), "../escape", gen))
		requireErrIs(t, ws.OpenWithDefaultApp(context.Background(), "image.png", gen-1), errWorkspaceChange)

		for _, rel := range []string{".", "image.png", "folder"} {
			requireNoErr(t, ws.RevealEntry(rel, gen))
		}
		requireErr(t, ws.RevealEntry("../escape", gen))
		requireDeepEqual(t, log.opened, []string{filepath.Join(root, "image.png")})
		requireDeepEqual(t, log.revealed, []string{root, filepath.Join(root, "image.png"), filepath.Join(root, "folder")})
	})

	t.Run("revealImage", func(t *testing.T) {
		log := stubSystemActions(t)
		ws, root, gen := newTestWorkspace(t, map[string]string{
			"image.png":              "png",
			"assets/photo.JPG":       "jpg",
			"note.txt":               "text",
			".hidden/photo.png":      "png",
			"node_modules/photo.png": "png",
			"fake.png/":              "",
		})
		requireNoErr(t, ws.RevealImage("image.png", gen))
		requireNoErr(t, ws.RevealImage("assets/photo.JPG", gen))
		requireDeepEqual(t, log.revealed, []string{filepath.Join(root, "image.png"), filepath.Join(root, "assets", "photo.JPG")})

		for name, want := range map[string]error{
			"note.txt": errUnsupportedImage, "missing.png": os.ErrNotExist,
			"fake.png": errNotRegular, ".hidden/photo.png": errIgnoredFolder, "node_modules/photo.png": errIgnoredFolder,
		} {
			requireErrIs(t, ws.RevealImage(name, gen), want)
		}
		requireErr(t, ws.RevealImage("../escape.png", gen))
		requireErrIs(t, ws.RevealImage("image.png", gen-1), errWorkspaceChange)
		requireEqual(t, len(log.revealed), 2)
	})

	t.Run("revealImageRejectsSymlink", func(t *testing.T) {
		skipOnWindows(t)
		log := stubSystemActions(t)
		ws, root, gen := newTestWorkspace(t, nil)
		outside := filepath.Join(realTempDir(t), "secret.png")
		mustWriteText(t, outside, "png")
		mustSymlink(t, outside, filepath.Join(root, "secret.png"))
		requireErrIs(t, ws.RevealImage("secret.png", gen), errPathOutside)
		requireEqual(t, len(log.revealed), 0)
	})
}

func TestOpenWithDefaultAppPoliciesAndConfirmations(t *testing.T) {
	t.Run("allowsDirectDocumentAndImageTypes", func(t *testing.T) {
		log := stubSystemActions(t)
		conf := &openConfirmationLog{}
		stubOpenConfirmation(t, conf)
		names := []string{"photo.png", "paper.pdf", "notes.txt", "report.docx"}
		files := map[string]string{}
		for _, n := range names {
			files[n] = "x"
		}
		ws, _, gen := newTestWorkspace(t, files)
		for _, n := range names {
			requireNoErr(t, ws.OpenWithDefaultApp(context.Background(), n, gen))
		}
		requireTrue(t, len(log.opened) == 4 && conf.calls == 0, "opened=%v calls=%d", log.opened, conf.calls)
	})

	t.Run("rejectsLaunchersAndCoversExtensions", func(t *testing.T) {
		launchers := []string{
			"run.bat", "run.exe", "run.ps1", "run.command", "run.desktop", "run.jar", "run.lnk",
			"run.application", "run.appref-ms", "run.settingcontent-ms", "run.msp", "run.chm", "run.jnlp", "run.ws",
		}
		files := map[string]string{"sample": "x"}
		for _, n := range launchers {
			files[n] = "x"
		}
		log := stubSystemActions(t)
		conf := &openConfirmationLog{allow: true}
		stubOpenConfirmation(t, conf)
		ws, root, gen := newTestWorkspace(t, files)
		for _, n := range launchers {
			requireErrIs(t, ws.OpenWithDefaultApp(context.Background(), n, gen), errLauncherType)
		}
		requireTrue(t, len(log.opened) == 0 && conf.calls == 0, "opened=%v calls=%d", log.opened, conf.calls)

		info := requireExists(t, filepath.Join(root, "sample"))
		for _, ext := range []string{
			".com", ".exe", ".bat", ".cmd", ".vbs", ".vbe", ".js", ".jse",
			".wsf", ".wsh", ".msc", ".cpl", ".scr", ".msi", ".ps1", ".lnk",
			".url", ".hta", ".scf", ".reg",
			".command", ".tool", ".terminal", ".fileloc", ".inetloc", ".webloc",
			".jar", ".pkg", ".scpt", ".desktop",
			".application", ".appref-ms", ".settingcontent-ms", ".msp", ".chm", ".jnlp", ".ws",
		} {
			requireEqual(t, classifyOpenAction("file"+ext, info), openRejected)
		}
	})

	t.Run("rechecksSymlinkSwapAfterConfirmation", func(t *testing.T) {
		skipOnWindows(t)
		log := stubSystemActions(t)
		ws, root, gen := newTestWorkspace(t, map[string]string{"archive.xyz": "x"})
		target := filepath.Join(root, "archive.xyz")
		outsideFile := filepath.Join(realTempDir(t), "outside.txt")
		mustWriteText(t, outsideFile, "outside")
		conf := &openConfirmationLog{
			allow: true,
			during: func() {
				mustRemove(t, target)
				mustSymlink(t, outsideFile, target)
			},
		}
		stubOpenConfirmation(t, conf)
		requireErrIs(t, ws.OpenWithDefaultApp(context.Background(), "archive.xyz", gen), errOpenChanged)
		requireTrue(t, conf.calls == 1 && len(log.opened) == 0, "calls=%d opened=%v", conf.calls, log.opened)
	})

	t.Run("confirmsUnknownTypesAndExecutableBit", func(t *testing.T) {
		log := stubSystemActions(t)
		ws, root, gen := newTestWorkspace(t, map[string]string{"archive.xyz": "x", "readme.txt": "x"})

		conf := &openConfirmationLog{allow: false}
		stubOpenConfirmation(t, conf)
		requireNoErr(t, ws.OpenWithDefaultApp(context.Background(), "archive.xyz", gen))
		requireTrue(t, conf.calls == 1 && conf.name == "archive.xyz" && !conf.executable && len(log.opened) == 0, "conf=%+v", conf)

		conf = &openConfirmationLog{allow: true}
		stubOpenConfirmation(t, conf)
		requireNoErr(t, ws.OpenWithDefaultApp(context.Background(), "archive.xyz", gen))
		requireDeepEqual(t, log.opened, []string{filepath.Join(root, "archive.xyz")})

		stubOpenConfirmation(t, &openConfirmationLog{allow: true, err: errors.New("dialog failed")})
		requireErr(t, ws.OpenWithDefaultApp(context.Background(), "archive.xyz", gen))

		if os.PathSeparator == '/' {
			mustChmod(t, filepath.Join(root, "readme.txt"), 0o755)
			execConf := &openConfirmationLog{allow: false}
			stubOpenConfirmation(t, execConf)
			requireNoErr(t, ws.OpenWithDefaultApp(context.Background(), "readme.txt", gen))
			requireTrue(t, execConf.calls == 1 && execConf.executable && len(log.opened) == 1, "execConf=%+v", execConf)
		}
	})

	t.Run("renamedMarkdownCannotOpenAsScript", func(t *testing.T) {
		log := stubSystemActions(t)
		conf := &openConfirmationLog{allow: true}
		stubOpenConfirmation(t, conf)
		ws, _, gen := newTestWorkspace(t, nil)

		must2(ws.CreateFile(".", "note", gen))(t)
		requireNoErr(t, ws.WriteFile("note.md", "echo hi", gen))
		must2(ws.RenameEntry("note.md", "note.bat", gen))(t)
		requireErrIs(t, ws.OpenWithDefaultApp(context.Background(), "note.bat", gen), errLauncherType)
		requireTrue(t, len(log.opened) == 0 && conf.calls == 0, "opened=%v calls=%d", log.opened, conf.calls)
		requireNoErr(t, ws.RevealEntry("note.bat", gen))
		requireEqual(t, len(log.revealed), 1)
	})
}

func TestFileOperationsRequireWorkspaceAndRejectSymlinkedFolders(t *testing.T) {
	empty := NewWorkspace()
	_, err := empty.CreateFile(".", "note", 1)
	requireErrIs(t, err, errNoWorkspace)
	_, err = empty.ListDirectory(".")
	requireErrIs(t, err, errNoWorkspace)
	requireErrIs(t, empty.TrashEntry("note.md", 1), errNoWorkspace)

	skipOnWindows(t)
	ws, root, gen := newTestWorkspace(t, nil)
	outside := realTempDir(t)
	mustSymlink(t, outside, filepath.Join(root, "link"))

	_, err = ws.CreateFile("link", "note", gen)
	requireErr(t, err)
	_, err = ws.CreateFolder("link", "folder", gen)
	requireErr(t, err)
	_, err = ws.ListDirectory("link")
	requireErrIs(t, err, errSymlinkEntry)
	requireNotExist(t, filepath.Join(outside, "note.md"))
}
