package app

import (
	"context"
	"crypto/sha256"
	"errors"
	"io"
	"io/fs"
	"maps"
	"os"
	"path"
	"path/filepath"
	"sync"
	"time"

	"github.com/egoist/mygo"
)

const selfWriteWindow = 5 * time.Second

type WorkspaceFileEvent struct {
	Op      string `json:"op"`
	Path    string `json:"path"`
	OldPath string `json:"oldPath,omitempty"`
	IsDir   bool   `json:"isDir"`
}
type FileWatchPart struct {
	Type   string               `json:"type"`
	Events []WorkspaceFileEvent `json:"events,omitempty"`
}

func (w *Workspace) Watch(ctx context.Context, generation int, parts *mygo.Channel[FileWatchPart]) error {
	root, err := w.currentRoot(generation)
	if err != nil || parts == nil {
		return cmpError(err, errors.New("workspace: watch needs a channel"))
	}
	watcher, err := mygo.WatchFiles(ctx, root, mygo.FileWatchOptions{Recursive: true, Ignore: ignoreWatchEntry})
	if err != nil {
		return err
	}
	defer watcher.Close()
	if parts.Send(FileWatchPart{Type: "ready"}) != nil {
		return nil
	}
	for {
		events, err := watcher.Next(ctx)
		if err != nil {
			if errors.Is(err, io.EOF) || ctx.Err() != nil {
				return nil
			}
			return err
		}
		if r, g := w.state.snapshot(); r != root || g != generation {
			return nil
		}
		var changed []WorkspaceFileEvent
		var batchRoot *os.Root
		for _, ev := range events {
			if (ev.Path == "." || !ignoreWatchEntry(ev.Path, ev.IsDir)) && !w.writes.suppressWithRoot(root, &batchRoot, ev) {
				changed = append(changed, WorkspaceFileEvent{Op: string(ev.Op), Path: ev.Path, OldPath: ev.OldPath, IsDir: ev.IsDir})
			}
		}
		if batchRoot != nil {
			_ = batchRoot.Close()
		}
		if len(changed) > 0 && parts.Send(FileWatchPart{Type: "events", Events: changed}) != nil {
			return nil
		}
	}
}

func ignoreWatchEntry(rel string, isDir bool) bool {
	if isDir {
		return ignoredFolder(path.Base(rel))
	}
	return excludedTreeEntry(path.Base(rel))
}

type selfWriteRecord struct {
	digest [sha256.Size]byte
	size   int64
	at     time.Time
}
type selfWrites struct {
	mu      sync.Mutex
	records map[string]selfWriteRecord
	now     func() time.Time
}

func newSelfWrites() *selfWrites {
	return &selfWrites{records: map[string]selfWriteRecord{}, now: time.Now}
}
func (s *selfWrites) record(rel string, d []byte) {
	s.recordDigest(rel, sha256.Sum256(d), int64(len(d)))
}
func (s *selfWrites) recordDigest(rel string, digest [sha256.Size]byte, size int64) {
	if s != nil {
		s.mu.Lock()
		now := s.now()
		maps.DeleteFunc(s.records, func(_ string, r selfWriteRecord) bool { return now.Sub(r.at) > selfWriteWindow })
		s.records[rel] = selfWriteRecord{digest: digest, size: size, at: now}
		s.mu.Unlock()
	}
}
func (s *selfWrites) forget(rel string) {
	if s != nil {
		s.mu.Lock()
		delete(s.records, rel)
		s.mu.Unlock()
	}
}

func openVerifiedRootFile(rootFS *os.Root, relOS string) (*os.File, fs.FileInfo, error) {
	info, err := rootFS.Lstat(relOS)
	if err != nil || !isRegularFileInfo(info) {
		return nil, nil, cmpError(err, errVerifiedNotRegular)
	}
	file, err := openSearchFile(rootFS, relOS)
	if err != nil {
		return nil, nil, err
	}
	statInfo, err := file.Stat()
	if err != nil || !os.SameFile(info, statInfo) || !statInfo.Mode().IsRegular() {
		_ = file.Close()
		return nil, nil, cmpError(err, errVerifiedFileChanged)
	}
	return file, statInfo, nil
}

func (s *selfWrites) suppress(root string, event mygo.FileEvent) bool {
	var rootFS *os.Root
	ok := s.suppressWithRoot(root, &rootFS, event)
	if rootFS != nil {
		_ = rootFS.Close()
	}
	return ok
}
func (s *selfWrites) suppressWithRoot(root string, cachedRoot **os.Root, event mygo.FileEvent) bool {
	if s == nil || event.IsDir || (event.Op != mygo.FileWrite && event.Op != mygo.FileCreate) {
		return false
	}
	s.mu.Lock()
	record, ok := s.records[event.Path]
	now := s.now()
	s.mu.Unlock()
	if !ok || now.Sub(record.at) > selfWriteWindow || validateRelativePath(event.Path) != nil {
		return false
	}
	if *cachedRoot == nil {
		if opened, err := os.OpenRoot(root); err == nil {
			*cachedRoot = opened
		} else {
			return false
		}
	}
	file, statInfo, err := openVerifiedRootFile(*cachedRoot, filepath.FromSlash(event.Path))
	if err != nil || statInfo.Size() != record.size {
		return false
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, record.size+1))
	return err == nil && int64(len(data)) == record.size && sha256.Sum256(data) == record.digest
}
