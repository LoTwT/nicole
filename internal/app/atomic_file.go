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

const tempFilePrefix, tempFileSuffix = ".nicole-", ".tmp"

func randomHex(numBytes int) (string, error) {
	buf := make([]byte, numBytes)
	_, err := rand.Read(buf)
	return hex.EncodeToString(buf), err
}
func writeChmodAndSyncFile(f *os.File, data []byte, mode fs.FileMode, preserveMode bool) error {
	_, err := f.Write(data)
	if err == nil && preserveMode {
		err = f.Chmod(mode)
	}
	if err == nil {
		err = f.Sync()
	}
	return cmpError(err, f.Close())
}
func writeTempFile(makePath func(string) string, open func(string) (*os.File, error), remove func(string), data []byte, mode fs.FileMode, preserve bool) (string, error) {
	token, err := randomHex(8)
	if err != nil {
		return "", err
	}
	tempPath := makePath(tempFilePrefix + token + tempFileSuffix)
	tmp, err := open(tempPath)
	if err != nil {
		return "", err
	}
	if err := writeChmodAndSyncFile(tmp, data, mode, preserve); err != nil {
		remove(tempPath)
		return "", err
	}
	return tempPath, nil
}
func createRootTempFileWithMode(root *os.Root, dir string, data []byte, mode fs.FileMode, remove func(*os.Root, string) error) (string, error) {
	rm := root.Remove
	if remove != nil {
		rm = func(p string) error { return remove(root, p) }
	}
	return writeTempFile(
		func(name string) string { return filepath.FromSlash(path.Join(dir, name)) },
		func(p string) (*os.File, error) { return root.OpenFile(p, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o666) },
		func(p string) { _ = rm(p) }, data, mode.Perm(), mode != 0,
	)
}
func writeWorkspaceFileWith(root *os.Root, target string, data []byte, mode fs.FileMode, rename func(*os.Root, string, string) error) error {
	dir := path.Dir(target)
	tempPath, err := createRootTempFileWithMode(root, dir, data, mode, nil)
	if err != nil {
		return err
	}
	if err := rename(root, tempPath, filepath.FromSlash(target)); err != nil {
		_ = root.Remove(tempPath)
		return err
	}
	return syncRootDirectory(root, dir)
}
func writeFileAtomicAbs(target string, data []byte) error {
	mode, preserve := fs.FileMode(0o644), false
	if info, err := os.Lstat(target); err == nil {
		if !info.Mode().IsRegular() {
			return fmt.Errorf("not a file: %q", target)
		}
		mode, preserve = info.Mode().Perm(), true
	} else if !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	dir := filepath.Dir(target)
	tempPath, err := writeTempFile(
		func(name string) string { return filepath.Join(dir, name) },
		func(p string) (*os.File, error) { return os.OpenFile(p, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o666) },
		func(p string) { _ = os.Remove(p) }, data, mode, preserve,
	)
	if err != nil {
		return err
	}
	if err := retryRename(func() error { return os.Rename(tempPath, target) }); err != nil {
		_ = os.Remove(tempPath)
		return err
	}
	return syncOpenedDirectory(func() (*os.File, error) { return os.Open(dir) })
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
func syncRootDirectory(root *os.Root, dir string) error {
	return syncOpenedDirectory(func() (*os.File, error) { return root.Open(filepath.FromSlash(dir)) })
}
func retryRename(fn func() error) error {
	for i := 1; ; i++ {
		err := fn()
		if err == nil || i == 10 || runtime.GOOS != "windows" || (!errors.Is(err, syscall.Errno(32)) && !errors.Is(err, syscall.Errno(5))) {
			return err
		}
		time.Sleep(time.Duration(i) * 100 * time.Millisecond)
	}
}
