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
	userDataDirEnv = "NICOLE_USER_DATA_DIR"

	corruptBackupMarker     = ".corrupt-"
	corruptBackupTimeLayout = "20060102T150405.000000000Z"
)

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

func userDataDir() (string, error) {
	dir, err := userDataOverrideDir()
	if err != nil || dir != "" {
		return dir, err
	}
	return mygo.App.Path(mygo.PathUserData)
}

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

func backupCorruptFile(filePath string) error {
	backup := filePath + corruptBackupMarker + time.Now().UTC().Format(corruptBackupTimeLayout)
	if err := os.Rename(filePath, backup); err != nil {
		return fmt.Errorf("rename to %s: %w", backup, err)
	}
	return nil
}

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
