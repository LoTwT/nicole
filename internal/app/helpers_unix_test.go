//go:build unix

package app

import (
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"time"
)

func makeFIFO(t testing.TB, p string) {
	t.Helper()
	mustMkdirAll(t, filepath.Dir(p))
	requireNoErr(t, syscall.Mkfifo(p, 0o600))
}

func runWithFIFOTimeout[T any](t testing.TB, fifoPath string, fn func() (T, error)) T {
	t.Helper()
	type outcome struct {
		val T
		err error
	}
	done := make(chan outcome, 1)
	go func() {
		v, err := fn()
		done <- outcome{val: v, err: err}
	}()
	select {
	case got := <-done:
		requireNoErr(t, got.err)
		return got.val
	case <-time.After(2 * time.Second):
		if writer, err := os.OpenFile(fifoPath, os.O_WRONLY|syscall.O_NONBLOCK, 0); err == nil {
			_ = writer.Close()
		}
		t.Fatal("operation blocked on FIFO")
		var zero T
		return zero
	}
}
