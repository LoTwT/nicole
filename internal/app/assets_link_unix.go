//go:build unix

package app

import (
	"errors"
	"io/fs"
	"syscall"
)

func hardLinkUnsupported(err error) bool {
	return errors.Is(err, fs.ErrPermission) ||
		errors.Is(err, syscall.ENOTSUP) ||
		errors.Is(err, syscall.EOPNOTSUPP) ||
		errors.Is(err, syscall.EXDEV)
}
