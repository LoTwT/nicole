package app

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"syscall"
	"time"
)

const (
	tempFilePrefix = ".nicole-"
	tempFileSuffix = ".tmp"
)

// writeAndSyncFile writes data to f, flushes it to storage, and closes f.
func writeAndSyncFile(f *os.File, data []byte) error {
	if _, err := f.Write(data); err != nil {
		_ = f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		return err
	}
	return f.Close()
}

// createRootTempFile creates an exclusive temporary file in dir inside root,
// writes and syncs data, and closes it. On error, any created file is removed
// with remove (defaulting to (*os.Root).Remove when nil).
func createRootTempFile(root *os.Root, dir string, data []byte, remove func(*os.Root, string) error) (string, error) {
	tempName, err := newTempFileName()
	if err != nil {
		return "", err
	}
	tempPath := filepath.FromSlash(path.Join(dir, tempName))
	tmp, err := root.OpenFile(tempPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o666)
	if err != nil {
		return "", err
	}
	if err := writeAndSyncFile(tmp, data); err != nil {
		if remove != nil {
			_ = remove(root, tempPath)
		} else {
			_ = root.Remove(tempPath)
		}
		return "", err
	}
	return tempPath, nil
}

// writeWorkspaceFile replaces target inside root with data in one rename.
// Until the rename succeeds, target is untouched, and a failure removes the
// temporary file. A new file gets the process umask; an existing file keeps
// its permission bits.
func writeWorkspaceFile(root *os.Root, target string, data []byte, mode fs.FileMode) error {
	return writeWorkspaceFileWith(root, target, data, mode, func(root *os.Root, oldName, newName string) error {
		return retryRename(func() error { return root.Rename(oldName, newName) })
	})
}

// writeWorkspaceFileWith is writeWorkspaceFile with the rename step passed
// in, so a test can observe a failure after the new content was written.
func writeWorkspaceFileWith(root *os.Root, target string, data []byte, mode fs.FileMode, rename func(*os.Root, string, string) error) (err error) {
	dir := path.Dir(target)
	targetPath := filepath.FromSlash(target)
	tempPath, err := createRootTempFile(root, dir, data, nil)
	if err != nil {
		return err
	}
	defer func() {
		if err != nil {
			_ = root.Remove(tempPath)
		}
	}()
	if mode != 0 {
		if err = root.Chmod(tempPath, mode.Perm()); err != nil {
			return err
		}
	}
	if err = rename(root, tempPath, targetPath); err != nil {
		return err
	}
	return syncRootDirectory(root, dir)
}

// writeFileAtomicAbs replaces an absolute regular file path in one rename,
// preserving existing permission bits and retrying on Windows sharing errors.
func writeFileAtomicAbs(target string, data []byte) (err error) {
	mode := fs.FileMode(0o644)
	preserveMode := false
	if info, statErr := os.Stat(target); statErr == nil {
		if !info.Mode().IsRegular() {
			return fmt.Errorf("not a file: %q", target)
		}
		mode = info.Mode().Perm()
		preserveMode = true
	} else if !errors.Is(statErr, fs.ErrNotExist) {
		return statErr
	}

	tempName, err := newTempFileName()
	if err != nil {
		return err
	}
	dir := filepath.Dir(target)
	tempPath := filepath.Join(dir, tempName)
	tmp, err := os.OpenFile(tempPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o666)
	if err != nil {
		return err
	}
	defer func() {
		if err != nil {
			_ = os.Remove(tempPath)
		}
	}()
	if err = writeAndSyncFile(tmp, data); err != nil {
		return err
	}
	if preserveMode {
		if err = os.Chmod(tempPath, mode); err != nil {
			return err
		}
	}
	if err = retryRename(func() error { return os.Rename(tempPath, target) }); err != nil {
		return err
	}
	return syncDirectoryPath(dir)
}

func newTempFileName() (string, error) {
	var random [8]byte
	if _, err := rand.Read(random[:]); err != nil {
		return "", err
	}
	return tempFilePrefix + hex.EncodeToString(random[:]) + tempFileSuffix, nil
}

// syncOpenedDirectory flushes a directory handle to make renames durable.
// Windows has no directory fsync; opening a directory for this purpose is not
// supported there.
func syncOpenedDirectory(open func() (*os.File, error)) error {
	if runtime.GOOS == "windows" {
		return nil
	}
	f, err := open()
	if err != nil {
		return err
	}
	defer f.Close()
	return f.Sync()
}

// syncDirectoryPath makes a rename durable. Windows has no directory fsync.
func syncDirectoryPath(dir string) error {
	return syncOpenedDirectory(func() (*os.File, error) {
		return os.Open(dir)
	})
}

// syncRootDirectory makes the rename durable. Windows has no directory fsync;
// opening a directory for this purpose is not supported there.
func syncRootDirectory(root *os.Root, dir string) error {
	return syncOpenedDirectory(func() (*os.File, error) {
		return root.Open(filepath.FromSlash(dir))
	})
}

// retryRename retries a rename while Windows reports the file in use, as
// MyGo's own file replacement does.
func retryRename(fn func() error) error {
	for i := 1; ; i++ {
		err := fn()
		if err == nil || i == 10 || runtime.GOOS != "windows" ||
			!errors.Is(err, syscall.Errno(32)) && !errors.Is(err, syscall.Errno(5)) {
			return err
		}
		time.Sleep(time.Duration(i) * time.Millisecond * 100)
	}
}
