//go:build unix

package app

import (
	"path/filepath"
	"syscall"
	"testing"
)

func TestWriteFileNewFileHonorsUmask(t *testing.T) {
	ws, root, gen := newTestWorkspace(t, nil)
	previous := syscall.Umask(0o077)
	defer syscall.Umask(previous)

	requireNoErr(t, ws.WriteFile("new.md", "new", gen))
	requireUnixPerms(t, filepath.Join(root, "new.md"), 0o600)
}
