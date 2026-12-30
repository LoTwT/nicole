package app

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"unicode/utf8"
)

const maxReferenceFiles, maxReferenceFileBytes, referenceBackupPrefix = 2000, 2 << 20, ".nicole-reference-backup-"

type WorkspaceReferenceDocument struct {
	Path    string `json:"path"`
	Content string `json:"content"`
}
type WorkspaceReferenceSnapshot struct {
	Files []WorkspaceReferenceDocument `json:"files"`
}
type WorkspaceReferenceRenameRequest struct {
	Source     string                       `json:"source"`
	Name       string                       `json:"name"`
	Generation int                          `json:"generation"`
	Documents  []WorkspaceReferenceDocument `json:"documents"`
	Updates    []WorkspaceReferenceDocument `json:"updates"`
}
type WorkspaceReferenceRenameResult struct {
	Path         string   `json:"path"`
	UpdatedFiles []string `json:"updatedFiles"`
}
type referenceBackupEntry struct {
	Path    string `json:"path"`
	NewPath string `json:"newPath"`
	Before  string `json:"before"`
	After   string `json:"after"`
	mode    fs.FileMode
	temp    string
}

func (w *Workspace) withReadLockedRoot(generation int, fn func(string, *os.Root) error) error {
	w.state.mu.RLock()
	defer w.state.mu.RUnlock()
	if w.state.root == "" {
		return errNoWorkspace
	}
	if generation != w.state.generation {
		return errWorkspaceChange
	}
	_, err := withOpenRoot(w.state.root, func(r string, rootFS *os.Root) (int, error) { return 0, fn(r, rootFS) })
	return err
}
func (w *Workspace) ReadReferenceSnapshot(gen int) (s WorkspaceReferenceSnapshot, err error) {
	return s, w.withReadLockedRoot(gen, func(_ string, r *os.Root) (e error) { s.Files, e = scanReferenceSnapshot(r, nil); return e })
}
func (w *Workspace) RenameEntryWithReferences(req WorkspaceReferenceRenameRequest) (WorkspaceReferenceRenameResult, error) {
	return w.renameEntryWithReferences(req, nil)
}
func validateReferenceDocuments(documents []WorkspaceReferenceDocument) (map[string]string, error) {
	if len(documents) > maxReferenceFiles {
		return nil, fmt.Errorf("引用快照文件数超限")
	}
	result, total := make(map[string]string, len(documents)), 0
	for _, doc := range documents {
		if err := validateWorkspaceFile(doc.Path); err != nil {
			return nil, err
		}
		if _, exists := result[doc.Path]; exists {
			return nil, fmt.Errorf("引用快照有重复路径：%s", doc.Path)
		}
		if len(doc.Content) > maxReferenceFileBytes || !utf8.ValidString(doc.Content) {
			return nil, fmt.Errorf("引用文件过大或编码无效：%s", doc.Path)
		}
		if total += len(doc.Content); total > 20<<20 {
			return nil, fmt.Errorf("引用快照内容超限")
		}
		result[doc.Path] = doc.Content
	}
	return result, nil
}
func scanReferenceSnapshot(root *os.Root, expected map[string]string) ([]WorkspaceReferenceDocument, error) {
	files, err := listMarkdownFiles(root)
	if err != nil || len(files) > maxReferenceFiles {
		return nil, cmpError(err, fmt.Errorf("工作区超过 %d 个 Markdown 文件，无法安全更新引用", maxReferenceFiles))
	}
	if expected != nil && len(files) != len(expected) {
		return nil, fmt.Errorf("工作区文件清单已变化，请重新重命名")
	}
	dirCache := newVerifiedDirCache(root)
	defer dirCache.close()
	docs, totalBytes := make([]WorkspaceReferenceDocument, 0, len(files)), 0
	for _, file := range files {
		if _, exists := expected[file]; expected != nil && !exists {
			return nil, fmt.Errorf("文件 %s 已被外部修改，重命名已取消", file)
		}
		data, err := readRegularFileCached(dirCache, file, maxReferenceFileBytes, nil)
		if err != nil {
			return nil, fmt.Errorf("无法检查引用文件 %s：%w", file, err)
		}
		if !utf8.Valid(data) {
			return nil, fmt.Errorf("文件 %s 不是 UTF-8，重命名前请先处理编码", file)
		}
		if totalBytes += len(data); totalBytes > 20<<20 {
			return nil, fmt.Errorf("Markdown 内容合计超过 20 MiB，无法安全更新引用")
		}
		if expected == nil {
			docs = append(docs, WorkspaceReferenceDocument{Path: file, Content: string(data)})
		} else if string(data) != expected[file] {
			return nil, fmt.Errorf("文件 %s 已被外部修改，重命名已取消", file)
		}
	}
	return docs, nil
}
func referenceTargetAbsent(root *os.Root, source string, sourceInfo fs.FileInfo, target string) error {
	targetInfo, err := root.Lstat(filepath.FromSlash(target))
	if errors.Is(err, fs.ErrNotExist) || (err == nil && sourceInfo != nil && strings.EqualFold(source, target) && os.SameFile(sourceInfo, targetInfo)) {
		return nil
	}
	return cmpError(err, fmt.Errorf("%w: %s", errTargetExists, target))
}
func (w *Workspace) renameEntryWithReferences(request WorkspaceReferenceRenameRequest, beforeReplace func(int, string) error) (res WorkspaceReferenceRenameResult, err error) {
	if beforeReplace == nil {
		beforeReplace = func(int, string) error { return nil }
	}
	w.referenceMu.Lock()
	defer w.referenceMu.Unlock()
	err = w.withReadLockedRoot(request.Generation, func(rootPath string, root *os.Root) error {
		readRef := func(rel string) ([]byte, fs.FileInfo, error) {
			if e := validateTreePath(rel); e != nil {
				return nil, nil, e
			}
			return readVerifiedRegularFile(root, rel, maxReferenceFileBytes, nil)
		}
		source, sourceInfo, err := resolveTreeEntryIn(rootPath, root, request.Source)
		if err != nil || source != request.Source {
			return cmpError(err, fmt.Errorf("重命名来源路径已变化，请刷新文件树"))
		}
		target := path.Join(path.Dir(source), request.Name)
		if err := cmpError(validateTreeName(request.Name), validateTreePath(target)); err != nil {
			return err
		}
		if source == target {
			res = WorkspaceReferenceRenameResult{Path: target, UpdatedFiles: []string{}}
			return nil
		}
		expected, err1 := validateReferenceDocuments(request.Documents)
		updates, err2 := validateReferenceDocuments(request.Updates)
		if err := cmpError(err1, err2, referenceTargetAbsent(root, source, sourceInfo, target)); err != nil {
			return err
		}
		for file := range updates {
			if _, exists := expected[file]; !exists {
				return fmt.Errorf("更新路径不在引用快照内：%s", file)
			}
		}
		if _, err := scanReferenceSnapshot(root, expected); err != nil {
			return err
		}
		var files []string
		for file, content := range updates {
			if expected[file] != content {
				if info, err := root.Lstat(filepath.FromSlash(file)); err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0o222 == 0 {
					return cmpError(err, fmt.Errorf("无法更新只读或非常规文件：%s", file))
				}
				files = append(files, file)
			}
		}
		renamed := func(file string) string {
			if file == source || (sourceInfo.IsDir() && strings.HasPrefix(file, source+"/")) {
				return target + strings.TrimPrefix(file, source)
			}
			return file
		}
		forgetHash := func(rel string) { w.hashes.forget(filepath.Join(rootPath, filepath.FromSlash(rel))) }
		writeAt := func(dst, tempPath string, data []byte, perm fs.FileMode) (e error) {
			if tempPath == "" {
				if tempPath, e = createRootTempFileWithMode(root, path.Dir(dst), data, perm, nil); e != nil {
					return e
				}
			}
			digest := sha256.Sum256(data)
			w.writes.recordDigest(dst, digest, int64(len(data)))
			if e = retryRename(func() error { return root.Rename(tempPath, filepath.FromSlash(dst)) }); e != nil {
				w.writes.forget(dst)
				_ = root.Remove(tempPath)
				return e
			}
			if validateWorkspaceFile(dst) == nil {
				w.recordDiskHash(rootPath, 0, dst, dst, digestHex(digest))
			}
			return nil
		}
		renameSource := func() error {
			cur, err := root.Lstat(filepath.FromSlash(source))
			if err != nil || !os.SameFile(sourceInfo, cur) {
				return fmt.Errorf("重命名来源已变化，操作已取消")
			}
			if err := referenceTargetAbsent(root, source, cur, target); err != nil {
				return err
			}
			return retryRename(func() error { return root.Rename(filepath.FromSlash(source), filepath.FromSlash(target)) })
		}
		recordMovedHashes := func() {
			for file, content := range expected {
				if updated, exists := updates[file]; exists {
					content = updated
				}
				if moved := renamed(file); moved != file {
					forgetHash(file)
					if validateWorkspaceFile(moved) == nil {
						w.recordDiskHash(rootPath, 0, moved, moved, hashBytesHex([]byte(content)))
					}
				}
			}
		}
		if len(files) == 0 {
			if err := renameSource(); err != nil {
				return err
			}
			_ = syncRootDirectory(root, path.Dir(target))
			recordMovedHashes()
			res = WorkspaceReferenceRenameResult{Path: target, UpdatedFiles: []string{}}
			return nil
		}
		slices.Sort(files)
		token, err := randomHex(8)
		if err != nil {
			return err
		}
		backup := referenceBackupPrefix + token
		if err := root.Mkdir(backup, 0o700); err != nil {
			return err
		}
		entries := make([]referenceBackupEntry, 0, len(files))
		cleanTemps := func() {
			for i := range entries {
				if entries[i].temp != "" {
					_ = root.Remove(entries[i].temp)
					entries[i].temp = ""
				}
			}
		}
		defer cleanTemps()
		failStage := func(e error) error { _ = root.RemoveAll(backup); return e }
		stageFile := func(name string, data []byte, mode fs.FileMode) error {
			f, err := root.OpenFile(filepath.FromSlash(path.Join(backup, name)), os.O_CREATE|os.O_EXCL|os.O_WRONLY, mode)
			if err != nil {
				return err
			}
			return writeChmodAndSyncFile(f, data, mode.Perm(), true)
		}
		for i, file := range files {
			info, err := root.Lstat(filepath.FromSlash(file))
			if err != nil {
				return failStage(err)
			}
			bName, aName, perm := fmt.Sprintf("%d.before", i), fmt.Sprintf("%d.after", i), info.Mode().Perm()
			if err := cmpError(stageFile(bName, []byte(expected[file]), 0o600), stageFile(aName, []byte(updates[file]), perm)); err != nil {
				return failStage(err)
			}
			entries = append(entries, referenceBackupEntry{Path: file, NewPath: renamed(file), Before: bName, After: aName, mode: perm})
		}
		manifestJSON, mErr := json.MarshalIndent(map[string]any{"version": 1, "source": source, "target": target, "isDir": sourceInfo.IsDir(), "files": entries}, "", "  ")
		const readme = "这是 Nicole 重命名/引用更新的恢复副本。\nmanifest.json 记录原路径、重命名目标和各文件的修改前副本（*.before）。\n若操作失败或应用中断，请先关闭 Nicole，再核对现有文件与副本；不要直接覆盖包含外部更新的文件。\n确认后可按 manifest 手动恢复原文件内容及名称。此目录不会被临时文件清理自动删除。\n"
		if cmpError(mErr, stageFile("manifest.json", manifestJSON, 0o600), stageFile("README.txt", []byte(readme), 0o600), syncRootDirectory(root, backup)) != nil {
			return failStage(cmpError(mErr, errors.New("无法写入引用恢复副本")))
		}
		stageTemp := func(i int) error {
			entries[i].temp, err = createRootTempFileWithMode(root, path.Dir(entries[i].NewPath), []byte(updates[entries[i].Path]), entries[i].mode, nil)
			return err
		}
		for i, e := range entries {
			if !(sourceInfo.IsDir() && (e.NewPath == target || strings.HasPrefix(e.NewPath, target+"/"))) && stageTemp(i) != nil {
				return failStage(err)
			}
		}
		_, snapErr := scanReferenceSnapshot(root, expected)
		if err := cmpError(syncRootDirectory(root, "."), snapErr); err != nil {
			return failStage(err)
		}
		if err := renameSource(); err != nil {
			return failStage(err)
		}
		var completed []referenceBackupEntry
		fail := func(cause error) error {
			cleanTemps()
			var failures []error
			unrestored := map[string]bool{}
			for i := len(completed) - 1; i >= 0; i-- {
				e := completed[i]
				current, info, rErr := readRef(e.NewPath)
				if rErr != nil || !bytes.Equal(current, []byte(updates[e.Path])) {
					forgetHash(e.NewPath)
					unrestored[e.Path], failures = true, append(failures, fmt.Errorf("%s 有更新，未覆盖", e.NewPath))
				} else if tErr := writeAt(e.NewPath, "", []byte(expected[e.Path]), info.Mode().Perm()); tErr != nil {
					forgetHash(e.NewPath)
					unrestored[e.Path], failures = true, append(failures, tErr)
				} else {
					failures = append(failures, syncRootDirectory(root, path.Dir(e.NewPath)))
				}
			}
			reversed := false
			current, statErr := root.Lstat(filepath.FromSlash(target))
			safe := statErr == nil && os.SameFile(sourceInfo, current)
			if !safe && !sourceInfo.IsDir() {
				data, _, rErr := readRef(target)
				orig, tracked := expected[source]
				safe = tracked && rErr == nil && string(data) == orig
			}
			if tErr := referenceTargetAbsent(root, target, current, source); tErr != nil || !safe {
				failures = append(failures, cmpError(tErr, fmt.Errorf("%s 已变化，未反向改名", target)))
			} else if rErr := retryRename(func() error { return root.Rename(filepath.FromSlash(target), filepath.FromSlash(source)) }); rErr != nil {
				failures = append(failures, rErr)
			} else {
				reversed, failures = true, append(failures, syncRootDirectory(root, path.Dir(target)))
				if path.Dir(source) != path.Dir(target) {
					failures = append(failures, syncRootDirectory(root, path.Dir(source)))
				}
			}
			for file, content := range expected {
				moved := renamed(file)
				if moved != file {
					forgetHash(moved)
				}
				if (!reversed && moved != file) || unrestored[file] {
					forgetHash(file)
				} else if reversed && moved != file && validateWorkspaceFile(file) == nil {
					w.recordDiskHash(rootPath, 0, file, file, hashBytesHex([]byte(content)))
				}
			}
			msg := "已恢复原名称及已写文件，外部更新保留"
			if rbErr := errors.Join(failures...); rbErr != nil {
				msg = "部分内容未恢复：" + rbErr.Error()
			}
			return fmt.Errorf("重命名或引用更新失败：%v；恢复副本保留在 %s（manifest.json 记录原路径）。回滚结果：%s", cause, filepath.Join(rootPath, backup), msg)
		}
		for i := range entries {
			if entries[i].temp == "" && stageTemp(i) != nil {
				return fail(err)
			}
		}
		updatedFiles := make([]string, 0, len(entries))
		for i := range entries {
			e := &entries[i]
			if err := beforeReplace(i, e.NewPath); err != nil {
				return fail(err)
			}
			if current, _, err := readRef(e.NewPath); err != nil || string(current) != expected[e.Path] {
				return fail(fmt.Errorf("文件 %s 已变化，未覆盖该文件", e.NewPath))
			}
			if err := writeAt(e.NewPath, e.temp, []byte(updates[e.Path]), 0); err != nil {
				return fail(err)
			}
			e.temp, completed, updatedFiles = "", append(completed, *e), append(updatedFiles, e.NewPath)
			if err := syncRootDirectory(root, path.Dir(e.NewPath)); err != nil {
				return fail(err)
			}
		}
		if err := syncRootDirectory(root, path.Dir(target)); err != nil {
			return fail(err)
		}
		recordMovedHashes()
		_ = root.RemoveAll(backup)
		res = WorkspaceReferenceRenameResult{Path: target, UpdatedFiles: updatedFiles}
		return nil
	})
	return res, err
}
