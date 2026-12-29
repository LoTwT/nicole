package app

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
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
)

const (
	recoveryDirName = "recovery"

	recoveryVersion = 1

	maxRecoveryFileBytes  = 8 << 20
	maxRecoveryTotalBytes = 64 << 20
	maxCorruptBackups     = 20

	recoveryKindWorkspace = "workspace"
	recoveryKindSingle    = "single"

	recoveryStateSame    = "same"
	recoveryStateChanged = "changed"
	recoveryStateMissing = "missing"

	recoveryLineEndingLF   = "\n"
	recoveryLineEndingCRLF = "\r\n"
	recoveryLineEndingCR   = "\r"
)

var (
	errRecoveryGeneration   = errors.New("recovery: the workspace changed")
	errRecoveryNotAllowed   = errors.New("recovery: the path is not authorized")
	errRecoveryTooLarge     = errors.New("recovery: the copy is too large")
	errRecoveryFolderFull   = errors.New("recovery: the recovery folder is full")
	errRecoveryInvalidID    = errors.New("recovery: invalid copy id")
	errRecoveryNotSingle    = errors.New("recovery: not a single-file copy")
	errRecoveryUnrestorable = errors.New("recovery: the file cannot be restored")
	errRecoveryConsumed     = errors.New("recovery: the copy was already restored")
	errInvalidRecoveryEntry = errors.New("recovery: invalid copy")
)

type diskHashes struct {
	mu     sync.Mutex
	hashes map[string]string
}

func newDiskHashes() *diskHashes {
	return &diskHashes{hashes: map[string]string{}}
}

func hashBytesHex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func (h *diskHashes) record(absolute string, data []byte) {
	if h == nil || absolute == "" {
		return
	}
	h.recordHex(absolute, hashBytesHex(data))
}

func (h *diskHashes) recordHex(absolute, sum string) {
	if h == nil || absolute == "" {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	h.hashes[filepath.Clean(absolute)] = sum
}

func (h *diskHashes) lookup(absolute string) (string, bool) {
	if h == nil || absolute == "" {
		return "", false
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	value, ok := h.hashes[filepath.Clean(absolute)]
	return value, ok
}

func (h *diskHashes) forget(absolute string) {
	if h == nil || absolute == "" {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	delete(h.hashes, filepath.Clean(absolute))
}

func (h *diskHashes) clearUnder(root string, keep []string) {
	if h == nil || root == "" {
		return
	}
	protected := make(map[string]bool, len(keep))
	for _, path := range keep {
		protected[filepath.Clean(path)] = true
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	for candidate := range h.hashes {
		if withinRoot(root, candidate) && !protected[candidate] {
			delete(h.hashes, candidate)
		}
	}
}

type RecoveryCopy struct {
	Kind       string `json:"kind"`
	Root       string `json:"root"`
	Path       string `json:"path"`
	LineEnding string `json:"lineEnding"`
	Text       string `json:"text"`

	BaselineUnconfirmed bool `json:"baselineUnconfirmed,omitempty"`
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

	consumedMu sync.Mutex
	consumed   map[string]bool
}

func NewRecovery(store *recoveryStore, singleFiles *SingleFileService, hashes *diskHashes) *Recovery {
	return &Recovery{
		store:       store,
		singleFiles: singleFiles,
		hashes:      hashes,
		consumed:    map[string]bool{},
	}
}

func (r *Recovery) useWorkspace(root func() string, generation func() int) {
	r.currentRoot = root
	r.generation = generation
}

func (r *Recovery) currentGeneration() int {
	if r.generation == nil {
		return 0
	}
	return r.generation()
}

func (r *Recovery) currentWorkspaceRoot() string {
	if r.currentRoot == nil {
		return ""
	}
	root := r.currentRoot()
	if root == "" {
		return ""
	}
	return filepath.Clean(root)
}

func (r *Recovery) requireGeneration(generation int) error {
	if generation != r.currentGeneration() {
		return fmt.Errorf("%w: %d is not %d", errRecoveryGeneration, generation, r.currentGeneration())
	}
	return nil
}

func (r *Recovery) Save(copy RecoveryCopy, generation int) (string, error) {
	entry, err := r.authorizeCopy(copy, generation)
	if err != nil {
		return "", err
	}
	id := recoveryID(entry.Kind, entry.Root, entry.Path)
	if copy.BaselineUnconfirmed {
		entry.DiskHash = ""
	} else if entry.DiskHash == "" {

		if previous, err := r.store.get(id); err == nil && previous.DiskHash != "" {
			entry.DiskHash = previous.DiskHash
		}
	}
	data, err := encodeRecoveryEntry(entry)
	if err != nil {
		return "", err
	}
	if err := r.store.save(id, data); err != nil {
		return "", err
	}
	return id, nil
}

func encodeRecoveryEntry(entry storedRecovery) ([]byte, error) {
	var buffer bytes.Buffer
	encoder := json.NewEncoder(&buffer)
	encoder.SetEscapeHTML(false)
	encoder.SetIndent("", "  ")
	if err := encoder.Encode(entry); err != nil {
		return nil, err
	}
	return buffer.Bytes(), nil
}

func (r *Recovery) authorizeCopy(copy RecoveryCopy, generation int) (storedRecovery, error) {
	entry := storedRecovery{
		Version:    recoveryVersion,
		Kind:       copy.Kind,
		LineEnding: copy.LineEnding,
		Text:       normalizeNewlines(copy.Text),
		SavedAt:    time.Now().UTC().Format(time.RFC3339Nano),
	}
	if !validRecoveryLineEnding(entry.LineEnding) {
		return storedRecovery{}, fmt.Errorf("%w: line ending %q", errInvalidRecoveryEntry, copy.LineEnding)
	}

	switch copy.Kind {
	case recoveryKindWorkspace:
		if err := r.requireGeneration(generation); err != nil {
			return storedRecovery{}, err
		}
		root := r.currentWorkspaceRoot()
		if root == "" {
			return storedRecovery{}, fmt.Errorf("%w: no workspace is open", errRecoveryNotAllowed)
		}
		if filepath.Clean(copy.Root) != root {
			return storedRecovery{}, fmt.Errorf("%w: %q is not the open workspace", errRecoveryNotAllowed, copy.Root)
		}
		if err := validateWorkspaceFile(copy.Path); err != nil {
			return storedRecovery{}, fmt.Errorf("%w: %v", errRecoveryNotAllowed, err)
		}
		entry.Root = root
		entry.Path = path.Clean(copy.Path)
		if hash, ok := r.hashes.lookup(filepath.Join(root, filepath.FromSlash(entry.Path))); ok {
			entry.DiskHash = hash
		}
	case recoveryKindSingle:
		if r.singleFiles == nil {
			return storedRecovery{}, fmt.Errorf("%w: single-file service unavailable", errRecoveryNotAllowed)
		}
		granted, err := r.singleFiles.grantedPath(copy.Path)
		if err != nil {
			return storedRecovery{}, fmt.Errorf("%w: %v", errRecoveryNotAllowed, err)
		}
		if !isMarkdownName(granted) {
			return storedRecovery{}, fmt.Errorf("%w: not a Markdown file", errRecoveryNotAllowed)
		}
		entry.Kind = recoveryKindSingle
		entry.Root = ""
		entry.Path = granted
		if hash, ok := r.hashes.lookup(granted); ok {
			entry.DiskHash = hash
		}
	default:
		return storedRecovery{}, fmt.Errorf("%w: kind %q", errInvalidRecoveryEntry, copy.Kind)
	}
	return entry, nil
}

func (r *Recovery) Delete(id string, generation int) error {
	if !validRecoveryID(id) {
		return fmt.Errorf("%w: %q", errRecoveryInvalidID, id)
	}
	entry, err := r.store.get(id)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		return err
	}
	if err := r.allowDelete(entry, generation); err != nil {
		return err
	}
	return r.store.remove(id)
}

func (r *Recovery) Discard(ids []string, generation int) error {
	seen := map[string]bool{}
	allowed := make([]string, 0, len(ids))
	for _, id := range ids {
		if !validRecoveryID(id) {
			return fmt.Errorf("%w: %q", errRecoveryInvalidID, id)
		}
		if seen[id] {
			continue
		}
		seen[id] = true
		entry, err := r.store.get(id)
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		if err := r.allowDelete(entry, generation); err != nil {
			return err
		}
		allowed = append(allowed, id)
	}
	for _, id := range allowed {
		if err := r.store.remove(id); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
	}
	return nil
}

func (r *Recovery) allowDelete(entry storedRecovery, generation int) error {
	if entry.Kind == recoveryKindWorkspace {
		if err := r.requireGeneration(generation); err != nil {
			return err
		}
		if entry.Root != r.currentWorkspaceRoot() {
			return fmt.Errorf("%w: %q is not the open workspace", errRecoveryNotAllowed, entry.Root)
		}
	}
	return nil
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

	listing := RecoveryListing{Items: []RecoveryItem{}}
	otherRoots := map[string]bool{}
	for _, entry := range entries {
		switch entry.Kind {
		case recoveryKindWorkspace:
			if root == "" || entry.Root != root {
				otherRoots[entry.Root] = true
				continue
			}
		case recoveryKindSingle:

		}
		item := r.itemFor(entry, root)
		listing.Items = append(listing.Items, item)
	}
	listing.OtherFolders = len(otherRoots)
	sort.SliceStable(listing.Items, func(i, j int) bool {
		if listing.Items[i].SavedAt != listing.Items[j].SavedAt {
			return listing.Items[i].SavedAt > listing.Items[j].SavedAt
		}
		return listing.Items[i].Path < listing.Items[j].Path
	})
	return listing, nil
}

func (r *Recovery) itemFor(entry storedRecovery, root string) RecoveryItem {
	item := RecoveryItem{
		ID:         recoveryID(entry.Kind, entry.Root, entry.Path),
		Kind:       entry.Kind,
		Root:       entry.Root,
		Path:       entry.Path,
		SavedAt:    entry.SavedAt,
		LineEnding: entry.LineEnding,
		Text:       entry.Text,
		Restorable: true,
	}
	if entry.Kind == recoveryKindWorkspace {
		item.Name = path.Base(entry.Path)
		item.DiskText, item.DiskState, item.Restorable, item.Reason = r.workspaceDiskState(entry, root)
		return item
	}
	item.Name = filepath.Base(entry.Path)
	item.DiskText, item.DiskState, item.Restorable, item.Reason = r.singleDiskState(entry)
	return item
}

func recoveryDiskState(entry storedRecovery, diskText string) string {
	if entry.DiskHash == "" {
		return recoveryStateChanged
	}
	sum := sha256.Sum256([]byte(diskText))
	if hex.EncodeToString(sum[:]) != entry.DiskHash {
		return recoveryStateChanged
	}
	return recoveryStateSame
}

func hasUnsafeWorkspaceAncestor(root, rel string) bool {
	dir := path.Dir(rel)
	for dir != "." && dir != "" && dir != "/" {
		candidate := filepath.Join(root, filepath.FromSlash(dir))
		resolved, err := filepath.EvalSymlinks(candidate)
		if err == nil {
			if info, statErr := os.Stat(resolved); statErr != nil || !info.IsDir() {
				return true
			}
			resolvedRel := relativeToRoot(root, resolved)
			if resolvedRel == "" {
				return true
			}
			if resolvedRel != "." {
				if err := validateWorkspaceFile(path.Join(resolvedRel, "x.md")); err != nil {
					return true
				}
			}
			return false
		}
		if !errors.Is(err, fs.ErrNotExist) {
			return true
		}
		if info, lerr := os.Lstat(candidate); lerr == nil && info.Mode()&fs.ModeSymlink != 0 {
			return true
		}
		dir = path.Dir(dir)
	}
	return false
}

func (r *Recovery) workspaceDiskState(entry storedRecovery, root string) (string, string, bool, string) {
	if err := validateWorkspaceFile(entry.Path); err != nil {
		return "", recoveryStateChanged, false, "路径已不可用"
	}
	rootFS, err := os.OpenRoot(root)
	if err != nil {
		return "", recoveryStateChanged, false, "无法读取文件夹"
	}
	defer rootFS.Close()

	candidate := filepath.Join(root, filepath.FromSlash(entry.Path))
	target, err := resolveExistingFile(root, entry.Path)
	if err != nil {
		if linfo, lerr := os.Lstat(candidate); lerr == nil && linfo.Mode()&fs.ModeSymlink != 0 {
			return "", recoveryStateChanged, false, "符号链接无法读取"
		}
		if errors.Is(err, fs.ErrNotExist) {
			if hasUnsafeWorkspaceAncestor(root, entry.Path) {
				return "", recoveryStateChanged, false, "路径已不可用"
			}
			return "", recoveryStateMissing, true, ""
		}
		if errors.Is(err, errPathOutside) || errors.Is(err, errIgnoredFolder) || errors.Is(err, errNotMarkdown) {
			return "", recoveryStateChanged, false, "符号链接无法读取"
		}
		return "", recoveryStateChanged, false, "无法读取文件"
	}

	data, _, err := readVerifiedRegularFile(rootFS, target, maxRecoveryFileBytes, nil)
	if err != nil {
		switch {
		case errors.Is(err, errFileReadLimit):
			return "", recoveryStateChanged, false, "文件过大"
		case errors.Is(err, errVerifiedNotRegular):
			return "", recoveryStateChanged, false, "不是普通文件"
		default:
			return "", recoveryStateChanged, false, "无法读取文件"
		}
	}
	text := string(data)
	return text, recoveryDiskState(entry, text), true, ""
}

func (r *Recovery) singleDiskState(entry storedRecovery) (string, string, bool, string) {
	exists, err := checkRestorableSinglePath(entry.Path)
	if err != nil {
		return "", recoveryStateChanged, false, "路径已不可用"
	}
	if !exists {
		return "", recoveryStateMissing, true, ""
	}
	data, err := readVerifiedLocalFile(filepath.Clean(entry.Path), maxRecoveryFileBytes, true, errRecoveryUnrestorable)
	if err != nil {
		return "", recoveryStateChanged, false, "无法读取文件"
	}
	return string(data), recoveryDiskState(entry, string(data)), true, ""
}

func checkRestorableSinglePath(value string) (bool, error) {
	clean := filepath.Clean(value)
	if !filepath.IsAbs(clean) || !isMarkdownName(clean) {
		return false, fmt.Errorf("%w: %q", errRecoveryUnrestorable, value)
	}
	info, err := os.Lstat(clean)
	if errors.Is(err, fs.ErrNotExist) {
		if err := checkRestorableSingleAncestor(filepath.Dir(clean)); err != nil {
			return false, err
		}
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("%w: %v", errRecoveryUnrestorable, err)
	}
	if info.Mode()&fs.ModeSymlink != 0 {
		return false, fmt.Errorf("%w: %q is a symbolic link", errRecoveryUnrestorable, clean)
	}
	if !info.Mode().IsRegular() {
		return false, fmt.Errorf("%w: %q is not a regular file", errRecoveryUnrestorable, clean)
	}
	resolved, err := filepath.EvalSymlinks(clean)
	if err != nil || filepath.Clean(resolved) != clean {
		return false, fmt.Errorf("%w: %q changed location", errRecoveryUnrestorable, clean)
	}
	return true, nil
}

func checkRestorableSingleAncestor(dir string) error {
	ancestor := filepath.Clean(dir)
	for {
		info, err := os.Lstat(ancestor)
		if errors.Is(err, fs.ErrNotExist) {
			parent := filepath.Dir(ancestor)
			if parent == ancestor {
				return fmt.Errorf("%w: %q has no existing parent", errRecoveryUnrestorable, dir)
			}
			ancestor = parent
			continue
		}
		if err != nil {
			return fmt.Errorf("%w: %v", errRecoveryUnrestorable, err)
		}
		if info.Mode()&fs.ModeSymlink != 0 || !info.IsDir() {
			return fmt.Errorf("%w: %q changed location", errRecoveryUnrestorable, dir)
		}
		resolved, err := filepath.EvalSymlinks(ancestor)
		if err != nil || filepath.Clean(resolved) != ancestor {
			return fmt.Errorf("%w: %q changed location", errRecoveryUnrestorable, dir)
		}
		return nil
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
	if err != nil {
		return SingleFile{}, err
	}
	if entry.Kind != recoveryKindSingle {
		return SingleFile{}, fmt.Errorf("%w: %q", errRecoveryNotSingle, id)
	}
	clean := filepath.Clean(entry.Path)
	if _, err := checkRestorableSinglePath(clean); err != nil {
		return SingleFile{}, err
	}
	if r.singleFiles == nil {
		return SingleFile{}, fmt.Errorf("%w: single-file service unavailable", errRecoveryNotAllowed)
	}
	r.singleFiles.grantRecovered(clean)
	r.consumed[id] = true
	return SingleFile{Path: clean, Name: filepath.Base(clean)}, nil
}

func validRecoveryLineEnding(value string) bool {
	return value == recoveryLineEndingLF || value == recoveryLineEndingCRLF || value == recoveryLineEndingCR
}

func validRecoveryID(id string) bool {
	if len(id) != 16 {
		return false
	}
	_, err := hex.DecodeString(id)
	return err == nil
}

func recoveryID(kind, root, path string) string {
	sum := sha256.Sum256([]byte(kind + "\x00" + root + "\x00" + path))
	return hex.EncodeToString(sum[:])[:16]
}

type recoveryStore struct {
	mu       sync.Mutex
	dir      string
	maxFile  int
	maxTotal int
}

func startupRecoveryStore() (*recoveryStore, error) {
	dir, err := startupUserDataPath(recoveryDirName)
	if err != nil {
		return nil, err
	}
	return newRecoveryStoreIn(dir), nil
}

func newRecoveryStoreIn(dir string) *recoveryStore {
	return &recoveryStore{
		dir:      dir,
		maxFile:  maxRecoveryFileBytes,
		maxTotal: maxRecoveryTotalBytes,
	}
}

func (s *recoveryStore) filePath(id string) string {
	return filepath.Join(s.dir, id+".json")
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
	target := s.filePath(id)
	total := 0
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		full := filepath.Join(s.dir, entry.Name())
		if filepath.Clean(full) == filepath.Clean(target) {
			continue
		}

		if strings.Contains(entry.Name(), corruptBackupMarker) {
			continue
		}
		total += int(info.Size())
	}
	if total+len(data) > s.maxTotal {
		return fmt.Errorf("%w: %d bytes", errRecoveryFolderFull, total+len(data))
	}
	return writeFileAtomicAbs(target, data)
}

func (s *recoveryStore) get(id string) (storedRecovery, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.readLocked(id)
}

func (s *recoveryStore) readLocked(id string) (storedRecovery, error) {
	filePath := s.filePath(id)
	info, err := os.Stat(filePath)
	if err != nil {
		return storedRecovery{}, err
	}
	if info.IsDir() {
		return storedRecovery{}, fmt.Errorf("%w: %s is a folder", errInvalidRecoveryEntry, filePath)
	}
	if !info.Mode().IsRegular() || info.Size() > int64(s.maxFile) {
		if err := s.backupCorruptLocked(filePath); err != nil {
			return storedRecovery{}, err
		}
		return storedRecovery{}, fs.ErrNotExist
	}
	data, err := os.ReadFile(filePath)
	if err != nil {
		return storedRecovery{}, err
	}
	quarantine := func(reason string, cause error) (storedRecovery, error) {
		if backupErr := s.backupCorruptLocked(filePath); backupErr != nil {
			if cause != nil {
				return storedRecovery{}, fmt.Errorf("recovery: %s %s: %w (backup failed: %v)", reason, filePath, cause, backupErr)
			}
			return storedRecovery{}, fmt.Errorf("recovery: %s %s (backup failed: %v)", reason, filePath, backupErr)
		}
		return storedRecovery{}, fs.ErrNotExist
	}
	var entry storedRecovery
	if err := json.Unmarshal(data, &entry); err != nil {
		return quarantine("cannot read", err)
	}
	if err := validateRecoveryEntry(entry); err != nil {
		return quarantine("cannot use", err)
	}
	if recoveryID(entry.Kind, entry.Root, entry.Path) != id {
		return quarantine("mismatched id in", nil)
	}
	entry.Text = normalizeNewlines(entry.Text)
	return entry, nil
}

func (s *recoveryStore) remove(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	err := os.Remove(s.filePath(id))
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	return err
}

func (s *recoveryStore) list() ([]storedRecovery, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	entries, err := os.ReadDir(s.dir)
	if errors.Is(err, fs.ErrNotExist) {
		return []storedRecovery{}, nil
	}
	if err != nil {
		return nil, err
	}
	copies := make([]storedRecovery, 0, len(entries))
	for _, item := range entries {
		if item.IsDir() {
			continue
		}
		name := item.Name()
		if strings.Contains(name, corruptBackupMarker) {
			continue
		}
		if !strings.HasSuffix(name, ".json") {
			_ = s.backupCorruptLocked(filepath.Join(s.dir, name))
			continue
		}
		id := strings.TrimSuffix(name, ".json")
		if !validRecoveryID(id) {
			_ = s.backupCorruptLocked(filepath.Join(s.dir, name))
			continue
		}
		copy, err := s.readLocked(id)
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return nil, err
		}
		copies = append(copies, copy)
	}
	return copies, nil
}

func (s *recoveryStore) backupCorruptLocked(filePath string) error {
	if err := backupCorruptFile(filePath); err != nil {
		return err
	}
	s.pruneCorruptLocked()
	return nil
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

func (s *recoveryStore) pruneCorruptLocked() {
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		return
	}
	backups := make([]corruptBackup, 0)
	for _, entry := range entries {
		if !entry.IsDir() && strings.Contains(entry.Name(), corruptBackupMarker) {
			backups = append(backups, corruptBackup{
				name: entry.Name(),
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
		_ = os.Remove(filepath.Join(s.dir, backup.name))
	}
}

func validateRecoveryEntry(entry storedRecovery) error {
	if entry.Version != recoveryVersion {
		return fmt.Errorf("%w: version %d", errInvalidRecoveryEntry, entry.Version)
	}
	if !validRecoveryLineEnding(entry.LineEnding) {
		return fmt.Errorf("%w: line ending %q", errInvalidRecoveryEntry, entry.LineEnding)
	}
	if _, err := time.Parse(time.RFC3339Nano, entry.SavedAt); err != nil {
		return fmt.Errorf("%w: savedAt %q", errInvalidRecoveryEntry, entry.SavedAt)
	}
	switch entry.Kind {
	case recoveryKindWorkspace:
		if entry.Root == "" || !filepath.IsAbs(entry.Root) {
			return fmt.Errorf("%w: workspace root %q", errInvalidRecoveryEntry, entry.Root)
		}
		if err := validateWorkspaceFile(entry.Path); err != nil {
			return fmt.Errorf("%w: %v", errInvalidRecoveryEntry, err)
		}
	case recoveryKindSingle:
		if entry.Root != "" {
			return fmt.Errorf("%w: single-file root %q", errInvalidRecoveryEntry, entry.Root)
		}
		if !filepath.IsAbs(entry.Path) || !isMarkdownName(entry.Path) {
			return fmt.Errorf("%w: single-file path %q", errInvalidRecoveryEntry, entry.Path)
		}
	default:
		return fmt.Errorf("%w: kind %q", errInvalidRecoveryEntry, entry.Kind)
	}
	return nil
}
