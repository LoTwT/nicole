package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo"
)

const closeSaveTimeout, tempFileCleanupAge = 5 * time.Second, 10 * time.Minute

var (
	workspaceSaveBeforeClose             = mygo.NewEvent[int]("workspace:save-before-close")
	errNoWorkspace, errPathOutside       = errors.New("workspace: no folder is open"), errors.New("workspace: path is outside the folder")
	errWorkspaceChange, errNotMarkdown   = errors.New("workspace: folder changed"), errors.New("workspace: only .md files can be read or written")
	errIgnoredFolder, errReadOnlyFile    = errors.New("workspace: path is in an ignored folder"), errors.New("workspace: file is read-only")
	errDanglingLink, errFolderNotChosen  = errors.New("workspace: dangling symbolic link"), errors.New("workspace: folder was not chosen by the user")
	errFolderForbidden, errFolderMissing = errors.New("workspace: folder cannot be opened as a workspace"), errors.New("workspace: folder does not exist")
	errFolderDrop                        = errors.New("workspace: unknown or expired folder drop token")
)

func stringSet(words string) map[string]bool {
	m := make(map[string]bool)
	for _, w := range strings.Fields(words) {
		m[w] = true
	}
	return m
}
func evalClean(p string) string {
	if resolved, err := filepath.EvalSymlinks(p); err == nil {
		return filepath.Clean(resolved)
	}
	return filepath.Clean(p)
}
func withOpenRoot[T any](root string, fn func(string, *os.Root) (T, error)) (zero T, err error) {
	if root == "" {
		return zero, errNoWorkspace
	}
	rootFS, err := os.OpenRoot(root)
	if err != nil {
		return zero, err
	}
	defer rootFS.Close()
	return fn(root, rootFS)
}
func withRoot[T any](w *Workspace, generation int, lock bool, fn func(string, *os.Root) (T, error)) (zero T, err error) {
	if lock {
		w.referenceMu.Lock()
		defer w.referenceMu.Unlock()
	}
	root, err := w.currentRoot(generation)
	if err != nil {
		return zero, err
	}
	return withOpenRoot(root, fn)
}
func (w *Workspace) runRoot(generation int, lock bool, fn func(string, *os.Root) error) error {
	_, err := withRoot(w, generation, lock, func(r string, fs *os.Root) (int, error) { return 0, fn(r, fs) })
	return err
}

type WorkspaceFolder struct {
	Root       string   `json:"root"`
	Files      []string `json:"files"`
	Canceled   bool     `json:"canceled"`
	Generation int      `json:"generation"`
}
type FolderPick struct {
	Path     string `json:"path"`
	Canceled bool   `json:"canceled"`
}
type closeCoordinator struct {
	mu      sync.Mutex
	closing bool
	token   int
	timeout time.Duration
	emit    func(*mygo.Window, int) error
	destroy func(*mygo.Window)
	confirm func(*mygo.Window) (bool, error)
	after   func(time.Duration, func())
}
type workspaceState struct {
	mu         sync.RWMutex
	root       string
	generation int
}

func (s *workspaceState) snapshot() (string, int) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.root, s.generation
}
func (s *workspaceState) replace(root string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.root, s.generation = root, s.generation+1
	return s.generation
}

type Workspace struct {
	state                         *workspaceState
	referenceMu, pickMu           sync.Mutex
	writes                        *selfWrites
	hashes                        *diskHashes
	openSingleFiles, offeredFiles func() []string
	takeOfferedFolder             func(string) bool
	close                         *closeCoordinator
	lastPicked                    string
	settings                      *settingsStore
	now                           func() time.Time
	folderDrops                   *dropTokenStore[string]
}

func NewWorkspace() *Workspace {
	return &Workspace{
		state: &workspaceState{}, writes: newSelfWrites(), now: time.Now, folderDrops: newDropTokenStore[string](),
		close: &closeCoordinator{
			timeout: closeSaveTimeout,
			emit:    func(win *mygo.Window, token int) error { return workspaceSaveBeforeClose.Emit(win, token) },
			destroy: func(win *mygo.Window) {
				if win != nil {
					win.Destroy()
				}
			},
			confirm: func(win *mygo.Window) (bool, error) {
				res, err := mygo.Dialog.Message(mygo.MessageOptions{
					Parent: win, Type: mygo.MessageWarning, Title: "有未保存的更改", Message: "关闭后将丢失当前文件未保存的更改。",
					Buttons: []string{"仍然关闭", "取消"}, DefaultButton: 1, CancelButton: 1,
				})
				return err == nil && res.Button == 0, err
			},
			after: func(d time.Duration, f func()) { time.AfterFunc(d, f) },
		},
	}
}
func (w *Workspace) useSettings(s *settingsStore)          { w.settings = s }
func (w *Workspace) useDiskHashes(h *diskHashes)           { w.hashes = h }
func (w *Workspace) useOpenSingleFiles(fn func() []string) { w.openSingleFiles = fn }
func (w *Workspace) useOfferedFiles(p func() []string, tf func(string) bool) {
	w.offeredFiles, w.takeOfferedFolder = p, tf
}
func (w *Workspace) openRoot() string    { r, _ := w.state.snapshot(); return r }
func (w *Workspace) openGeneration() int { _, g := w.state.snapshot(); return g }

func (w *Workspace) PickFolder(ctx context.Context) (FolderPick, error) {
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{Parent: mygo.CallerWindow(ctx), Title: "打开文件夹", ButtonLabel: "打开", Directory: true})
	if err != nil || len(paths) == 0 {
		return FolderPick{Canceled: len(paths) == 0}, err
	}
	abs, err := filepath.Abs(paths[0])
	if err != nil {
		return FolderPick{}, err
	}
	clean := filepath.Clean(abs)
	w.pickMu.Lock()
	w.lastPicked = clean
	w.pickMu.Unlock()
	return FolderPick{Path: clean}, nil
}
func (w *Workspace) OpenFolder(p string) (WorkspaceFolder, error) {
	clean := filepath.Clean(p)
	if !filepath.IsAbs(clean) {
		return WorkspaceFolder{}, fmt.Errorf("workspace: folder is not absolute: %q", p)
	}
	w.pickMu.Lock()
	picked := w.lastPicked
	if picked == clean {
		w.lastPicked = ""
	}
	w.pickMu.Unlock()
	same := func(f string) bool { return filepath.Clean(f) == clean }
	direct := (picked != "" && same(picked)) || (w.openRoot() != "" && same(w.openRoot()))
	if !direct && w.settings != nil {
		if s, err := w.settings.get(); err == nil {
			direct = slices.ContainsFunc(s.RecentFolders, same)
		}
	}
	if !direct {
		if w.offeredFiles == nil || !slices.ContainsFunc(w.offeredFiles(), func(f string) bool { return same(filepath.Dir(filepath.Clean(f))) }) {
			return WorkspaceFolder{}, fmt.Errorf("%w: %q", errFolderNotChosen, p)
		}
		if forbiddenWorkspaceRoot(clean) {
			return WorkspaceFolder{}, fmt.Errorf("%w: %q", errFolderForbidden, p)
		}
	}
	folder, err := w.open(clean)
	if err == nil && w.takeOfferedFolder != nil {
		w.takeOfferedFolder(folder.Root)
	}
	return folder, err
}
func forbiddenWorkspaceRoot(root string) bool {
	if root = evalClean(root); root == "" || root == "." || filepath.Dir(root) == root {
		return true
	}
	home, err := os.UserHomeDir()
	return err == nil && (root == filepath.Clean(home) || root == evalClean(home))
}
func (w *Workspace) OpenDroppedFolder(token string) (WorkspaceFolder, error) {
	if folder, ok := w.folderDrops.take(w.now(), token); ok {
		return w.open(folder)
	}
	return WorkspaceFolder{}, errFolderDrop
}
func (w *Workspace) acceptFolderDrop(paths []string) (string, bool) {
	if len(paths) != 1 {
		return "", false
	}
	clean := filepath.Clean(paths[0])
	if info, err := os.Lstat(clean); !filepath.IsAbs(clean) || err != nil || !isRegularDirInfo(info) {
		return "", false
	}
	return w.folderDrops.add(w.now(), clean)
}
func (w *Workspace) swapRoot(next string, requireOpen bool) (string, int, error) {
	w.state.mu.Lock()
	defer w.state.mu.Unlock()
	prev := w.state.root
	if requireOpen && prev == "" {
		return "", 0, errNoWorkspace
	}
	w.state.root, w.state.generation = next, w.state.generation+1
	if prev != "" {
		var keep []string
		if w.openSingleFiles != nil {
			keep = w.openSingleFiles()
		}
		w.hashes.clearUnder(prev, keep)
	}
	return prev, w.state.generation, nil
}
func (w *Workspace) CloseWorkspace() error {
	prev, _, err := w.swapRoot("", true)
	if err == nil && w.settings != nil {
		_ = w.settings.recordRecentFolder(prev)
		_ = w.settings.markWorkspaceClosed()
	}
	return err
}
func (w *Workspace) open(root string) (WorkspaceFolder, error) {
	if !filepath.IsAbs(root) {
		return WorkspaceFolder{}, fmt.Errorf("workspace: folder is not absolute: %q", root)
	}
	resolved, err := filepath.EvalSymlinks(root)
	info, statErr := os.Stat(resolved)
	if err = cmpError(err, statErr); errors.Is(err, fs.ErrNotExist) {
		return WorkspaceFolder{}, errFolderMissing
	} else if err != nil || !info.IsDir() {
		return WorkspaceFolder{}, cmpError(err, fmt.Errorf("workspace: not a folder: %q", root))
	}
	resolved = filepath.Clean(resolved)
	files, err := withOpenRoot(resolved, func(_ string, rootFS *os.Root) ([]string, error) {
		f, _, e := walkMarkdownFiles(rootFS, true, nil)
		return f, e
	})
	if err != nil {
		return WorkspaceFolder{}, err
	}
	_, generation, _ := w.swapRoot(resolved, false)
	if w.settings != nil {
		_ = w.settings.recordRecentFolder(resolved)
		_ = w.settings.clearWorkspaceClosed()
	}
	return WorkspaceFolder{Root: resolved, Files: files, Generation: generation}, nil
}
func (w *Workspace) ListFiles() ([]string, error) {
	return withOpenRoot(w.openRoot(), func(_ string, rootFS *os.Root) ([]string, error) { return listMarkdownFiles(rootFS) })
}
func listMarkdownFiles(root *os.Root) ([]string, error) {
	files, _, err := walkMarkdownFiles(root, false, nil)
	return files, err
}
func walkMarkdownFiles(root *os.Root, cleanTemps bool, stop func() bool) ([]string, bool, error) {
	files, stopped, cutoff := []string{}, false, time.Now().Add(-tempFileCleanupAge)
	err := fs.WalkDir(root.FS(), ".", func(name string, entry fs.DirEntry, walkErr error) error {
		if stop != nil && stop() {
			stopped = true
			return fs.SkipAll
		}
		if walkErr != nil || name == "." {
			return walkErr
		}
		if entry.IsDir() && ignoredFolder(entry.Name()) {
			return fs.SkipDir
		}
		if !entry.IsDir() && entry.Type().IsRegular() {
			if isMarkdownName(entry.Name()) {
				files = append(files, name)
			} else if cleanTemps && isWorkspaceTempName(entry.Name()) {
				if info, err := entry.Info(); err == nil && info.ModTime().Before(cutoff) {
					_ = root.Remove(filepath.FromSlash(name))
				}
			}
		}
		return nil
	})
	if err != nil {
		return nil, false, err
	}
	slices.Sort(files)
	return files, stopped, nil
}
func ignoredFolder(name string) bool {
	return strings.HasPrefix(name, ".") || strings.EqualFold(name, "node_modules")
}
func isMarkdownName(name string) bool { return strings.EqualFold(filepath.Ext(name), ".md") }
func isWorkspaceTempName(name string) bool {
	id, ok := strings.CutPrefix(strings.ToLower(name), tempFilePrefix)
	id, ok2 := strings.CutSuffix(id, tempFileSuffix)
	_, err := hex.DecodeString(id)
	return ok && ok2 && len(id) == 16 && err == nil
}
func (w *Workspace) ReadFile(rel string) (string, error) {
	root, gen := w.state.snapshot()
	return withOpenRoot(root, func(_ string, rootFS *os.Root) (string, error) {
		target, err := resolveExistingFile(root, rel)
		if err != nil {
			return "", err
		}
		if info, err := rootFS.Stat(filepath.FromSlash(target)); err != nil || !info.Mode().IsRegular() {
			return "", cmpError(err, fmt.Errorf("workspace: not a file: %q", rel))
		}
		data, err := rootFS.ReadFile(filepath.FromSlash(target))
		if err == nil {
			w.recordDiskHash(root, gen, rel, target, hashBytesHex(data))
		}
		return string(data), err
	})
}
func (w *Workspace) recordDiskHash(root string, generation int, requested, target, sum string) {
	if w.hashes == nil {
		return
	}
	if generation > 0 {
		w.state.mu.RLock()
		defer w.state.mu.RUnlock()
		if w.state.root != root || w.state.generation != generation {
			return
		}
	}
	targetPath := filepath.Join(root, filepath.FromSlash(target))
	w.hashes.recordHex(targetPath, sum)
	if reqPath := filepath.Join(root, filepath.FromSlash(requested)); reqPath != targetPath {
		w.hashes.recordHex(reqPath, sum)
	}
}
func (w *Workspace) WriteFile(rel, content string, generation int) error {
	return w.runRoot(generation, true, func(root string, rootFS *os.Root) error {
		target, err := resolveExistingFile(root, rel)
		if errors.Is(err, fs.ErrNotExist) {
			cand := filepath.Join(root, filepath.FromSlash(rel))
			dir, dErr := filepath.EvalSymlinks(filepath.Dir(cand))
			if dErr != nil {
				return dErr
			}
			if target = relativeToRoot(root, filepath.Join(dir, filepath.Base(cand))); !withinRoot(root, dir) || target == "" {
				return errPathOutside
			}
			err = validateWorkspaceFile(target)
		}
		if err != nil {
			return err
		}
		var mode fs.FileMode
		if info, err := rootFS.Stat(filepath.FromSlash(target)); err == nil {
			if !info.Mode().IsRegular() {
				return fmt.Errorf("workspace: not a file: %q", rel)
			}
			if info.Mode().Perm()&0o222 == 0 {
				return fmt.Errorf("%w: %q", errReadOnlyFile, rel)
			}
			mode = info.Mode().Perm()
		} else if !errors.Is(err, fs.ErrNotExist) {
			return err
		} else if link, lerr := rootFS.Lstat(filepath.FromSlash(rel)); lerr == nil && link.Mode()&fs.ModeSymlink != 0 {
			return fmt.Errorf("%w: %q", errDanglingLink, rel)
		}
		data := []byte(content)
		digest := sha256.Sum256(data)
		w.writes.recordDigest(target, digest, int64(len(data)))
		if err := writeWorkspaceFileWith(rootFS, target, data, mode, func(r *os.Root, oldName, newName string) error {
			return retryRename(func() error { return r.Rename(oldName, newName) })
		}); err != nil {
			w.writes.forget(target)
			return err
		}
		w.recordDiskHash(root, generation, rel, target, digestHex(digest))
		return nil
	})
}
func resolveExistingPath(root, rel string, validate func(string) error) (string, error) {
	if err := validate(rel); err != nil {
		return "", err
	}
	resolved, err := filepath.EvalSymlinks(filepath.Join(root, filepath.FromSlash(rel)))
	if err != nil {
		return "", err
	}
	if target := relativeToRoot(root, resolved); target != "" {
		return target, validate(target)
	}
	return "", errPathOutside
}
func resolveExistingFile(root, rel string) (string, error) {
	return resolveExistingPath(root, rel, validateWorkspaceFile)
}
func relWithinRoot(root, target string) (string, bool) {
	rel, err := filepath.Rel(root, target)
	return rel, err == nil && !filepath.IsAbs(rel) && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}
func withinRoot(root, target string) bool { _, ok := relWithinRoot(root, target); return ok }
func relativeToRoot(root, target string) string {
	if rel, ok := relWithinRoot(root, target); ok && rel != "." {
		return filepath.ToSlash(rel)
	}
	return ""
}
func validateVisibleWorkspacePath(rel string, allowed func(string) bool, invalidErr error) error {
	if err := validateRelativePath(rel); err != nil {
		return err
	}
	if !allowed(rel) {
		return fmt.Errorf("%w: %q", invalidErr, rel)
	}
	if dir := path.Dir(rel); dir != "." && slices.ContainsFunc(strings.Split(dir, "/"), ignoredFolder) {
		return fmt.Errorf("%w: %q", errIgnoredFolder, rel)
	}
	return nil
}
func validateWorkspaceFile(rel string) error {
	return validateVisibleWorkspacePath(rel, isMarkdownName, errNotMarkdown)
}
func validateRelativePath(rel string) error {
	if rel == "" || rel == "." || strings.ContainsAny(rel, `\:`) || path.IsAbs(rel) || filepath.IsAbs(rel) || !fs.ValidPath(rel) || !filepath.IsLocal(filepath.FromSlash(rel)) {
		return fmt.Errorf("workspace: invalid path: %q", rel)
	}
	return nil
}
func (c *closeCoordinator) finishToken(token int) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.closing || c.token != token {
		return false
	}
	c.closing, c.token = false, c.token+1
	return true
}
func (w *Workspace) requestClose(win *mygo.Window) bool {
	c := w.close
	c.mu.Lock()
	if c.closing {
		c.mu.Unlock()
		return true
	}
	c.closing, c.token = true, c.token+1
	token := c.token
	c.mu.Unlock()
	if c.emit(win, token) != nil {
		c.finishToken(token)
		return false
	}
	c.after(c.timeout, func() {
		if c.finishToken(token) {
			c.destroy(win)
		}
	})
	return true
}
func (w *Workspace) FinishClose(ctx context.Context, token int, saved bool) {
	w.finishClose(mygo.CallerWindow(ctx), token, saved)
}
func (w *Workspace) finishClose(win *mygo.Window, token int, saved bool) {
	if c := w.close; c.finishToken(token) {
		if saved {
			c.destroy(win)
		} else if discard, err := c.confirm(win); err == nil && discard {
			c.destroy(win)
		}
	}
}
