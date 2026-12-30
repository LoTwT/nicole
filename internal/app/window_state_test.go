package app

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/egoist/mygo"
)

func TestCenterWindow(t *testing.T) {
	fallback := mygo.Size{Width: 1100, Height: 780}
	workArea := mygo.Rectangle{X: 100, Y: 50, Width: 1440, Height: 900}
	for _, tc := range []struct {
		name        string
		saved, want mygo.WindowState
	}{
		{"defaultSize", mygo.WindowState{}, mygo.WindowState{X: 270, Y: 110, Width: 1100, Height: 780}},
		{"savedSizeCentered", mygo.WindowState{X: -900, Y: 700, Width: 800, Height: 600}, mygo.WindowState{X: 420, Y: 200, Width: 800, Height: 600}},
		{"clampedToDisplay", mygo.WindowState{Width: 3000, Height: 2000}, mygo.WindowState{X: 100, Y: 50, Width: 1440, Height: 900}},
		{"maximizedPreserved", mygo.WindowState{Width: 900, Height: 700, Maximized: true}, mygo.WindowState{X: 370, Y: 150, Width: 900, Height: 700, Maximized: true}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			requireEqual(t, centerWindow(tc.saved, workArea, fallback), tc.want)
		})
	}
}

func TestWindowStateStoreLoadSaveAndReload(t *testing.T) {
	workArea := mygo.Rectangle{X: 100, Y: 50, Width: 1440, Height: 900}
	store := &windowStateStore{
		filePath: filepath.Join(t.TempDir(), windowStateFile),
		workArea: func() mygo.Rectangle { return workArea },
	}
	defaultMain := mygo.WindowState{X: 270, Y: 110, Width: 1100, Height: 780}
	requireEqual(t, must2(store.LoadWindowStates())(t)[mainWindowStateKey], defaultMain)

	mustWriteFile(t, store.filePath, must2(json.Marshal(map[string]mygo.WindowState{
		mainWindowStateKey: {X: -1200, Y: 1400, Width: 900, Height: 700, Maximized: true},
		"other":            {X: 10, Y: 20, Width: 300, Height: 200},
	}))(t))
	states := must2(store.LoadWindowStates())(t)
	requireEqual(t, states[mainWindowStateKey], mygo.WindowState{X: 370, Y: 150, Width: 900, Height: 700, Maximized: true})
	requireEqual(t, states["other"], mygo.WindowState{X: 10, Y: 20, Width: 300, Height: 200})

	mustWriteText(t, store.filePath, "not json")
	requireEqual(t, must2(store.LoadWindowStates())(t)[mainWindowStateKey], defaultMain)

	store2 := &windowStateStore{
		filePath: filepath.Join(t.TempDir(), windowStateFile),
		workArea: func() mygo.Rectangle { return mygo.Rectangle{Width: 1600, Height: 1000} },
	}
	saved := map[string]mygo.WindowState{mainWindowStateKey: {X: 2000, Y: 2000, Width: 1200, Height: 800}}
	requireNoErr(t, store2.SaveWindowStates(saved))
	requireEqual(t, must2(store2.LoadWindowStates())(t)[mainWindowStateKey], mygo.WindowState{X: 200, Y: 100, Width: 1200, Height: 800})
	requireEqual(t, must2(readWindowStates(store2.filePath))(t)[mainWindowStateKey], saved[mainWindowStateKey])
}

func TestWriteFileAtomicAbsRejectsNonFileSymlinksAndPreservesMode(t *testing.T) {
	dir := t.TempDir()
	err := writeFileAtomicAbs(dir, []byte("data"))
	requireErrContains(t, err, "not a file")
	requireTrue(t, !strings.Contains(err.Error(), "window state"), "leaked prefix: %v", err)

	regular := filepath.Join(dir, "private.json")
	mustWriteText(t, regular, "old")
	mustChmod(t, regular, 0o600)
	requireNoErr(t, writeFileAtomicAbs(regular, []byte("new")))
	requireUnixPerms(t, regular, 0o600)

	if runtime.GOOS == "windows" {
		return
	}
	outside := filepath.Join(t.TempDir(), "outside.txt")
	mustWriteText(t, outside, "keep")
	liveLink := filepath.Join(dir, "live-link.json")
	mustSymlink(t, outside, liveLink)
	requireErrContains(t, writeFileAtomicAbs(liveLink, []byte("overwrite")), "not a file")
	requireFileText(t, outside, "keep")

	missingTarget := filepath.Join(t.TempDir(), "missing.txt")
	danglingLink := filepath.Join(dir, "dangling-link.json")
	mustSymlink(t, missingTarget, danglingLink)
	requireErrContains(t, writeFileAtomicAbs(danglingLink, []byte("overwrite")), "not a file")
	requireTrue(t, must2(os.Lstat(danglingLink))(t).Mode()&os.ModeSymlink != 0, "dangling symlink changed")
	requireNotExist(t, missingTarget)
}
