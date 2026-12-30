package app

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/egoist/mygo"
)

const (
	userDataDirEnv, corruptBackupMarker, corruptBackupTimeLayout = "NICOLE_USER_DATA_DIR", ".corrupt-", "20060102T150405.000000000Z"
	maxCorruptBackups                                            = 20
)

func generatingClient() bool { return os.Getenv("MYGO_GENERATE") != "" }
func userDataOverrideDir() (string, error) {
	dir := strings.TrimSpace(os.Getenv(userDataDirEnv))
	if dir == "" {
		return "", nil
	}
	if !filepath.IsAbs(dir) {
		return "", fmt.Errorf("%s must be an absolute path: %q", userDataDirEnv, dir)
	}
	dir = filepath.Clean(dir)
	return dir, os.MkdirAll(dir, 0o755)
}
func configureUserDataPath() error {
	dir, err := userDataOverrideDir()
	if err == nil && dir != "" {
		mygo.App.SetPath(mygo.PathUserData, dir)
		mygo.App.SetPath(mygo.PathLogs, filepath.Join(dir, "logs"))
		mygo.App.SetPath(mygo.PathCache, filepath.Join(dir, "cache"))
	}
	return err
}
func userDataDir() (string, error) {
	if dir, err := userDataOverrideDir(); err != nil || dir != "" {
		return dir, err
	}
	return mygo.App.Path(mygo.PathUserData)
}
func startupUserDataPath(name string) (string, error) {
	if generatingClient() {
		return filepath.Join(os.TempDir(), "nicole-generate", name), nil
	}
	dir, err := userDataDir()
	return filepath.Join(dir, name), err
}
func pruneCorruptBackups(dir, prefix string) {
	entries, _ := os.ReadDir(dir)
	type backup struct {
		name string
		at   time.Time
	}
	var backups []backup
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || (prefix != "" && !strings.HasPrefix(name, prefix)) || (prefix == "" && !strings.Contains(name, corruptBackupMarker)) {
			continue
		}
		var at time.Time
		if idx := strings.LastIndex(name, corruptBackupMarker); idx >= 0 {
			at, _ = time.Parse(corruptBackupTimeLayout, name[idx+len(corruptBackupMarker):])
		}
		if at.IsZero() {
			if info, err := entry.Info(); err == nil {
				at = info.ModTime()
			}
		}
		backups = append(backups, backup{name: name, at: at})
	}
	slices.SortFunc(backups, func(a, b backup) int { return cmp.Or(a.at.Compare(b.at), cmp.Compare(a.name, b.name)) })
	for i := 0; i < len(backups)-maxCorruptBackups; i++ {
		_ = os.Remove(filepath.Join(dir, backups[i].name))
	}
}
func backupAndPruneCorruptFile(filePath, prunePrefix string) error {
	backup := filePath + corruptBackupMarker + time.Now().UTC().Format(corruptBackupTimeLayout)
	if err := os.Rename(filePath, backup); err != nil {
		return fmt.Errorf("rename to %s: %w", backup, err)
	}
	pruneCorruptBackups(filepath.Dir(filePath), prunePrefix)
	return nil
}
func readJSONFileWithBackup[T any](scope, filePath string) (zero T, _ bool, _ error) {
	data, err := os.ReadFile(filePath)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			err = nil
		}
		return zero, false, err
	}
	var parsed T
	if err := json.Unmarshal(data, &parsed); err != nil {
		if bErr := backupAndPruneCorruptFile(filePath, filepath.Base(filePath)+corruptBackupMarker); bErr != nil {
			return zero, false, fmt.Errorf("%s: cannot read %s: %w (backup failed: %v)", scope, filePath, err, bErr)
		}
		return zero, false, nil
	}
	return parsed, true, nil
}
func writeJSONFileAtomic(filePath string, value any) error {
	data, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return err
	}
	return cmpError(os.MkdirAll(filepath.Dir(filePath), 0o755), writeFileAtomicAbs(filePath, append(data, '\n')))
}
