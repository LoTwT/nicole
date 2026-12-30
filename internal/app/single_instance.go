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
	if dir, err := userDataDir(); err == nil && dir != "" {
		return evalClean(dir)
	}
	return ""
}

func instanceNameForDataDir(base, dir string) string {
	sum := sha256.Sum256([]byte(filepath.Clean(dir)))
	return base + " [" + hex.EncodeToString(sum[:8]) + "]"
}

func focusMainWindowWith(list func() []*mygo.Window, focus func(*mygo.Window)) {
	if wins := list(); len(wins) > 0 {
		focus(wins[0])
	}
}
