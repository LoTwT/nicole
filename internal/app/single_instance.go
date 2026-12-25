package app

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"

	"github.com/egoist/mygo"
)

var (
	appName               = mygo.App.Name
	setAppName            = mygo.App.SetName
	requestSingleInstance = func() bool { return mygo.App.RequestSingleInstanceLock() }
)

func acquireSingleInstanceLock() bool {
	base := appName()
	if dir := instanceDataDir(); dir != "" && !generatingClient() {
		setAppName(instanceNameForDataDir(base, dir))
		defer setAppName(base)
	}
	return requestSingleInstance()
}

func instanceDataDir() string {
	dir := strings.TrimSpace(os.Getenv(userDataDirEnv))
	if dir == "" {
		return ""
	}
	absolute, err := filepath.Abs(dir)
	if err != nil {
		return filepath.Clean(dir)
	}
	if resolved, err := filepath.EvalSymlinks(absolute); err == nil {
		return resolved
	}
	return filepath.Clean(absolute)
}

func instanceNameForDataDir(base, dir string) string {
	sum := sha256.Sum256([]byte(filepath.Clean(dir)))
	return base + " [" + hex.EncodeToString(sum[:8]) + "]"
}

func installSecondInstanceFocus() {
	mygo.App.OnSecondInstance(func([]string, string) {
		focusMainWindow()
	})
}

func focusMainWindow() {
	focusMainWindowWith(mygo.Windows, func(win *mygo.Window) {
		win.Restore()
		win.Show()
		win.Focus()
	})
}

func focusMainWindowWith(list func() []*mygo.Window, focus func(*mygo.Window)) {
	windows := list()
	if len(windows) == 0 {
		return
	}
	focus(windows[0])
}
