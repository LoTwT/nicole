package app

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"sort"
	"strings"

	"github.com/egoist/mygo"
)

var (
	errTargetExists = errors.New("workspace: an item with that name already exists")
	errExcluded     = errors.New("workspace: hidden system item")
	errSymlinkEntry = errors.New("workspace: symbolic links are not listed or changed")
	errNotFolder    = errors.New("workspace: not a folder")
	errNotRegular   = errors.New("workspace: not a regular file")
	errInvalidName  = errors.New("workspace: invalid name")
	errLauncherType = errors.New("workspace: executable file types cannot be opened")
	errOpenChanged  = errors.New("workspace: file changed while confirming")
)

var directOpenExtensions = map[string]bool{
	".avif": true, ".bmp": true, ".gif": true, ".heic": true, ".heif": true,
	".ico": true, ".jpeg": true, ".jpg": true, ".png": true, ".tif": true,
	".tiff": true, ".webp": true,
	".pdf": true,
	".txt": true, ".md": true, ".markdown": true, ".csv": true, ".tsv": true,
	".log": true, ".json": true, ".xml": true, ".yaml": true, ".yml": true,
	".toml": true, ".ini": true, ".cfg": true, ".conf": true, ".tex": true,
	".doc": true, ".docx": true, ".xls": true, ".xlsx": true, ".ppt": true,
	".pptx": true, ".odt": true, ".ods": true, ".odp": true, ".rtf": true,
	".pages": true, ".numbers": true, ".key": true,
}

var launcherExtensions = map[string]bool{
	".com": true, ".exe": true, ".bat": true, ".cmd": true, ".vbs": true,
	".vbe": true, ".js": true, ".jse": true, ".wsf": true, ".wsh": true,
	".msc": true, ".cpl": true, ".scr": true, ".pif": true, ".msi": true,
	".ps1": true, ".lnk": true, ".url": true, ".hta": true, ".scf": true,
	".reg":         true,
	".application": true, ".appref-ms": true, ".settingcontent-ms": true,
	".msp": true, ".chm": true, ".jnlp": true, ".ws": true,
	".command": true, ".tool": true, ".terminal": true, ".fileloc": true,
	".inetloc": true, ".webloc": true, ".jar": true, ".pkg": true, ".scpt": true,
	".desktop": true,
}

type openAction int

const (
	openDirectly openAction = iota
	openAfterConfirmation
	openRejected
)

var confirmRiskyOpen = func(win *mygo.Window, name string, executable bool) (bool, error) {
	reason := fmt.Sprintf("%s 不是 Nicole 可直接打开的类型，打开后可能会运行程序。", name)
	if executable {
		reason = fmt.Sprintf("%s 带有执行权限，打开后可能会运行程序。", name)
	}
	result, err := mygo.Dialog.Message(mygo.MessageOptions{
		Parent:        win,
		Type:          mygo.MessageWarning,
		Title:         "打开文件",
		Message:       reason,
		Detail:        "只在你信任这个文件时继续。",
		Buttons:       []string{"打开", "取消"},
		DefaultButton: 1,
		CancelButton:  1,
	})
	if err != nil {
		return false, err
	}
	return result.Button == 0, nil
}

type FileEntry struct {
	Name        string `json:"name"`
	Path        string `json:"path"`
	IsDir       bool   `json:"isDir"`
	IsMarkdown  bool   `json:"isMarkdown"`
	Size        int64  `json:"size"`
	PreviewKind string `json:"previewKind,omitempty"`
	OpenPolicy  string `json:"openPolicy,omitempty"`
}

type DirectoryListing struct {
	Path    string      `json:"path"`
	Entries []FileEntry `json:"entries"`
}

var (
	trashWorkspaceItem  = func(absPath string) error { return mygo.Shell.TrashItem(absPath) }
	revealWorkspaceItem = func(absPath string) {
		mygo.Shell.ShowItemInFolder(absPath)
	}
	openWorkspaceItem = func(absPath string) error { return mygo.Shell.OpenPath(absPath) }

	evalTreeSymlinks = filepath.EvalSymlinks
)

func (w *Workspace) ListDirectory(rel string) (DirectoryListing, error) {
	root, _ := w.state.snapshot()
	if root == "" {
		return DirectoryListing{}, errNoWorkspace
	}
	dir := normalizeTreeDir(rel)
	if dir != "." {
		target, info, err := resolveTreeEntry(root, dir)
		if err != nil {
			return DirectoryListing{}, err
		}
		if !info.IsDir() {
			return DirectoryListing{}, fmt.Errorf("%w: %q", errNotFolder, dir)
		}
		dir = target
	}

	rootFS, err := os.OpenRoot(root)
	if err != nil {
		return DirectoryListing{}, err
	}
	defer rootFS.Close()

	dirRoot := rootFS
	if dir != "." {
		parent, name, cleanup, err := openVerifiedParentDir(rootFS, dir)
		if err != nil {
			return DirectoryListing{}, err
		}
		defer cleanup()
		openedDir, err := openVerifiedDir(parent, name)
		if err != nil {
			if errors.Is(err, errVerifiedNotDir) || errors.Is(err, errVerifiedDirChanged) {
				return DirectoryListing{}, fmt.Errorf("%w: %q", errSymlinkEntry, rel)
			}
			return DirectoryListing{}, err
		}
		defer openedDir.Close()
		dirRoot = openedDir
	}

	items, err := fs.ReadDir(dirRoot.FS(), ".")
	if err != nil {
		return DirectoryListing{}, err
	}
	entries := make([]FileEntry, 0, len(items))
	for _, item := range items {
		name := item.Name()
		if item.Type()&fs.ModeSymlink != 0 {
			continue
		}
		isDir := item.IsDir()
		if !isDir && !item.Type().IsRegular() {
			continue
		}
		if excludedTreeEntry(name) {
			continue
		}
		info, err := item.Info()
		if err != nil {
			return DirectoryListing{}, err
		}
		relative := name
		if dir != "." {
			relative = path.Join(dir, name)
		}
		isMarkdown := !isDir && isMarkdownName(name)
		entry := FileEntry{
			Name:       name,
			Path:       relative,
			IsDir:      isDir,
			IsMarkdown: isMarkdown,
			Size:       info.Size(),
		}
		if !isDir && !isMarkdown {
			entry.PreviewKind = classifyWorkspacePreviewKind(relative)
			entry.OpenPolicy = openPolicyFor(name, info)
		}
		entries = append(entries, entry)
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].Name < entries[j].Name })
	return DirectoryListing{Path: dir, Entries: entries}, nil
}

func (w *Workspace) withLockedRoot(generation int, fn func(root string, rootFS *os.Root) (string, error)) (string, error) {
	w.referenceMu.Lock()
	defer w.referenceMu.Unlock()
	root, err := w.currentRoot(generation)
	if err != nil {
		return "", err
	}
	rootFS, err := os.OpenRoot(root)
	if err != nil {
		return "", err
	}
	defer rootFS.Close()
	return fn(root, rootFS)
}

func wrapTargetExists(err error, target string) error {
	if errors.Is(err, fs.ErrExist) {
		return fmt.Errorf("%w: %q", errTargetExists, target)
	}
	return err
}

func (w *Workspace) CreateFile(dir, name string, generation int) (string, error) {
	return w.withLockedRoot(generation, func(root string, rootFS *os.Root) (string, error) {
		if strings.TrimSpace(name) == "" {
			return "", fmt.Errorf("workspace: invalid name: %q", name)
		}
		if filepath.Ext(name) == "" {
			name += ".md"
		}
		if !isMarkdownName(name) {
			return "", fmt.Errorf("%w: %q", errNotMarkdown, name)
		}
		target, err := resolveNewTreeEntry(root, dir, name)
		if err != nil {
			return "", err
		}
		w.writes.record(target, nil)
		file, err := rootFS.OpenFile(filepath.FromSlash(target), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o666)
		if err != nil {
			w.writes.forget(target)
			return "", wrapTargetExists(err, target)
		}
		if err := file.Close(); err != nil {
			w.writes.forget(target)
			_ = rootFS.Remove(filepath.FromSlash(target))
			return "", err
		}
		if err := syncRootDirectory(rootFS, path.Dir(target)); err != nil {
			return "", err
		}
		return target, nil
	})
}

func (w *Workspace) CreateFolder(dir, name string, generation int) (string, error) {
	return w.withLockedRoot(generation, func(root string, rootFS *os.Root) (string, error) {
		target, err := resolveNewTreeEntry(root, dir, name)
		if err != nil {
			return "", err
		}
		if err := rootFS.Mkdir(filepath.FromSlash(target), 0o777); err != nil {
			return "", wrapTargetExists(err, target)
		}
		if err := syncRootDirectory(rootFS, path.Dir(target)); err != nil {
			return "", err
		}
		return target, nil
	})
}

func (w *Workspace) RenameEntry(rel, name string, generation int) (string, error) {
	return w.withLockedRoot(generation, func(root string, rootFS *os.Root) (string, error) {
		source, sourceInfo, err := resolveTreeEntry(root, rel)
		if err != nil {
			return "", err
		}
		if err := validateTreeName(name); err != nil {
			return "", err
		}
		target := path.Join(path.Dir(source), name)
		if target == source {
			return source, nil
		}
		if err := validateTreePath(target); err != nil {
			return "", err
		}
		if targetInfo, err := rootFS.Lstat(filepath.FromSlash(target)); err == nil {
			if !strings.EqualFold(source, target) || !os.SameFile(sourceInfo, targetInfo) {
				return "", fmt.Errorf("%w: %q", errTargetExists, target)
			}
		} else if !errors.Is(err, fs.ErrNotExist) {
			return "", err
		}
		if err := retryRename(func() error {
			return rootFS.Rename(filepath.FromSlash(source), filepath.FromSlash(target))
		}); err != nil {
			return "", wrapTargetExists(err, target)
		}
		if err := syncRootDirectory(rootFS, path.Dir(target)); err != nil {
			return "", err
		}
		return target, nil
	})
}

func (w *Workspace) TrashEntry(rel string, generation int) error {
	w.referenceMu.Lock()
	defer w.referenceMu.Unlock()
	root, err := w.currentRoot(generation)
	if err != nil {
		return err
	}
	target, _, err := resolveTreeEntry(root, rel)
	if err != nil {
		return err
	}
	return trashWorkspaceItem(filepath.Join(root, filepath.FromSlash(target)))
}

func (w *Workspace) OpenWithDefaultApp(ctx context.Context, rel string, generation int) error {
	root, err := w.currentRoot(generation)
	if err != nil {
		return err
	}
	target, info, err := resolveTreeEntry(root, rel)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("%w: %q", errNotRegular, rel)
	}
	name := filepath.Base(target)
	action := classifyOpenAction(name, info)
	if action == openRejected {
		return fmt.Errorf("%w: %q", errLauncherType, name)
	}
	if action == openAfterConfirmation {
		ok, err := confirmRiskyOpen(mygo.CallerWindow(ctx), name, isExecutableFile(info))
		if err != nil {
			return err
		}
		if !ok {
			return nil
		}
		confirmedRoot, err := w.currentRoot(generation)
		if err != nil {
			return err
		}
		if confirmedRoot != root {
			return errWorkspaceChange
		}

		confirmedTarget, confirmedInfo, err := resolveTreeEntry(root, rel)
		if err != nil {
			return fmt.Errorf("%w: %q: %v", errOpenChanged, rel, err)
		}
		if !confirmedInfo.Mode().IsRegular() ||
			!os.SameFile(info, confirmedInfo) ||
			confirmedTarget != target ||
			classifyOpenAction(filepath.Base(confirmedTarget), confirmedInfo) != action ||
			isExecutableFile(confirmedInfo) != isExecutableFile(info) {
			return fmt.Errorf("%w: %q", errOpenChanged, rel)
		}
	}
	return openWorkspaceItem(filepath.Join(root, filepath.FromSlash(target)))
}

func classifyOpenAction(name string, info fs.FileInfo) openAction {
	extension := strings.ToLower(filepath.Ext(name))
	if isLauncherExtension(extension) {
		return openRejected
	}
	if !directOpenExtensions[extension] || isExecutableFile(info) {
		return openAfterConfirmation
	}
	return openDirectly
}

func isLauncherExtension(extension string) bool {
	if launcherExtensions[extension] {
		return true
	}
	if runtime.GOOS != "windows" {
		return false
	}
	for _, item := range strings.Split(os.Getenv("PATHEXT"), ";") {
		if strings.EqualFold(strings.TrimSpace(item), extension) {
			return true
		}
	}
	return false
}

func isExecutableFile(info fs.FileInfo) bool {
	return runtime.GOOS != "windows" && info.Mode().Perm()&0o111 != 0
}

func (w *Workspace) RevealImage(rel string, generation int) error {
	root, err := w.currentRoot(generation)
	if err != nil {
		return err
	}
	target, file, _, err := openExistingImage(root, rel)
	if err != nil {
		return err
	}
	_ = file.Close()
	revealWorkspaceItem(filepath.Join(root, filepath.FromSlash(target)))
	return nil
}

func (w *Workspace) RevealEntry(rel string, generation int) error {
	root, err := w.currentRoot(generation)
	if err != nil {
		return err
	}
	if normalizeTreeDir(rel) == "." {
		revealWorkspaceItem(root)
		return nil
	}
	target, _, err := resolveTreeEntry(root, rel)
	if err != nil {
		return err
	}
	revealWorkspaceItem(filepath.Join(root, filepath.FromSlash(target)))
	return nil
}

func (w *Workspace) currentRoot(generation int) (string, error) {
	root, current := w.state.snapshot()
	if root == "" {
		return "", errNoWorkspace
	}
	if generation != current {
		return "", fmt.Errorf("%w: got generation %d, want %d", errWorkspaceChange, generation, current)
	}
	return root, nil
}

func normalizeTreeDir(rel string) string {
	if rel == "" || rel == "." {
		return "."
	}
	return rel
}

func resolveTreeEntry(root, rel string) (string, fs.FileInfo, error) {
	if err := validateTreePath(rel); err != nil {
		return "", nil, err
	}
	rootFS, err := os.OpenRoot(root)
	if err != nil {
		return "", nil, err
	}
	defer rootFS.Close()

	parent, name, cleanup, err := openVerifiedParentDir(rootFS, rel)
	if err != nil {
		return "", nil, err
	}
	defer cleanup()

	linkInfo, err := parent.Lstat(name)
	if err != nil {
		return "", nil, err
	}
	if linkInfo.Mode()&fs.ModeSymlink != 0 {
		return "", nil, fmt.Errorf("%w: %q", errSymlinkEntry, rel)
	}
	resolved, err := evalTreeSymlinks(filepath.Join(root, filepath.FromSlash(rel)))
	if err != nil {
		return "", nil, err
	}
	target := relativeToRoot(root, resolved)
	if target == "" {
		return "", nil, errPathOutside
	}
	if !strings.EqualFold(target, rel) {
		return "", nil, fmt.Errorf("%w: %q", errSymlinkEntry, rel)
	}
	if err := validateTreePath(target); err != nil {
		return "", nil, err
	}
	targetParent, targetName, targetCleanup, err := openVerifiedParentDir(rootFS, target)
	if err != nil {
		return "", nil, err
	}
	defer targetCleanup()
	info, err := targetParent.Lstat(targetName)
	if err != nil {
		return "", nil, err
	}
	if info.Mode()&fs.ModeSymlink != 0 || !os.SameFile(linkInfo, info) {
		return "", nil, fmt.Errorf("%w: %q", errSymlinkEntry, rel)
	}
	if !info.IsDir() && !info.Mode().IsRegular() {
		return "", nil, fmt.Errorf("workspace: not a file or folder: %q", rel)
	}
	return target, info, nil
}

func resolveNewTreeEntry(root, dir, name string) (string, error) {
	if err := validateTreeName(name); err != nil {
		return "", err
	}
	dir = normalizeTreeDir(dir)
	dirTarget := dir
	if dir != "." {
		target, info, err := resolveTreeEntry(root, dir)
		if err != nil {
			return "", err
		}
		if !info.IsDir() {
			return "", fmt.Errorf("%w: %q", errNotFolder, dir)
		}
		dirTarget = target
	}
	target := name
	if dirTarget != "." {
		target = path.Join(dirTarget, name)
	}
	if err := validateTreePath(target); err != nil {
		return "", err
	}

	rootFS, err := os.OpenRoot(root)
	if err != nil {
		return "", err
	}
	defer rootFS.Close()
	if _, err := rootFS.Lstat(filepath.FromSlash(target)); err == nil {
		return "", fmt.Errorf("%w: %q", errTargetExists, target)
	} else if !errors.Is(err, fs.ErrNotExist) {
		return "", err
	}
	return target, nil
}

func validateTreePath(rel string) error {
	if err := validateRelativePath(rel); err != nil {
		return err
	}
	for _, part := range strings.Split(rel, "/") {
		if excludedTreeEntry(part) {
			return fmt.Errorf("%w: %q", errExcluded, rel)
		}
	}
	return nil
}

func validateTreeName(name string) error {
	if name == "" || name == "." || name == ".." ||
		strings.ContainsRune(name, '/') || strings.ContainsRune(name, '\\') || strings.ContainsRune(name, ':') {
		return fmt.Errorf("%w: %q", errInvalidName, name)
	}
	if !fs.ValidPath(name) || !filepath.IsLocal(name) {
		return fmt.Errorf("%w: %q", errInvalidName, name)
	}
	return validateTreePath(name)
}

func excludedTreeEntry(name string) bool {
	lower := strings.ToLower(name)
	switch lower {
	case ".git", ".ds_store", "thumbs.db", "desktop.ini":
		return true
	}
	if strings.HasPrefix(lower, referenceBackupPrefix) {
		return true
	}
	return isWorkspaceTempName(name)
}
