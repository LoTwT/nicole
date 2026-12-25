//go:build windows

package app

import (
	"errors"
	"io/fs"
	"syscall"
)

const (
	winErrInvalidFunction = syscall.Errno(1)
	winErrNotSameDevice   = syscall.Errno(17)
	winErrNotSupported    = syscall.Errno(50)
)

func hardLinkUnsupported(err error) bool {
	return errors.Is(err, fs.ErrPermission) ||
		errors.Is(err, winErrInvalidFunction) ||
		errors.Is(err, winErrNotSameDevice) ||
		errors.Is(err, winErrNotSupported)
}
