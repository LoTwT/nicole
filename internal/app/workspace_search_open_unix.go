//go:build unix

package app

import "syscall"

const searchOpenNonblock = syscall.O_NONBLOCK
