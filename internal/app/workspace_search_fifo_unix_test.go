//go:build unix

package app

import (
	"os"
	"path/filepath"
	"testing"
)

func TestOpenSearchFileDoesNotBlockOnFIFO(t *testing.T) {
	dir := t.TempDir()
	fifo := filepath.Join(dir, "pipe")
	makeFIFO(t, fifo)
	root := must2(os.OpenRoot(dir))(t)
	defer root.Close()

	regular := runWithFIFOTimeout(t, fifo, func() (bool, error) {
		file, err := openSearchFile(root, "pipe")
		if err != nil {
			return false, err
		}
		defer file.Close()
		info, err := file.Stat()
		if err != nil {
			return false, err
		}
		return info.Mode().IsRegular(), nil
	})
	requireTrue(t, !regular, "openSearchFile reported FIFO as regular file")
}
