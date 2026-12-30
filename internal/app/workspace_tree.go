package app

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"slices"
	"strings"

	"github.com/egoist/mygo"
)

var (
	errTargetExists, errExcluded    = errors.New("workspace: an item with that name already exists"), errors.New("workspace: hidden system item")
	errSymlinkEntry, errNotFolder   = errors.New("workspace: symbolic links are not listed or changed"), errors.New("workspace: not a folder")
	errNotRegular, errInvalidName   = errors.New("workspace: not a regular file"), errors.New("workspace: invalid name")
	errLauncherType, errOpenChanged = errors.New("workspace: executable file types cannot be opened"), errors.New("workspace: file changed while confirming")
	directOpenExtensions            = stringSet(".avif .bmp .gif .heic .heif .ico .jpeg .jpg .png .tif .tiff .webp .pdf .txt .md .markdown .csv .tsv .log .json .xml .yaml .yml .toml .ini .cfg .conf .tex .doc .docx .xls .xlsx .ppt .pptx .odt .ods .odp .rtf .pages .numbers .key")
	launcherExtensions              = stringSet(".com .exe .bat .cmd .vbs .vbe .js .jse .wsf .wsh .msc .cpl .scr .pif .msi .ps1 .lnk .url .hta .scf .reg .application .appref-ms .settingcontent-ms .msp .chm .jnlp .ws .command .tool .terminal .fileloc .inetloc .webloc .jar .pkg .scpt .desktop")
	trashWorkspaceItem              = func(absPath string) error { return mygo.Shell.TrashItem(absPath) }
	revealWorkspaceItem             = func(absPath string) { mygo.Shell.ShowItemInFolder(absPath) }
	openWorkspaceItem               = func(absPath string) error { return mygo.Shell.OpenPath(absPath) }
	evalTreeSymlinks                = filepath.EvalSymlinks
	confirmRiskyOpen                = func(win *mygo.Window, name string, executable bool) (bool, error) {
		msg := name + " 不是 Nicole 可直接打开的类型，打开后可能会运行程序。"
		if executable {
			msg = name + " 带有执行权限，打开后可能会运行程序。"
		}
		res, err := mygo.Dialog.Message(mygo.MessageOptions{
			Parent: win, Type: mygo.MessageWarning, Title: "打开文件", Message: msg,
			Detail: "只在你信任这个文件时继续。", Buttons: []string{"打开", "取消"}, DefaultButton: 1, CancelButton: 1,
		})
		return err == nil && res.Button == 0, err
	}
)

type openAction int

const openDirectly, openAfterConfirmation, openRejected openAction = 0, 1, 2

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

func (w *Workspace) ListDirectory(rel string) (DirectoryListing, error) {
	return withOpenRoot(w.openRoot(), func(root string, rootFS *os.Root) (DirectoryListing, error) {
		dir, dirRoot := cmp.Or(rel, "."), rootFS
		if dir != "." {
			target, info, err := resolveTreeEntryIn(root, rootFS, dir)
			if err != nil || !info.IsDir() {
				return DirectoryListing{}, cmpError(err, fmt.Errorf("%w: %q", errNotFolder, dir))
			}
			parent, name, cleanup, err := openVerifiedParentDir(rootFS, target)
			if err != nil {
				return DirectoryListing{}, err
			}
			defer cleanup()
			if dirRoot, err = openVerifiedDir(parent, name); err != nil {
				if errors.Is(err, errVerifiedNotDir) || errors.Is(err, errVerifiedDirChanged) {
					err = fmt.Errorf("%w: %q", errSymlinkEntry, rel)
				}
				return DirectoryListing{}, err
			}
			defer dirRoot.Close()
			dir = target
		}
		items, err := fs.ReadDir(dirRoot.FS(), ".")
		if err != nil {
			return DirectoryListing{}, err
		}
		entries := make([]FileEntry, 0, len(items))
		for _, item := range items {
			name, isDir := item.Name(), item.IsDir()
			if item.Type()&fs.ModeSymlink != 0 || (!isDir && !item.Type().IsRegular()) || excludedTreeEntry(name) {
				continue
			}
			info, err := item.Info()
			if err != nil {
				return DirectoryListing{}, err
			}
			relative, isMD := path.Join(dir, name), !isDir && isMarkdownName(name)
			entry := FileEntry{Name: name, Path: relative, IsDir: isDir, IsMarkdown: isMD, Size: info.Size()}
			if !isDir && !isMD {
				entry.PreviewKind, entry.OpenPolicy = classifyWorkspacePreviewKind(relative), openPolicyFor(name, info)
			}
			entries = append(entries, entry)
		}
		slices.SortFunc(entries, func(a, b FileEntry) int { return cmp.Compare(a.Name, b.Name) })
		return DirectoryListing{Path: dir, Entries: entries}, nil
	})
}

func wrapTargetExists(err error, target string) error {
	if errors.Is(err, fs.ErrExist) {
		return fmt.Errorf("%w: %q", errTargetExists, target)
	}
	return err
}
func (w *Workspace) CreateFile(dir, name string, generation int) (string, error) {
	return withRoot(w, generation, true, func(root string, rootFS *os.Root) (string, error) {
		if strings.TrimSpace(name) == "" {
			return "", fmt.Errorf("workspace: invalid name: %q", name)
		}
		if filepath.Ext(name) == "" {
			name += ".md"
		}
		if !isMarkdownName(name) {
			return "", fmt.Errorf("%w: %q", errNotMarkdown, name)
		}
		target, err := resolveNewTreeEntry(root, rootFS, dir, name)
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
		return target, syncRootDirectory(rootFS, path.Dir(target))
	})
}
func (w *Workspace) CreateFolder(dir, name string, generation int) (string, error) {
	return withRoot(w, generation, true, func(root string, rootFS *os.Root) (string, error) {
		target, err := resolveNewTreeEntry(root, rootFS, dir, name)
		if err != nil {
			return "", err
		}
		if err := rootFS.Mkdir(filepath.FromSlash(target), 0o777); err != nil {
			return "", wrapTargetExists(err, target)
		}
		return target, syncRootDirectory(rootFS, path.Dir(target))
	})
}
func (w *Workspace) RenameEntry(rel, name string, generation int) (string, error) {
	return withRoot(w, generation, true, func(root string, rootFS *os.Root) (string, error) {
		source, sourceInfo, err := resolveTreeEntryIn(root, rootFS, rel)
		if err != nil {
			return "", err
		}
		target := path.Join(path.Dir(source), name)
		if err := validateTreeName(name); err != nil || target == source {
			return source, err
		}
		if err := cmpError(validateTreePath(target), referenceTargetAbsent(rootFS, source, sourceInfo, target)); err != nil {
			return "", err
		}
		if err := retryRename(func() error { return rootFS.Rename(filepath.FromSlash(source), filepath.FromSlash(target)) }); err != nil {
			return "", wrapTargetExists(err, target)
		}
		return target, syncRootDirectory(rootFS, path.Dir(target))
	})
}
func (w *Workspace) TrashEntry(rel string, generation int) error {
	return w.runRoot(generation, true, func(root string, rootFS *os.Root) error {
		target, _, err := resolveTreeEntryIn(root, rootFS, rel)
		if err != nil {
			return err
		}
		return trashWorkspaceItem(filepath.Join(root, filepath.FromSlash(target)))
	})
}

func isExecMode(info fs.FileInfo) bool {
	return runtime.GOOS != "windows" && info.Mode().Perm()&0o111 != 0
}
func classifyOpenAction(name string, info fs.FileInfo) openAction {
	ext := strings.ToLower(filepath.Ext(name))
	if launcherExtensions[ext] || (runtime.GOOS == "windows" && slices.ContainsFunc(strings.Split(os.Getenv("PATHEXT"), ";"), func(s string) bool { return strings.EqualFold(strings.TrimSpace(s), ext) })) {
		return openRejected
	}
	if !directOpenExtensions[ext] || isExecMode(info) {
		return openAfterConfirmation
	}
	return openDirectly
}
func (w *Workspace) OpenWithDefaultApp(ctx context.Context, rel string, generation int) error {
	root, err := w.currentRoot(generation)
	if err != nil {
		return err
	}
	check := func() (string, fs.FileInfo, openAction, error) {
		t, info, e := resolveTreeEntry(root, rel)
		if e != nil || !info.Mode().IsRegular() {
			return "", nil, 0, cmpError(e, fmt.Errorf("%w: %q", errNotRegular, rel))
		}
		return t, info, classifyOpenAction(filepath.Base(t), info), nil
	}
	target, info, action, err := check()
	if err != nil || action == openRejected {
		return cmpError(err, fmt.Errorf("%w: %q", errLauncherType, filepath.Base(target)))
	}
	if action == openAfterConfirmation {
		if ok, err := confirmRiskyOpen(mygo.CallerWindow(ctx), filepath.Base(target), isExecMode(info)); err != nil || !ok {
			return err
		}
		if cRoot, err := w.currentRoot(generation); err != nil || cRoot != root {
			return cmpError(err, errWorkspaceChange)
		}
		if cTarget, cInfo, cAct, err := check(); err != nil || !os.SameFile(info, cInfo) || cTarget != target || cAct != action || isExecMode(cInfo) != isExecMode(info) {
			return fmt.Errorf("%w: %q", errOpenChanged, rel)
		}
	}
	return openWorkspaceItem(filepath.Join(root, filepath.FromSlash(target)))
}
func (w *Workspace) RevealImage(rel string, generation int) error {
	root, err := w.currentRoot(generation)
	if err != nil {
		return err
	}
	target, file, _, err := openExistingImage(root, rel)
	if err == nil {
		_ = file.Close()
		revealWorkspaceItem(filepath.Join(root, filepath.FromSlash(target)))
	}
	return err
}
func (w *Workspace) RevealEntry(rel string, generation int) error {
	return w.runRoot(generation, false, func(root string, rootFS *os.Root) error {
		if rel == "" || rel == "." {
			revealWorkspaceItem(root)
			return nil
		}
		target, _, err := resolveTreeEntryIn(root, rootFS, rel)
		if err == nil {
			revealWorkspaceItem(filepath.Join(root, filepath.FromSlash(target)))
		}
		return err
	})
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
func resolveTreeEntry(root, rel string) (string, fs.FileInfo, error) {
	rootFS, err := os.OpenRoot(root)
	if err != nil {
		return "", nil, err
	}
	defer rootFS.Close()
	return resolveTreeEntryIn(root, rootFS, rel)
}
func resolveTreeEntryIn(root string, rootFS *os.Root, rel string) (string, fs.FileInfo, error) {
	if err := validateTreePath(rel); err != nil {
		return "", nil, err
	}
	parent, name, cleanup, err := openVerifiedParentDir(rootFS, rel)
	if err != nil {
		return "", nil, err
	}
	defer cleanup()
	linkInfo, err := parent.Lstat(name)
	if err != nil || linkInfo.Mode()&fs.ModeSymlink != 0 {
		return "", nil, cmpError(err, fmt.Errorf("%w: %q", errSymlinkEntry, rel))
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
	if target != rel {
		var tClean func()
		if parent, name, tClean, err = openVerifiedParentDir(rootFS, target); err != nil {
			return "", nil, err
		}
		defer tClean()
	}
	info, err := parent.Lstat(name)
	if err != nil || info.Mode()&fs.ModeSymlink != 0 || !os.SameFile(linkInfo, info) {
		return "", nil, cmpError(err, fmt.Errorf("%w: %q", errSymlinkEntry, rel))
	}
	if !info.IsDir() && !info.Mode().IsRegular() {
		return "", nil, fmt.Errorf("workspace: not a file or folder: %q", rel)
	}
	return target, info, nil
}
func resolveNewTreeEntry(root string, rootFS *os.Root, dir, name string) (string, error) {
	if err := validateTreeName(name); err != nil {
		return "", err
	}
	if dir = cmp.Or(dir, "."); dir != "." {
		target, info, err := resolveTreeEntryIn(root, rootFS, dir)
		if err != nil || !info.IsDir() {
			return "", cmpError(err, fmt.Errorf("%w: %q", errNotFolder, dir))
		}
		dir = target
	}
	target := path.Join(dir, name)
	if err := validateTreePath(target); err != nil {
		return "", err
	}
	_, err := rootFS.Lstat(filepath.FromSlash(target))
	if errors.Is(err, fs.ErrNotExist) {
		return target, nil
	}
	return "", cmpError(err, fmt.Errorf("%w: %q", errTargetExists, target))
}
func validateTreePath(rel string) error {
	if err := validateRelativePath(rel); err != nil {
		return err
	}
	if slices.ContainsFunc(strings.Split(rel, "/"), excludedTreeEntry) {
		return fmt.Errorf("%w: %q", errExcluded, rel)
	}
	return nil
}
func validateTreeName(name string) error {
	if name == "" || name == "." || name == ".." || strings.ContainsAny(name, `/\:`) || !fs.ValidPath(name) || !filepath.IsLocal(name) {
		return fmt.Errorf("%w: %q", errInvalidName, name)
	}
	return validateTreePath(name)
}
func excludedTreeEntry(name string) bool {
	lower := strings.ToLower(name)
	return lower == ".git" || lower == ".ds_store" || lower == "thumbs.db" || lower == "desktop.ini" ||
		strings.HasPrefix(lower, referenceBackupPrefix) || isWorkspaceTempName(name)
}
