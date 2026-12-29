package app

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo"
)

const (
	closeSaveTimeout = 5 * time.Second

	tempFileCleanupAge = 10 * time.Minute
)

var workspaceSaveBeforeClose = mygo.NewEvent[int]("workspace:save-before-close")

var (
	errNoWorkspace     = errors.New("workspace: no folder is open")
	errPathOutside     = errors.New("workspace: path is outside the folder")
	errWorkspaceChange = errors.New("workspace: folder changed")
	errNotMarkdown     = errors.New("workspace: only .md files can be read or written")
	errIgnoredFolder   = errors.New("workspace: path is in an ignored folder")
	errReadOnlyFile    = errors.New("workspace: file is read-only")
	errDanglingLink    = errors.New("workspace: dangling symbolic link")
	errFolderNotChosen = errors.New("workspace: folder was not chosen by the user")
	errFolderForbidden = errors.New("workspace: folder cannot be opened as a workspace")
	errFolderMissing   = errors.New("workspace: folder does not exist")
	errFolderDrop      = errors.New("workspace: unknown or expired folder drop token")
)

type WorkspaceFolder struct {
	Root     string   `json:"root"`
	Files    []string `json:"files"`
	Canceled bool     `json:"canceled"`

	Generation int `json:"generation"`
}

type Workspace struct {
	state *workspaceState

	referenceMu sync.Mutex
	writes      *selfWrites
	hashes      *diskHashes

	openSingleFiles func() []string

	close *closeCoordinator

	pickMu     sync.Mutex
	lastPicked string

	settings          *settingsStore
	offeredFiles      func() []string
	takeOfferedFolder func(string) bool

	now         func() time.Time
	folderDrops *dropTokenStore[string]
}

func NewWorkspace() *Workspace {
	return &Workspace{
		state:       &workspaceState{},
		writes:      newSelfWrites(),
		close:       newCloseCoordinator(),
		now:         time.Now,
		folderDrops: newDropTokenStore[string](),
	}
}

func (w *Workspace) useSettings(store *settingsStore) {
	w.settings = store
}

func (w *Workspace) useOfferedFiles(paths func() []string, takeFolder func(string) bool) {
	w.offeredFiles = paths
	w.takeOfferedFolder = takeFolder
}

func (w *Workspace) useDiskHashes(hashes *diskHashes) {
	w.hashes = hashes
}

func (w *Workspace) useOpenSingleFiles(paths func() []string) {
	w.openSingleFiles = paths
}

func (w *Workspace) openRoot() string {
	root, _ := w.state.snapshot()
	return root
}

func (w *Workspace) openGeneration() int {
	_, generation := w.state.snapshot()
	return generation
}

type FolderPick struct {
	Path     string `json:"path"`
	Canceled bool   `json:"canceled"`
}

func (w *Workspace) PickFolder(ctx context.Context) (FolderPick, error) {
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
		Parent:      mygo.CallerWindow(ctx),
		Title:       "打开文件夹",
		ButtonLabel: "打开",
		Directory:   true,
	})
	if err != nil {
		return FolderPick{}, err
	}
	if len(paths) == 0 {
		return FolderPick{Canceled: true}, nil
	}
	absolute, err := filepath.Abs(paths[0])
	if err != nil {
		return FolderPick{}, err
	}
	clean := filepath.Clean(absolute)
	w.pickMu.Lock()
	w.lastPicked = clean
	w.pickMu.Unlock()
	return FolderPick{Path: clean}, nil
}

func (w *Workspace) OpenFolder(path string) (WorkspaceFolder, error) {
	clean := filepath.Clean(path)
	if !filepath.IsAbs(clean) {
		return WorkspaceFolder{}, fmt.Errorf("workspace: folder is not absolute: %q", path)
	}
	source := w.folderSource(clean)
	if source == folderSourceNone {
		return WorkspaceFolder{}, fmt.Errorf("%w: %q", errFolderNotChosen, path)
	}

	if source == folderSourceOffered && forbiddenWorkspaceRoot(clean) {
		return WorkspaceFolder{}, fmt.Errorf("%w: %q", errFolderForbidden, path)
	}
	w.pickMu.Lock()
	if w.lastPicked == clean {
		w.lastPicked = ""
	}
	w.pickMu.Unlock()
	folder, err := w.open(clean)
	if err != nil {
		return WorkspaceFolder{}, err
	}
	if w.takeOfferedFolder != nil {
		w.takeOfferedFolder(folder.Root)
	}
	return folder, nil
}

type folderSource int

const (
	folderSourceNone folderSource = iota
	folderSourcePicked
	folderSourceCurrent
	folderSourceRecent
	folderSourceOffered
)

func forbiddenWorkspaceRoot(root string) bool {
	if resolved, err := filepath.EvalSymlinks(root); err == nil {
		root = filepath.Clean(resolved)
	}
	if root == "" || filepath.Dir(root) == root {
		return true
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return false
	}
	home = filepath.Clean(home)
	if root == home {
		return true
	}
	resolved, err := filepath.EvalSymlinks(home)
	return err == nil && root == filepath.Clean(resolved)
}

func (w *Workspace) OpenDroppedFolder(token string) (WorkspaceFolder, error) {
	path, err := w.takeFolderDrop(token)
	if err != nil {
		return WorkspaceFolder{}, err
	}
	return w.open(path)
}

func (w *Workspace) acceptFolderDrop(paths []string) (string, bool) {
	if len(paths) != 1 {
		return "", false
	}
	clean := filepath.Clean(paths[0])
	if !filepath.IsAbs(clean) {
		return "", false
	}
	info, err := os.Lstat(clean)
	if err != nil || info.Mode()&fs.ModeSymlink != 0 || !info.IsDir() {
		return "", false
	}
	return w.folderDrops.add(w.now(), clean)
}

func (w *Workspace) takeFolderDrop(token string) (string, error) {
	folder, ok := w.folderDrops.take(w.now(), token)
	if !ok {
		return "", errFolderDrop
	}
	return folder, nil
}

func (w *Workspace) CloseWorkspace() error {
	w.state.mu.Lock()
	root := w.state.root
	if root == "" {
		w.state.mu.Unlock()
		return errNoWorkspace
	}
	w.state.root = ""
	w.state.generation++
	var keep []string
	if w.openSingleFiles != nil {
		keep = w.openSingleFiles()
	}
	w.hashes.clearUnder(root, keep)
	w.state.mu.Unlock()
	if w.settings != nil {

		_ = w.settings.recordRecentFolder(root)
		_ = w.settings.markWorkspaceClosed()
	}
	return nil
}

func (w *Workspace) folderSource(clean string) folderSource {
	w.pickMu.Lock()
	picked := w.lastPicked
	w.pickMu.Unlock()
	if picked != "" && filepath.Clean(picked) == clean {
		return folderSourcePicked
	}
	root, _ := w.state.snapshot()
	if root != "" && filepath.Clean(root) == clean {
		return folderSourceCurrent
	}
	if w.settings != nil {
		settings, err := w.settings.get()
		if err == nil {
			for _, folder := range settings.RecentFolders {
				if filepath.Clean(folder) == clean {
					return folderSourceRecent
				}
			}
		}
	}
	if w.offeredFiles != nil {
		for _, file := range w.offeredFiles() {
			if filepath.Dir(filepath.Clean(file)) == clean {
				return folderSourceOffered
			}
		}
	}
	return folderSourceNone
}

type closeCoordinator struct {
	mu      sync.Mutex
	closing bool
	token   int

	timeout time.Duration
	emit    func(win *mygo.Window, token int) error
	destroy func(win *mygo.Window)
	confirm func(win *mygo.Window) (bool, error)
	after   func(time.Duration, func())
}

func newCloseCoordinator() *closeCoordinator {
	return &closeCoordinator{
		timeout: closeSaveTimeout,
		emit: func(win *mygo.Window, token int) error {
			return workspaceSaveBeforeClose.Emit(win, token)
		},
		destroy: func(win *mygo.Window) {
			if win != nil {
				win.Destroy()
			}
		},
		confirm: confirmDiscard,
		after: func(d time.Duration, f func()) {
			time.AfterFunc(d, f)
		},
	}
}

func confirmDiscard(win *mygo.Window) (bool, error) {
	result, err := mygo.Dialog.Message(mygo.MessageOptions{
		Parent:        win,
		Type:          mygo.MessageWarning,
		Title:         "有未保存的更改",
		Message:       "关闭后将丢失当前文件未保存的更改。",
		Buttons:       []string{"仍然关闭", "取消"},
		DefaultButton: 1,
		CancelButton:  1,
	})
	if err != nil {
		return false, err
	}
	return result.Button == 0, nil
}

type workspaceState struct {
	mu         sync.RWMutex
	root       string
	generation int
}

func (s *workspaceState) snapshot() (root string, generation int) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.root, s.generation
}

func (s *workspaceState) replace(root string) (generation int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.root = root
	s.generation++
	return s.generation
}

func (w *Workspace) open(root string) (WorkspaceFolder, error) {
	resolved, err := resolveWorkspaceRoot(root)
	if err != nil {
		return WorkspaceFolder{}, err
	}
	rootFS, err := os.OpenRoot(resolved)
	if err != nil {
		return WorkspaceFolder{}, err
	}
	defer rootFS.Close()

	files, err := listMarkdownFilesWithCleanup(rootFS, true)
	if err != nil {
		return WorkspaceFolder{}, err
	}
	w.state.mu.Lock()
	previousRoot := w.state.root
	w.state.root = resolved
	w.state.generation++
	generation := w.state.generation
	if previousRoot != "" {
		var keep []string
		if w.openSingleFiles != nil {
			keep = w.openSingleFiles()
		}
		w.hashes.clearUnder(previousRoot, keep)
	}
	w.state.mu.Unlock()
	if w.settings != nil {

		_ = w.settings.recordRecentFolder(resolved)
		_ = w.settings.clearWorkspaceClosed()
	}
	return WorkspaceFolder{
		Root:       resolved,
		Files:      files,
		Generation: generation,
	}, nil
}

func resolveWorkspaceRoot(root string) (string, error) {
	if !filepath.IsAbs(root) {
		return "", fmt.Errorf("workspace: folder is not absolute: %q", root)
	}
	resolved, err := filepath.EvalSymlinks(root)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return "", errFolderMissing
		}
		return "", err
	}
	info, err := os.Stat(resolved)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return "", errFolderMissing
		}
		return "", err
	}
	if !info.IsDir() {
		return "", fmt.Errorf("workspace: not a folder: %q", root)
	}
	return filepath.Clean(resolved), nil
}

func (w *Workspace) ListFiles() ([]string, error) {
	root, _ := w.state.snapshot()
	if root == "" {
		return nil, errNoWorkspace
	}
	rootFS, err := os.OpenRoot(root)
	if err != nil {
		return nil, err
	}
	defer rootFS.Close()
	return listMarkdownFiles(rootFS)
}

func listMarkdownFiles(root *os.Root) ([]string, error) {
	return listMarkdownFilesWithCleanup(root, false)
}

func listMarkdownFilesWithCleanup(root *os.Root, cleanTemps bool) ([]string, error) {
	files := make([]string, 0)
	var cutoff time.Time
	if cleanTemps {
		cutoff = time.Now().Add(-tempFileCleanupAge)
	}
	err := fs.WalkDir(root.FS(), ".", func(name string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if name == "." {
			return nil
		}
		if entry.IsDir() {
			if ignoredFolder(entry.Name()) {
				return fs.SkipDir
			}
			return nil
		}

		if !entry.Type().IsRegular() {
			return nil
		}
		entryName := entry.Name()
		if isMarkdownName(entryName) {
			files = append(files, name)
			return nil
		}
		if cleanTemps && isWorkspaceTempName(entryName) {
			if info, infoErr := entry.Info(); infoErr == nil && info.ModTime().Before(cutoff) {
				_ = root.Remove(filepath.FromSlash(name))
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	sort.Strings(files)
	return files, nil
}

func ignoredFolder(name string) bool {
	return strings.HasPrefix(name, ".") || strings.EqualFold(name, "node_modules")
}

func isMarkdownName(name string) bool {
	return strings.EqualFold(filepath.Ext(name), ".md")
}

func isWorkspaceTempName(name string) bool {
	lower := strings.ToLower(name)
	if !strings.HasPrefix(lower, tempFilePrefix) || !strings.HasSuffix(lower, tempFileSuffix) {
		return false
	}
	id := strings.TrimSuffix(strings.TrimPrefix(lower, tempFilePrefix), tempFileSuffix)
	if len(id) != 16 {
		return false
	}
	_, err := hex.DecodeString(id)
	return err == nil
}

func (w *Workspace) ReadFile(rel string) (string, error) {
	root, generation := w.state.snapshot()
	if root == "" {
		return "", errNoWorkspace
	}
	target, err := resolveExistingFile(root, rel)
	if err != nil {
		return "", err
	}
	rootFS, err := os.OpenRoot(root)
	if err != nil {
		return "", err
	}
	defer rootFS.Close()
	info, err := rootFS.Stat(filepath.FromSlash(target))
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() {
		return "", fmt.Errorf("workspace: not a file: %q", rel)
	}
	data, err := rootFS.ReadFile(filepath.FromSlash(target))
	if err != nil {
		return "", err
	}
	w.recordDiskHashForGeneration(root, generation, rel, target, data)
	return string(data), nil
}

func (w *Workspace) recordDiskHash(root, requested, target string, data []byte) {
	if w.hashes == nil {
		return
	}
	sum := hashBytesHex(data)
	targetPath := filepath.Join(root, filepath.FromSlash(target))
	w.hashes.recordHex(targetPath, sum)
	requestedPath := filepath.Join(root, filepath.FromSlash(requested))
	if requestedPath != targetPath {
		w.hashes.recordHex(requestedPath, sum)
	}
}

func (w *Workspace) recordDiskHashForGeneration(root string, generation int, requested, target string, data []byte) {
	if w.hashes == nil {
		return
	}
	sum := hashBytesHex(data)
	targetPath := filepath.Join(root, filepath.FromSlash(target))
	requestedPath := filepath.Join(root, filepath.FromSlash(requested))
	w.state.mu.RLock()
	defer w.state.mu.RUnlock()
	if w.state.root != root || w.state.generation != generation {
		return
	}
	w.hashes.recordHex(targetPath, sum)
	if requestedPath != targetPath {
		w.hashes.recordHex(requestedPath, sum)
	}
}

func (w *Workspace) WriteFile(rel, content string, generation int) error {
	w.referenceMu.Lock()
	defer w.referenceMu.Unlock()
	root, err := w.currentRoot(generation)
	if err != nil {
		return err
	}
	target, err := resolveWritableFile(root, rel)
	if err != nil {
		return err
	}
	rootFS, err := os.OpenRoot(root)
	if err != nil {
		return err
	}
	defer rootFS.Close()

	w.writes.record(target, []byte(content))
	info, err := rootFS.Stat(filepath.FromSlash(target))
	if err == nil {
		if !info.Mode().IsRegular() {
			w.writes.forget(target)
			return fmt.Errorf("workspace: not a file: %q", rel)
		}
		if info.Mode().Perm()&0o222 == 0 {
			w.writes.forget(target)
			return fmt.Errorf("%w: %q", errReadOnlyFile, rel)
		}
		if err := writeWorkspaceFile(rootFS, target, []byte(content), info.Mode().Perm()); err != nil {
			w.writes.forget(target)
			return err
		}
		w.recordDiskHashForGeneration(root, generation, rel, target, []byte(content))
		return nil
	}
	if !errors.Is(err, fs.ErrNotExist) {
		w.writes.forget(target)
		return err
	}

	if info, err := rootFS.Lstat(filepath.FromSlash(rel)); err == nil && info.Mode()&fs.ModeSymlink != 0 {
		w.writes.forget(target)
		return fmt.Errorf("%w: %q", errDanglingLink, rel)
	}
	if err := writeWorkspaceFile(rootFS, target, []byte(content), 0); err != nil {
		w.writes.forget(target)
		return err
	}
	w.recordDiskHashForGeneration(root, generation, rel, target, []byte(content))
	return nil
}

func resolveExistingPath(root, rel string, validate func(string) error) (string, error) {
	if err := validate(rel); err != nil {
		return "", err
	}
	candidate := filepath.Join(root, filepath.FromSlash(rel))
	resolved, err := filepath.EvalSymlinks(candidate)
	if err != nil {
		return "", err
	}
	target := relativeToRoot(root, resolved)
	if target == "" {
		return "", errPathOutside
	}
	if err := validate(target); err != nil {
		return "", err
	}
	return target, nil
}

func resolveExistingFile(root, rel string) (string, error) {
	return resolveExistingPath(root, rel, validateWorkspaceFile)
}

func resolveWritableFile(root, rel string) (string, error) {
	if err := validateWorkspaceFile(rel); err != nil {
		return "", err
	}
	candidate := filepath.Join(root, filepath.FromSlash(rel))
	resolved, err := filepath.EvalSymlinks(candidate)
	if err == nil {
		target := relativeToRoot(root, resolved)
		if target == "" {
			return "", errPathOutside
		}
		if err := validateWorkspaceFile(target); err != nil {
			return "", err
		}
		return target, nil
	}
	if !errors.Is(err, fs.ErrNotExist) {
		return "", err
	}
	dir, err := filepath.EvalSymlinks(filepath.Dir(candidate))
	if err != nil {
		return "", err
	}
	if !withinRoot(root, dir) {
		return "", errPathOutside
	}
	target := filepath.Join(dir, filepath.Base(candidate))
	relative := relativeToRoot(root, target)
	if relative == "" {
		return "", errPathOutside
	}
	if err := validateWorkspaceFile(relative); err != nil {
		return "", err
	}
	return relative, nil
}

func relWithinRoot(root, target string) (string, bool) {
	rel, err := filepath.Rel(root, target)
	if err != nil || filepath.IsAbs(rel) {
		return "", false
	}
	if rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", false
	}
	return rel, true
}

func withinRoot(root, target string) bool {
	_, ok := relWithinRoot(root, target)
	return ok
}

func relativeToRoot(root, target string) string {
	rel, ok := relWithinRoot(root, target)
	if !ok || rel == "." {
		return ""
	}
	return filepath.ToSlash(rel)
}

func validateVisibleWorkspacePath(rel string, allowed func(string) bool, invalidErr error) error {
	if err := validateRelativePath(rel); err != nil {
		return err
	}
	if !allowed(rel) {
		return fmt.Errorf("%w: %q", invalidErr, rel)
	}
	dir := path.Dir(rel)
	if dir == "." {
		return nil
	}
	for _, part := range strings.Split(dir, "/") {
		if ignoredFolder(part) {
			return fmt.Errorf("%w: %q", errIgnoredFolder, rel)
		}
	}
	return nil
}

func validateWorkspaceFile(rel string) error {
	return validateVisibleWorkspacePath(rel, isMarkdownName, errNotMarkdown)
}

func validateRelativePath(rel string) error {
	if rel == "" || rel == "." {
		return fmt.Errorf("workspace: invalid path: %q", rel)
	}
	if strings.ContainsRune(rel, '\\') || strings.ContainsRune(rel, ':') {
		return fmt.Errorf("workspace: invalid path: %q", rel)
	}
	if path.IsAbs(rel) || filepath.IsAbs(rel) {
		return fmt.Errorf("workspace: invalid path: %q", rel)
	}
	if !fs.ValidPath(rel) || !filepath.IsLocal(filepath.FromSlash(rel)) {
		return fmt.Errorf("workspace: invalid path: %q", rel)
	}
	return nil
}

func (w *Workspace) requestClose(win *mygo.Window) bool {
	c := w.close
	c.mu.Lock()
	if c.closing {
		c.mu.Unlock()
		return true
	}
	c.closing = true
	c.token++
	token := c.token
	c.mu.Unlock()

	if err := c.emit(win, token); err != nil {
		c.mu.Lock()
		if c.token == token {
			c.closing = false
		}
		c.mu.Unlock()
		return false
	}
	c.after(c.timeout, func() {
		c.mu.Lock()
		if !c.closing || c.token != token {
			c.mu.Unlock()
			return
		}
		c.closing = false
		c.token++
		c.mu.Unlock()
		c.destroy(win)
	})
	return true
}

func (w *Workspace) FinishClose(ctx context.Context, token int, saved bool) {
	w.finishClose(mygo.CallerWindow(ctx), token, saved)
}

func (w *Workspace) finishClose(win *mygo.Window, token int, saved bool) {
	c := w.close
	c.mu.Lock()
	if !c.closing || c.token != token {
		c.mu.Unlock()
		return
	}
	c.closing = false
	c.token++
	c.mu.Unlock()

	if saved {
		c.destroy(win)
		return
	}
	discard, err := c.confirm(win)
	if err != nil {
		return
	}
	if discard {
		c.destroy(win)
	}
}
