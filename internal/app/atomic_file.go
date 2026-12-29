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

func writeChmodAndSyncFile(f *os.File, data []byte, mode fs.FileMode, preserveMode bool) error {
	if _, err := f.Write(data); err != nil {
		_ = f.Close()
		return err
	}
	if preserveMode {
		if err := f.Chmod(mode); err != nil {
			_ = f.Close()
			return err
		}
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		return err
	}
	return f.Close()
}

func writeAndSyncFile(f *os.File, data []byte) error {
	return writeChmodAndSyncFile(f, data, 0, false)
}

func createRootTempFile(root *os.Root, dir string, data []byte, remove func(*os.Root, string) error) (string, error) {
	return createRootTempFileWithMode(root, dir, data, 0, remove)
}

func createRootTempFileWithMode(root *os.Root, dir string, data []byte, mode fs.FileMode, remove func(*os.Root, string) error) (string, error) {
	tempName, err := newTempFileName()
	if err != nil {
		return "", err
	}
	tempPath := filepath.FromSlash(path.Join(dir, tempName))
	tmp, err := root.OpenFile(tempPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o666)
	if err != nil {
		return "", err
	}
	if err := writeChmodAndSyncFile(tmp, data, mode.Perm(), mode != 0); err != nil {
		if remove != nil {
			_ = remove(root, tempPath)
		} else {
			_ = root.Remove(tempPath)
		}
		return "", err
	}
	return tempPath, nil
}

func writeWorkspaceFile(root *os.Root, target string, data []byte, mode fs.FileMode) error {
	return writeWorkspaceFileWith(root, target, data, mode, func(root *os.Root, oldName, newName string) error {
		return retryRename(func() error { return root.Rename(oldName, newName) })
	})
}

func writeWorkspaceFileWith(root *os.Root, target string, data []byte, mode fs.FileMode, rename func(*os.Root, string, string) error) (err error) {
	dir := path.Dir(target)
	targetPath := filepath.FromSlash(target)
	tempPath, err := createRootTempFileWithMode(root, dir, data, mode, nil)
	if err != nil {
		return err
	}
	defer func() {
		if err != nil {
			_ = root.Remove(tempPath)
		}
	}()
	if err = rename(root, tempPath, targetPath); err != nil {
		return err
	}
	return syncRootDirectory(root, dir)
}

func writeFileAtomicAbs(target string, data []byte) (err error) {
	mode := fs.FileMode(0o644)
	preserveMode := false
	if info, statErr := os.Lstat(target); statErr == nil {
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
	if err = writeChmodAndSyncFile(tmp, data, mode, preserveMode); err != nil {
		return err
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

func syncDirectoryPath(dir string) error {
	return syncOpenedDirectory(func() (*os.File, error) {
		return os.Open(dir)
	})
}

func syncRootDirectory(root *os.Root, dir string) error {
	return syncOpenedDirectory(func() (*os.File, error) {
		return root.Open(filepath.FromSlash(dir))
	})
}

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
