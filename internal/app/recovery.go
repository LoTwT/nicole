package app

import (
	"bytes"
	"cmp"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	recoveryDirName, maxRecoveryFileBytes                         = "recovery", 8 << 20
	recoveryKindWorkspace, recoveryKindSingle                     = "workspace", "single"
	recoveryStateSame, recoveryStateChanged, recoveryStateMissing = "same", "changed", "missing"
)

var (
	errRecoveryGeneration, errRecoveryNotAllowed = errors.New("recovery: the workspace changed"), errors.New("recovery: the path is not authorized")
	errRecoveryTooLarge, errRecoveryFolderFull   = errors.New("recovery: the copy is too large"), errors.New("recovery: the recovery folder is full")
	errRecoveryInvalidID, errRecoveryNotSingle   = errors.New("recovery: invalid copy id"), errors.New("recovery: not a single-file copy")
	errRecoveryUnrestorable, errRecoveryConsumed = errors.New("recovery: the file cannot be restored"), errors.New("recovery: the copy was already restored")
	errInvalidRecoveryEntry                      = errors.New("recovery: invalid copy")
)

type diskHashes struct {
	mu     sync.Mutex
	hashes map[string]string
}

func newDiskHashes() *diskHashes             { return &diskHashes{hashes: map[string]string{}} }
func digestHex(sum [sha256.Size]byte) string { return hex.EncodeToString(sum[:]) }
func hashBytesHex(data []byte) string        { return digestHex(sha256.Sum256(data)) }
func (h *diskHashes) withKey(abs string, fn func(string)) {
	if h != nil && abs != "" {
		h.mu.Lock()
		fn(filepath.Clean(abs))
		h.mu.Unlock()
	}
}
func (h *diskHashes) recordHex(abs, sum string) { h.withKey(abs, func(k string) { h.hashes[k] = sum }) }
func (h *diskHashes) forget(abs string)         { h.withKey(abs, func(k string) { delete(h.hashes, k) }) }
func (h *diskHashes) lookup(abs string) (string, bool) {
	if h == nil || abs == "" {
		return "", false
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	v, ok := h.hashes[filepath.Clean(abs)]
	return v, ok
}
func (h *diskHashes) clearUnder(root string, keep []string) {
	if h != nil && root != "" {
		protected := make(map[string]bool, len(keep))
		for _, p := range keep {
			protected[filepath.Clean(p)] = true
		}
		h.mu.Lock()
		maps.DeleteFunc(h.hashes, func(c, _ string) bool { return withinRoot(root, c) && !protected[c] })
		h.mu.Unlock()
	}
}

type RecoveryCopy struct {
	Kind                string `json:"kind"`
	Root                string `json:"root"`
	Path                string `json:"path"`
	LineEnding          string `json:"lineEnding"`
	Text                string `json:"text"`
	BaselineUnconfirmed bool   `json:"baselineUnconfirmed,omitempty"`
}
type RecoveryItem struct {
	ID         string `json:"id"`
	Kind       string `json:"kind"`
	Root       string `json:"root"`
	Path       string `json:"path"`
	Name       string `json:"name"`
	SavedAt    string `json:"savedAt"`
	LineEnding string `json:"lineEnding"`
	Text       string `json:"text"`
	DiskText   string `json:"diskText"`
	DiskState  string `json:"diskState"`
	Restorable bool   `json:"restorable"`
	Reason     string `json:"reason,omitempty"`
}
type RecoveryListing struct {
	Items        []RecoveryItem `json:"items"`
	OtherFolders int            `json:"otherFolders"`
}
type storedRecovery struct {
	Version    int    `json:"version"`
	Kind       string `json:"kind"`
	Root       string `json:"root"`
	Path       string `json:"path"`
	SavedAt    string `json:"savedAt"`
	DiskHash   string `json:"diskHash"`
	LineEnding string `json:"lineEnding"`
	Text       string `json:"text"`
}
type Recovery struct {
	store       *recoveryStore
	singleFiles *SingleFileService
	hashes      *diskHashes
	currentRoot func() string
	generation  func() int
	consumedMu  sync.Mutex
	consumed    map[string]bool
}

func NewRecovery(store *recoveryStore, singleFiles *SingleFileService, hashes *diskHashes) *Recovery {
	return &Recovery{store: store, singleFiles: singleFiles, hashes: hashes, consumed: map[string]bool{}}
}
func (r *Recovery) useWorkspace(root func() string, gen func() int) {
	r.currentRoot, r.generation = root, gen
}
func (r *Recovery) currentWorkspaceRoot() string {
	if r.currentRoot != nil {
		if root := r.currentRoot(); root != "" {
			return filepath.Clean(root)
		}
	}
	return ""
}
func (r *Recovery) requireGeneration(gen int) error {
	cur := 0
	if r.generation != nil {
		cur = r.generation()
	}
	if gen != cur {
		return fmt.Errorf("%w: %d is not %d", errRecoveryGeneration, gen, cur)
	}
	return nil
}
func validRecoveryLineEnding(v string) bool { return v == "\n" || v == "\r\n" || v == "\r" }
func validRecoveryID(id string) bool {
	_, err := hex.DecodeString(id)
	return len(id) == 16 && err == nil
}
func recoveryID(kind, root, p string) string {
	sum := sha256.Sum256([]byte(kind + "\x00" + root + "\x00" + p))
	return hex.EncodeToString(sum[:8])
}
func encodeRecoveryEntry(entry storedRecovery) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	err := enc.Encode(entry)
	return buf.Bytes(), err
}

func (r *Recovery) Save(copy RecoveryCopy, generation int) (string, error) {
	if !validRecoveryLineEnding(copy.LineEnding) {
		return "", fmt.Errorf("%w: line ending %q", errInvalidRecoveryEntry, copy.LineEnding)
	}
	entry, lookupPath := storedRecovery{Version: 1, Kind: copy.Kind, LineEnding: copy.LineEnding, Text: normalizeNewlines(copy.Text), SavedAt: time.Now().UTC().Format(time.RFC3339Nano)}, ""
	switch copy.Kind {
	case recoveryKindWorkspace:
		if err := r.requireGeneration(generation); err != nil {
			return "", err
		}
		root := r.currentWorkspaceRoot()
		if root == "" || filepath.Clean(copy.Root) != root || validateWorkspaceFile(copy.Path) != nil {
			return "", fmt.Errorf("%w: %q", errRecoveryNotAllowed, copy.Path)
		}
		entry.Root, entry.Path = root, path.Clean(copy.Path)
		lookupPath = filepath.Join(root, filepath.FromSlash(entry.Path))
	case recoveryKindSingle:
		var granted string
		var err error
		if r.singleFiles != nil {
			granted, _, err = r.singleFiles.grantedPathWithEpoch(copy.Path)
		}
		if r.singleFiles == nil || err != nil || !isMarkdownName(granted) {
			return "", fmt.Errorf("%w: %q", errRecoveryNotAllowed, copy.Path)
		}
		entry.Path, lookupPath = granted, granted
	default:
		return "", fmt.Errorf("%w: kind %q", errInvalidRecoveryEntry, copy.Kind)
	}
	id := recoveryID(entry.Kind, entry.Root, entry.Path)
	if !copy.BaselineUnconfirmed {
		if entry.DiskHash, _ = r.hashes.lookup(lookupPath); entry.DiskHash == "" {
			if prev, err := r.store.get(id); err == nil {
				entry.DiskHash = prev.DiskHash
			}
		}
	}
	data, err := encodeRecoveryEntry(entry)
	if err != nil {
		return "", err
	}
	return id, r.store.save(id, data)
}
func (r *Recovery) Delete(id string, gen int) error { return r.Discard([]string{id}, gen) }
func (r *Recovery) Discard(ids []string, generation int) error {
	seen, allowed := make(map[string]bool, len(ids)), make([]string, 0, len(ids))
	for _, id := range ids {
		if seen[id] {
			continue
		}
		if seen[id] = true; !validRecoveryID(id) {
			return fmt.Errorf("%w: %q", errRecoveryInvalidID, id)
		}
		entry, err := r.store.get(id)
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		if entry.Kind == recoveryKindWorkspace {
			if err := r.requireGeneration(generation); err != nil {
				return err
			}
			if entry.Root != r.currentWorkspaceRoot() {
				return fmt.Errorf("%w: %q is not the open workspace", errRecoveryNotAllowed, entry.Root)
			}
		}
		allowed = append(allowed, id)
	}
	for _, id := range allowed {
		if err := r.store.remove(id); err != nil {
			return err
		}
	}
	return nil
}
func recoveryDiskState(entry storedRecovery, diskText string) string {
	if entry.DiskHash != "" && hashBytesHex([]byte(diskText)) == entry.DiskHash {
		return recoveryStateSame
	}
	return recoveryStateChanged
}
func (r *Recovery) List(generation int) (RecoveryListing, error) {
	root := r.currentWorkspaceRoot()
	if root != "" {
		if err := r.requireGeneration(generation); err != nil {
			return RecoveryListing{}, err
		}
	}
	entries, err := r.store.list()
	if err != nil {
		return RecoveryListing{}, err
	}
	listing, otherRoots := RecoveryListing{Items: []RecoveryItem{}}, map[string]bool{}
	for _, entry := range entries {
		if entry.Kind == recoveryKindWorkspace && (root == "" || entry.Root != root) {
			otherRoots[entry.Root] = true
			continue
		}
		item := RecoveryItem{ID: recoveryID(entry.Kind, entry.Root, entry.Path), Kind: entry.Kind, Root: entry.Root, Path: entry.Path, SavedAt: entry.SavedAt, LineEnding: entry.LineEnding, Text: entry.Text, Restorable: true}
		if entry.Kind == recoveryKindWorkspace {
			item.Name = path.Base(entry.Path)
			item.DiskText, item.DiskState, item.Restorable, item.Reason = r.workspaceDiskState(entry, root)
		} else {
			item.Name = filepath.Base(entry.Path)
			if exists, err := checkRestorableSinglePath(entry.Path); err != nil {
				item.DiskState, item.Restorable, item.Reason = recoveryStateChanged, false, "路径已不可用"
			} else if !exists {
				item.DiskState = recoveryStateMissing
			} else if data, err := readVerifiedLocalFile(filepath.Clean(entry.Path), maxRecoveryFileBytes, true, errRecoveryUnrestorable); err != nil {
				item.DiskState, item.Restorable, item.Reason = recoveryStateChanged, false, "无法读取文件"
			} else {
				item.DiskText, item.DiskState = string(data), recoveryDiskState(entry, string(data))
			}
		}
		listing.Items = append(listing.Items, item)
	}
	listing.OtherFolders = len(otherRoots)
	slices.SortStableFunc(listing.Items, func(a, b RecoveryItem) int {
		return cmp.Or(cmp.Compare(b.SavedAt, a.SavedAt), cmp.Compare(a.Path, b.Path))
	})
	return listing, nil
}
func (r *Recovery) workspaceDiskState(entry storedRecovery, root string) (string, string, bool, string) {
	failState := func(reason string) (string, string, bool, string) { return "", recoveryStateChanged, false, reason }
	if validateWorkspaceFile(entry.Path) != nil {
		return failState("路径已不可用")
	}
	rootFS, err := os.OpenRoot(root)
	if err != nil {
		return failState("无法读取文件夹")
	}
	defer rootFS.Close()
	target, err := resolveExistingFile(root, entry.Path)
	if err != nil {
		if linfo, lerr := os.Lstat(filepath.Join(root, filepath.FromSlash(entry.Path))); (lerr == nil && linfo.Mode()&fs.ModeSymlink != 0) ||
			errors.Is(err, errPathOutside) || errors.Is(err, errIgnoredFolder) || errors.Is(err, errNotMarkdown) {
			return failState("符号链接无法读取")
		}
		if errors.Is(err, fs.ErrNotExist) {
			for dir := path.Dir(entry.Path); dir != "." && dir != "" && dir != "/"; dir = path.Dir(dir) {
				cand := filepath.Join(root, filepath.FromSlash(dir))
				if res, e := filepath.EvalSymlinks(cand); e == nil {
					info, sErr := os.Stat(res)
					if rel := relativeToRoot(root, res); sErr != nil || !info.IsDir() || rel == "" || (rel != "." && validateWorkspaceFile(path.Join(rel, "x.md")) != nil) {
						return failState("路径已不可用")
					}
					return "", recoveryStateMissing, true, ""
				} else if info, lerr := os.Lstat(cand); !errors.Is(e, fs.ErrNotExist) || (lerr == nil && info.Mode()&fs.ModeSymlink != 0) {
					return failState("路径已不可用")
				}
			}
			return "", recoveryStateMissing, true, ""
		}
		return failState("无法读取文件")
	}
	data, _, err := readVerifiedRegularFile(rootFS, target, maxRecoveryFileBytes, nil)
	if err == nil {
		return string(data), recoveryDiskState(entry, string(data)), true, ""
	} else if errors.Is(err, errFileReadLimit) {
		return failState("文件过大")
	} else if errors.Is(err, errVerifiedNotRegular) {
		return failState("不是普通文件")
	}
	return failState("无法读取文件")
}
func checkRestorableSinglePath(value string) (bool, error) {
	clean := filepath.Clean(value)
	if !filepath.IsAbs(clean) || !isMarkdownName(clean) {
		return false, fmt.Errorf("%w: %q", errRecoveryUnrestorable, value)
	}
	for cur, wantDir := clean, false; ; cur, wantDir = filepath.Dir(cur), true {
		if info, err := os.Lstat(cur); err == nil {
			resolved, rErr := filepath.EvalSymlinks(cur)
			if (wantDir && !isRegularDirInfo(info)) || (!wantDir && !isRegularFileInfo(info)) || rErr != nil || filepath.Clean(resolved) != cur {
				return false, fmt.Errorf("%w: %q", errRecoveryUnrestorable, cur)
			}
			return !wantDir, nil
		} else if !errors.Is(err, fs.ErrNotExist) || filepath.Dir(cur) == cur {
			return false, fmt.Errorf("%w: %v", errRecoveryUnrestorable, err)
		}
	}
}
func (r *Recovery) RestoreSingleFile(id string) (SingleFile, error) {
	if !validRecoveryID(id) {
		return SingleFile{}, fmt.Errorf("%w: %q", errRecoveryInvalidID, id)
	}
	r.consumedMu.Lock()
	defer r.consumedMu.Unlock()
	if r.consumed[id] {
		return SingleFile{}, fmt.Errorf("%w: %q", errRecoveryConsumed, id)
	}
	entry, err := r.store.get(id)
	if err != nil || entry.Kind != recoveryKindSingle {
		return SingleFile{}, cmpError(err, fmt.Errorf("%w: %q", errRecoveryNotSingle, id))
	}
	clean := filepath.Clean(entry.Path)
	if _, err := checkRestorableSinglePath(clean); err != nil || r.singleFiles == nil {
		return SingleFile{}, cmpError(err, fmt.Errorf("%w: single-file service unavailable", errRecoveryNotAllowed))
	}
	r.singleFiles.grantRecovered(clean)
	r.consumed[id] = true
	return SingleFile{Path: clean, Name: filepath.Base(clean)}, nil
}

type recoveryStore struct {
	mu                sync.Mutex
	dir               string
	maxFile, maxTotal int
}

func newRecoveryStoreIn(dir string) *recoveryStore {
	return &recoveryStore{dir: dir, maxFile: maxRecoveryFileBytes, maxTotal: 64 << 20}
}
func (s *recoveryStore) filePath(id string) string { return filepath.Join(s.dir, id+".json") }
func (s *recoveryStore) pruneCorruptLocked()       { pruneCorruptBackups(s.dir, "") }
func (s *recoveryStore) get(id string) (storedRecovery, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.readLocked(id)
}
func (s *recoveryStore) remove(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := os.Remove(s.filePath(id)); !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}
func (s *recoveryStore) save(id string, data []byte) error {
	if len(data) > s.maxFile {
		return fmt.Errorf("%w: %d bytes", errRecoveryTooLarge, len(data))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := os.MkdirAll(s.dir, 0o755); err != nil {
		return err
	}
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		return err
	}
	target, total := filepath.Clean(s.filePath(id)), int64(0)
	for _, entry := range entries {
		if !entry.IsDir() && !strings.Contains(entry.Name(), corruptBackupMarker) && filepath.Clean(filepath.Join(s.dir, entry.Name())) != target {
			if info, err := entry.Info(); err == nil {
				total += info.Size()
			}
		}
	}
	if total+int64(len(data)) > int64(s.maxTotal) {
		return fmt.Errorf("%w: %d bytes", errRecoveryFolderFull, total+int64(len(data)))
	}
	return writeFileAtomicAbs(target, data)
}
func (s *recoveryStore) readLocked(id string) (storedRecovery, error) {
	filePath := s.filePath(id)
	info, err := os.Lstat(filePath)
	if err != nil || info.IsDir() {
		return storedRecovery{}, cmpError(err, fmt.Errorf("%w: %s is a folder", errInvalidRecoveryEntry, filePath))
	}
	if !info.Mode().IsRegular() || info.Size() > int64(s.maxFile) {
		return storedRecovery{}, cmpError(backupAndPruneCorruptFile(filePath, ""), fs.ErrNotExist)
	}
	data, err := os.ReadFile(filePath)
	if err != nil {
		return storedRecovery{}, err
	}
	var entry storedRecovery
	if err = json.Unmarshal(data, &entry); err == nil {
		_, parseErr := time.Parse(time.RFC3339Nano, entry.SavedAt)
		if !(entry.Version == 1 && validRecoveryLineEnding(entry.LineEnding) && parseErr == nil &&
			((entry.Kind == recoveryKindWorkspace && entry.Root != "" && filepath.IsAbs(entry.Root) && validateWorkspaceFile(entry.Path) == nil) ||
				(entry.Kind == recoveryKindSingle && entry.Root == "" && filepath.IsAbs(entry.Path) && isMarkdownName(entry.Path)))) {
			err = errInvalidRecoveryEntry
		}
	}
	if err != nil || recoveryID(entry.Kind, entry.Root, entry.Path) != id {
		if bErr := backupAndPruneCorruptFile(filePath, ""); bErr != nil {
			return storedRecovery{}, fmt.Errorf("recovery: corrupt %s: %v (backup failed: %v)", filePath, err, bErr)
		}
		return storedRecovery{}, fs.ErrNotExist
	}
	entry.Text = normalizeNewlines(entry.Text)
	return entry, nil
}
func (s *recoveryStore) list() ([]storedRecovery, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	entries, err := os.ReadDir(s.dir)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return nil, err
	}
	copies := make([]storedRecovery, 0, len(entries))
	for _, item := range entries {
		if !item.IsDir() && !strings.Contains(item.Name(), corruptBackupMarker) {
			if id, ok := strings.CutSuffix(item.Name(), ".json"); !ok || !validRecoveryID(id) {
				_ = backupAndPruneCorruptFile(filepath.Join(s.dir, item.Name()), "")
			} else if copy, err := s.readLocked(id); err == nil {
				copies = append(copies, copy)
			} else if !errors.Is(err, fs.ErrNotExist) {
				return nil, err
			}
		}
	}
	return copies, nil
}
