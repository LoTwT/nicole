package app

import (
	"context"
	"crypto/sha256"
	"errors"
	"io"
	"os"
	"path"
	"path/filepath"
	"sync"
	"time"

	"github.com/egoist/mygo"
)

const selfWriteWindow = 5 * time.Second

type WorkspaceFileEvent struct {
	Op string `json:"op"`

	Path string `json:"path"`

	OldPath string `json:"oldPath,omitempty"`
	IsDir   bool   `json:"isDir"`
}

type FileWatchPart struct {
	Type   string               `json:"type"`
	Events []WorkspaceFileEvent `json:"events,omitempty"`
}

func (w *Workspace) Watch(ctx context.Context, generation int, parts *mygo.Channel[FileWatchPart]) error {
	root, err := w.currentRoot(generation)
	if err != nil {
		return err
	}
	if parts == nil {
		return errors.New("workspace: watch needs a channel")
	}
	watcher, err := mygo.WatchFiles(ctx, root, mygo.FileWatchOptions{
		Recursive: true,
		Ignore:    ignoreWatchEntry,
	})
	if err != nil {
		return err
	}
	defer watcher.Close()

	if err := parts.Send(FileWatchPart{Type: "ready"}); err != nil {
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
		currentRoot, currentGeneration := w.state.snapshot()
		if currentRoot != root || currentGeneration != generation {
			return nil
		}
		changed := make([]WorkspaceFileEvent, 0, len(events))
		for _, event := range events {
			if event.Path != "." && ignoreWatchEntry(event.Path, event.IsDir) {
				continue
			}
			if w.writes.suppress(root, event) {
				continue
			}
			changed = append(changed, WorkspaceFileEvent{
				Op:      string(event.Op),
				Path:    event.Path,
				OldPath: event.OldPath,
				IsDir:   event.IsDir,
			})
		}
		if len(changed) == 0 {
			continue
		}
		if err := parts.Send(FileWatchPart{Type: "events", Events: changed}); err != nil {
			return nil
		}
	}
}

func ignoreWatchEntry(rel string, isDir bool) bool {
	base := path.Base(rel)
	if isDir {
		return ignoredFolder(base)
	}
	return isWorkspaceTempName(base) || excludedTreeEntry(base)
}

type selfWriteRecord struct {
	digest [sha256.Size]byte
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

func (s *selfWrites) record(rel string, data []byte) {
	if s == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.records == nil {
		s.records = map[string]selfWriteRecord{}
	}
	now := s.now()
	for name, record := range s.records {
		if now.Sub(record.at) > selfWriteWindow {
			delete(s.records, name)
		}
	}
	s.records[rel] = selfWriteRecord{digest: sha256.Sum256(data), at: now}
}

func (s *selfWrites) forget(rel string) {
	if s == nil {
		return
	}
	s.mu.Lock()
	delete(s.records, rel)
	s.mu.Unlock()
}

func (s *selfWrites) suppress(root string, event mygo.FileEvent) bool {
	if s == nil || event.IsDir {
		return false
	}
	if event.Op != mygo.FileWrite && event.Op != mygo.FileCreate {
		return false
	}
	s.mu.Lock()
	record, ok := s.records[event.Path]
	now := s.now()
	s.mu.Unlock()
	if !ok || now.Sub(record.at) > selfWriteWindow {
		return false
	}
	data, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(event.Path)))
	if err != nil {
		return false
	}
	return sha256.Sum256(data) == record.digest
}
