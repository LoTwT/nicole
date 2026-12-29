package app

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/egoist/mygo"
)

const (
	userDataDirEnv = "NICOLE_USER_DATA_DIR"

	corruptBackupMarker     = ".corrupt-"
	corruptBackupTimeLayout = "20060102T150405.000000000Z"
	maxCorruptBackups       = 20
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

type corruptBackup struct {
	name string
	at   time.Time
}

func corruptBackupTime(entry fs.DirEntry) time.Time {
	name := entry.Name()
	if index := strings.LastIndex(name, corruptBackupMarker); index >= 0 {
		stamp := name[index+len(corruptBackupMarker):]
		if at, err := time.Parse(corruptBackupTimeLayout, stamp); err == nil {
			return at
		}
	}
	info, err := entry.Info()
	if err != nil {
		return time.Time{}
	}
	return info.ModTime()
}

func pruneCorruptBackups(dir, prefix string) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	backups := make([]corruptBackup, 0)
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		name := entry.Name()
		matched := strings.Contains(name, corruptBackupMarker)
		if prefix != "" {
			matched = strings.HasPrefix(name, prefix)
		}
		if matched {
			backups = append(backups, corruptBackup{
				name: name,
				at:   corruptBackupTime(entry),
			})
		}
	}
	if len(backups) <= maxCorruptBackups {
		return
	}
	sort.Slice(backups, func(i, j int) bool {
		if backups[i].at.Equal(backups[j].at) {
			return backups[i].name < backups[j].name
		}
		return backups[i].at.Before(backups[j].at)
	})
	for _, backup := range backups[:len(backups)-maxCorruptBackups] {
		_ = os.Remove(filepath.Join(dir, backup.name))
	}
}

func backupCorruptFile(filePath string) error {
	backup := filePath + corruptBackupMarker + time.Now().UTC().Format(corruptBackupTimeLayout)
	if err := os.Rename(filePath, backup); err != nil {
		return fmt.Errorf("rename to %s: %w", backup, err)
	}
	return nil
}

func backupAndPruneCorruptFile(filePath, prunePrefix string) error {
	if err := backupCorruptFile(filePath); err != nil {
		return err
	}
	pruneCorruptBackups(filepath.Dir(filePath), prunePrefix)
	return nil
}

func readJSONFileWithBackup[T any](scope, filePath string) (T, bool, error) {
	var zero T
	data, err := os.ReadFile(filePath)
	if errors.Is(err, fs.ErrNotExist) {
		return zero, false, nil
	}
	if err != nil {
		return zero, false, err
	}
	var parsed T
	if err := json.Unmarshal(data, &parsed); err != nil {
		prefix := filepath.Base(filePath) + corruptBackupMarker
		if backupErr := backupAndPruneCorruptFile(filePath, prefix); backupErr != nil {
			return zero, false, fmt.Errorf("%s: cannot read %s: %w (backup failed: %v)", scope, filePath, err, backupErr)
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
	if err := os.MkdirAll(filepath.Dir(filePath), 0o755); err != nil {
		return err
	}
	return writeFileAtomicAbs(filePath, append(data, '\n'))
}
