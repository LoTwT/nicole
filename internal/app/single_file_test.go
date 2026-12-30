package app

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func newAcceptedSingleFile(t *testing.T, name, content string) (*SingleFileService, SingleFile, string) {
	t.Helper()
	p := filepath.Join(realTempDir(t), name)
	mustWriteText(t, p, content)
	svc := NewSingleFileService()
	return svc, acceptOffered(t, svc, p), p
}

func TestSingleFileGrantWriteAndPermissions(t *testing.T) {
	t.Run("grantIsPerFile", func(t *testing.T) {
		root := realTempDir(t)
		first := filepath.Join(root, "first.md")
		second := filepath.Join(root, "second.md")
		mustWriteText(t, first, "first\r\nline\r\n")
		mustWriteText(t, second, "second")

		svc := NewSingleFileService()
		_, err := svc.ReadSingleFile(first)
		requireErrIs(t, err, errSingleFileNotGranted)

		file := acceptOffered(t, svc, first)
		requireTrue(t, file.Path != "" && file.Name == "first.md", "file = %+v", file)
		requireEqual(t, must2(svc.ReadSingleFile(file.Path))(t), "first\r\nline\r\n")

		_, err = svc.ReadSingleFile(second)
		requireErrIs(t, err, errSingleFileNotGranted)
		requireErrIs(t, svc.WriteSingleFile(second, "overwritten"), errSingleFileNotGranted)
		requireFileText(t, second, "second")
		_, err = svc.AcceptSingleFile(second, "")
		requireErrIs(t, err, errSingleFileNotGranted)
	})

	t.Run("writeIsAtomicAndKeepsMode", func(t *testing.T) {
		svc, file, p := newAcceptedSingleFile(t, "note.md", "old")
		mustChmod(t, p, 0o640)
		requireNoErr(t, svc.WriteSingleFile(file.Path, "new\r\ncontent"))
		requireFileText(t, p, "new\r\ncontent")
		requireUnixPerms(t, p, 0o640)
		requireNoTempFiles(t, filepath.Dir(p))
	})

	t.Run("writeRefusesReadOnly", func(t *testing.T) {
		skipOnWindows(t)
		svc, file, p := newAcceptedSingleFile(t, "note.md", "old")
		mustChmod(t, p, 0o444)
		t.Cleanup(func() { _ = os.Chmod(p, 0o644) })
		requireErrIs(t, svc.WriteSingleFile(file.Path, "new"), errReadOnlyFile)
	})

	t.Run("rejectsNonMarkdownFoldersAndReplacedTargets", func(t *testing.T) {
		root := realTempDir(t)
		txt := filepath.Join(root, "note.txt")
		mustWriteText(t, txt, "text")
		folder := filepath.Join(root, "folder")
		mustMkdirAll(t, folder)

		svc := NewSingleFileService()
		_, err := svc.AcceptSingleFile(txt, svc.offer(txt))
		requireErrIs(t, err, errSingleFileNotMarkdown)
		_, err = svc.AcceptSingleFile(folder, svc.offer(folder))
		requireErrIs(t, err, errNotRegular)
		_, err = svc.AcceptSingleFile("relative.md", "missing")
		requireErrIs(t, err, errSingleFileNotGranted)

		emptyPath := filepath.Join(root, "empty.md")
		largePath := filepath.Join(root, "large.md")
		mustWriteFile(t, emptyPath, nil)
		largeBody := strings.Repeat("markdown line\n", 100000)
		mustWriteText(t, largePath, largeBody)

		emptyFile := acceptOffered(t, svc, emptyPath)
		requireEqual(t, must2(svc.ReadSingleFile(emptyFile.Path))(t), "")
		largeFile := acceptOffered(t, svc, largePath)
		requireEqual(t, must2(svc.ReadSingleFile(largeFile.Path))(t), largeBody)

		mustRemove(t, emptyPath)
		mustMkdirAll(t, emptyPath)
		_, err = svc.ReadSingleFile(emptyFile.Path)
		requireErrIs(t, err, errNotRegular)

		if runtime.GOOS != "windows" {
			outside := filepath.Join(t.TempDir(), "outside.md")
			mustWriteText(t, outside, "outside")
			mustRemove(t, largePath)
			mustSymlink(t, outside, largePath)
			_, err = svc.ReadSingleFile(largeFile.Path)
			requireErrIs(t, err, errNotRegular)
			requireErrIs(t, svc.WriteSingleFile(largeFile.Path, "changed"), errNotRegular)
			requireFileText(t, outside, "outside")
			requireTrue(t, must2(os.Lstat(largePath))(t).Mode()&os.ModeSymlink != 0, "symlink replaced")
		}
	})
}

func TestSingleFileReleaseDeletionAndReveal(t *testing.T) {
	hashes := newDiskHashes()
	svc := NewSingleFileService()
	svc.useDiskHashes(hashes)
	p := filepath.Join(realTempDir(t), "note.md")
	mustWriteText(t, p, "note")

	log := stubSystemActions(t)
	requireErrIs(t, svc.RevealSingleFile(p), errSingleFileNotGranted)

	file := acceptOffered(t, svc, p)
	must2(svc.ReadSingleFile(file.Path))(t)
	_, ok := hashes.lookup(file.Path)
	requireTrue(t, ok, "expected recorded hash")
	requireNoErr(t, svc.RevealSingleFile(file.Path))
	requireDeepEqual(t, log.revealed, []string{file.Path})

	mustRemove(t, p)
	_, err := svc.ReadSingleFile(file.Path)
	requireErr(t, err)
	requireNoErr(t, svc.WriteSingleFile(file.Path, "restored"))
	requireFileText(t, p, "restored")

	svc.ReleaseSingleFile(file.Path)
	_, err = svc.ReadSingleFile(file.Path)
	requireErrIs(t, err, errSingleFileNotGranted)
	_, ok = hashes.lookup(file.Path)
	requireTrue(t, !ok, "recorded hash kept after release")
}

func TestSingleFileOffersAliasesAndFolderConsumption(t *testing.T) {
	t.Run("dismissAndFolderConsume", func(t *testing.T) {
		root := realTempDir(t)
		first := filepath.Join(root, "first.md")
		second := filepath.Join(root, "second.md")
		mustWriteText(t, first, "first")
		mustWriteText(t, second, "second")

		svc := NewSingleFileService()
		firstOffer := svc.offer(first)
		svc.DismissOfferedFile(first, firstOffer)
		_, err := svc.AcceptSingleFile(first, firstOffer)
		requireErrIs(t, err, errSingleFileNotGranted)

		svc.offer(first)
		svc.offer(second)
		requireTrue(t, svc.takeOfferedFolder(root), "takeOfferedFolder missed offered files")
		requireEqual(t, len(svc.offeredPaths()), 0)
		requireTrue(t, !svc.takeOfferedFolder(root), "takeOfferedFolder matched twice")
	})

	t.Run("offerCleanupUsesOwnOccurrence", func(t *testing.T) {
		p := filepath.Join(realTempDir(t), "note.md")
		mustWriteText(t, p, "note")
		svc := NewSingleFileService()
		oldOffer := svc.offer(p)
		newOffer := svc.offer(p)
		requireTrue(t, oldOffer != newOffer, "reused offer identity")

		svc.DismissOfferedFile(p, oldOffer)
		_, err := svc.AcceptSingleFile(p, oldOffer)
		requireErrIs(t, err, errSingleFileNotGranted)
		must2(svc.AcceptSingleFile(p, newOffer))(t)

		pendingOffer := svc.offer(p)
		svc.ReleaseSingleFile(p)
		svc.mu.Lock()
		offeredID := svc.offered[filepath.Clean(p)]
		svc.mu.Unlock()
		requireEqual(t, offeredID, pendingOffer)
		must2(svc.AcceptSingleFile(p, pendingOffer))(t)
	})

	t.Run("symlinksAndCrossDirectoryAliases", func(t *testing.T) {
		skipOnWindows(t)
		dirA, dirB := realTempDir(t), realTempDir(t)
		realFile := filepath.Join(dirB, "real.md")
		linkFile := filepath.Join(dirA, "link.md")
		mustWriteText(t, realFile, "# Real\n")
		mustSymlink(t, realFile, linkFile)

		svc := NewSingleFileService()
		accepted := acceptOffered(t, svc, linkFile)
		requireEqual(t, accepted.Path, realFile)
		requireEqual(t, must2(svc.ReadSingleFile(accepted.Path))(t), "# Real\n")

		oldOffer := svc.offer(linkFile)
		newOffer := svc.offer(realFile)
		requireTrue(t, oldOffer != newOffer, "alias offers reused identity")
		_, err := svc.AcceptSingleFile(linkFile, oldOffer)
		requireErrIs(t, err, errSingleFileNotGranted)
		must2(svc.AcceptSingleFile(realFile, newOffer))(t)
		_, err = svc.AcceptSingleFile(linkFile, newOffer)
		requireErrIs(t, err, errSingleFileNotGranted)

		crossOffer := svc.offer(linkFile)
		requireTrue(t, crossOffer != "", "empty crossOffer")
		ws := NewWorkspace()
		ws.useOfferedFiles(svc.offeredPaths, svc.takeOfferedFolder)
		must2(ws.OpenFolder(dirA))(t)
		requireEqual(t, len(svc.offeredPaths()), 0)
		_, err = ws.OpenFolder(dirB)
		requireErrIs(t, err, errFolderNotChosen)
		_, err = svc.AcceptSingleFile(realFile, crossOffer)
		requireErrIs(t, err, errSingleFileNotGranted)
	})
}

func TestSingleFileConcurrentReleaseDoesNotResurrectDiskHash(t *testing.T) {
	p := filepath.Join(realTempDir(t), "note.md")
	mustWriteText(t, p, "initial\n")

	hashes := newDiskHashes()
	svc := NewSingleFileService()
	svc.useDiskHashes(hashes)

	for i := range 40 {
		file := acceptOffered(t, svc, p)
		runConcurrent(3, func(worker int) {
			switch worker {
			case 0:
				_, _ = svc.ReadSingleFile(file.Path)
			case 1:
				_ = svc.WriteSingleFile(file.Path, "updated\n")
			case 2:
				svc.ReleaseSingleFile(file.Path)
			}
		})
		svc.ReleaseSingleFile(file.Path)
		_, ok := hashes.lookup(file.Path)
		requireTrue(t, !ok, "iteration %d: diskHash remained after ReleaseSingleFile", i)
	}
}
