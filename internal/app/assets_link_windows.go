//go:build windows

package app

import (
	"errors"
	"io/fs"
	"syscall"
)

func hardLinkUnsupported(err error) bool {
	return errors.Is(err, fs.ErrPermission) || errors.Is(err, syscall.Errno(1)) || errors.Is(err, syscall.Errno(17)) || errors.Is(err, syscall.Errno(50))
}
