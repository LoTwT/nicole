package app

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/egoist/mygo"
)

const (
	// userDataDirEnv overrides the directory where the app keeps its user data:
	// the settings file, the window state and, later, recovery copies. Tests and
	// development builds set it so they never read or write the installed app's
	// data. An override must be absolute, so a mistyped relative path cannot put
	// the data in a build directory that is later cleaned.
	userDataDirEnv = "NICOLE_USER_DATA_DIR"

	corruptBackupMarker     = ".corrupt-"
	corruptBackupTimeLayout = "20060102T150405.000000000Z"
)

// generatingClient reports MyGo's client-generation run. `mygo generate`,
// `mygo dev` and `mygo build` compile a temporary binary named
// "Nicole-<pid>" and run it with MYGO_GENERATE set; MyGo's Path(PathUserData)
// would name a real directory after that temporary binary. Startup must not
// touch user data in that mode.
func generatingClient() bool {
	return os.Getenv("MYGO_GENERATE") != ""
}

func userDataOverrideDir() (string, error) {
	dir := strings.TrimSpace(os.Getenv(userDataDirEnv))
	if dir == "" {
		return "", nil
	}
	if !filepath.IsAbs(dir) {
		return "", fmt.Errorf("%s must be an absolute path: %q", userDataDirEnv, dir)
	}
	dir = filepath.Clean(dir)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	return dir, nil
}

// configureUserDataPath points MyGo's PathUserData, PathLogs and PathCache at
// the override too, so plugin state such as updater.json, crash.log written by
// App.Run() and any cache files stay inside the isolated directory instead of
// touching the installed app's default directories.
func configureUserDataPath() error {
	dir, err := userDataOverrideDir()
	if err != nil || dir == "" {
		return err
	}
	mygo.App.SetPath(mygo.PathUserData, dir)
	mygo.App.SetPath(mygo.PathLogs, filepath.Join(dir, "logs"))
	mygo.App.SetPath(mygo.PathCache, filepath.Join(dir, "cache"))
	return nil
}

// userDataDir returns the directory for the app's user data. MyGo's
// Path(PathUserData) creates <user config dir>/<app name> on first use; with
// an override, the directory is the override itself and its ancestors are not
// touched.
func userDataDir() (string, error) {
	dir, err := userDataOverrideDir()
	if err != nil || dir != "" {
		return dir, err
	}
	return mygo.App.Path(mygo.PathUserData)
}

// startupUserDataPath returns the path for a user-data file or directory at
// startup. In MyGo's client-generation run it returns a path under
// os.TempDir() that is never read or created, so client generation does not
// touch the real user data directory.
func startupUserDataPath(name string) (string, error) {
	if generatingClient() {
		return filepath.Join(os.TempDir(), "nicole-generate", name), nil
	}
	dir, err := userDataDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, name), nil
}

// backupCorruptFile moves a damaged user-data file aside so the next write
// can start from defaults without destroying the evidence. A failed backup is
// returned instead of overwriting the file.
func backupCorruptFile(filePath string) error {
	backup := filePath + corruptBackupMarker + time.Now().UTC().Format(corruptBackupTimeLayout)
	if err := os.Rename(filePath, backup); err != nil {
		return fmt.Errorf("rename to %s: %w", backup, err)
	}
	return nil
}

// writeJSONFileAtomic encodes value as indented JSON with a trailing newline,
// ensures the parent directory exists, and replaces filePath atomically.
func writeJSONFileAtomic(filePath string, value any) error {
	data, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(filePath), 0o755); err != nil {
		return err
	}
	return writeFileAtomicAbs(filePath, append(data, '\n'))
}
