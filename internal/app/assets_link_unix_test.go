//go:build unix

package app

import (
	"errors"
	"os"
	"path/filepath"
	"syscall"
	"testing"
)

func TestPasteImageFallsBackWhenHardLinksAreUnsupported(t *testing.T) {
	ws, root, gen := newTestWorkspace(t, map[string]string{
		"chapter.md":                       "# Chapter",
		"assets/image-20261101-120000.png": "existing image",
	})
	assets := testAssets(ws, fakeClipboard{image: testPNG()})
	assets.write = func(r *os.Root, target string, data []byte) error {
		hooks := defaultNewFileHooks()
		hooks.link = func(*os.Root, string, string) error { return syscall.ENOTSUP }
		return writeNewWorkspaceFileWithHooks(r, target, data, hooks)
	}

	imgs := must2(assets.PasteImage("chapter.md", gen))(t)
	requireTrue(t, len(imgs) == 1 && imgs[0].Path == "assets/image-20261101-120000-2.png", "imgs = %+v", imgs)
	requireFileText(t, filepath.Join(root, "assets", "image-20261101-120000.png"), "existing image")
	requireFileBytes(t, filepath.Join(root, "assets", "image-20261101-120000-2.png"), testPNG())
	requireNoTempFiles(t, filepath.Join(root, "assets"))

	for _, tc := range []struct {
		err  error
		want bool
	}{
		{syscall.ENOTSUP, true},
		{syscall.EOPNOTSUPP, true},
		{syscall.EXDEV, true},
		{syscall.EPERM, true},
		{errors.New("not a link error"), false},
	} {
		requireEqual(t, hardLinkUnsupported(tc.err), tc.want)
	}
}
