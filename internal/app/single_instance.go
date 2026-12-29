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
	if !generatingClient() {
		if dir := instanceDataDir(); dir != "" {
			setAppName(instanceNameForDataDir(base, dir))
			defer setAppName(base)
		}
	}
	return requestSingleInstance()
}

func instanceDataDir() string {
	if strings.TrimSpace(os.Getenv(userDataDirEnv)) == "" {
		return ""
	}
	dir, err := userDataDir()
	if err != nil || dir == "" {
		return ""
	}
	if resolved, err := filepath.EvalSymlinks(dir); err == nil {
		return resolved
	}
	return dir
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
