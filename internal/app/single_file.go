package app

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"sync"
)

var (
	errSingleFileNotGranted  = errors.New("single file: the file was not chosen by the user")
	errSingleFileNotMarkdown = errors.New("single file: only .md files can be opened")
)

type SingleFile struct {
	Path string `json:"path"`
	Name string `json:"name"`
}

type SingleFileService struct {
	mu        sync.Mutex
	grants    map[string]struct{}
	offered   map[string]string
	nextOffer uint64
	hashes    *diskHashes
}

func NewSingleFileService() *SingleFileService {
	return &SingleFileService{
		grants:  map[string]struct{}{},
		offered: map[string]string{},
	}
}

func (s *SingleFileService) useDiskHashes(hashes *diskHashes) {
	s.hashes = hashes
}

func (s *SingleFileService) AcceptSingleFile(path, offerID string) (SingleFile, error) {
	clean := filepath.Clean(path)
	if !filepath.IsAbs(clean) {
		return SingleFile{}, fmt.Errorf("%w: %q", errSingleFileNotGranted, path)
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	key := clean
	if s.offered[key] != offerID {
		if resolved, err := filepath.EvalSymlinks(clean); err == nil {
			key = resolved
		}
	}
	if offerID == "" || s.offered[key] != offerID {
		return SingleFile{}, fmt.Errorf("%w: %q", errSingleFileNotGranted, path)
	}
	file, err := resolveSingleFile(key)
	if err != nil {
		return SingleFile{}, err
	}
	s.grants[file.Path] = struct{}{}
	s.deleteOfferID(offerID)
	return file, nil
}

func (s *SingleFileService) ReadSingleFile(path string) (string, error) {
	granted, err := s.grantedPath(path)
	if err != nil {
		return "", err
	}
	info, err := os.Lstat(granted)
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() {
		return "", fmt.Errorf("%w: %q", errNotRegular, granted)
	}
	data, err := os.ReadFile(granted)
	if err != nil {
		return "", err
	}
	s.hashes.record(granted, data)
	return string(data), nil
}

func (s *SingleFileService) WriteSingleFile(path, content string) error {
	granted, err := s.grantedPath(path)
	if err != nil {
		return err
	}
	info, err := os.Lstat(granted)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	if err == nil {
		if !info.Mode().IsRegular() {
			return fmt.Errorf("%w: %q", errNotRegular, granted)
		}
		if info.Mode().Perm()&0o222 == 0 {
			return fmt.Errorf("%w: %q", errReadOnlyFile, granted)
		}
	}

	if err := writeFileAtomicAbs(granted, []byte(content)); err != nil {
		return err
	}
	s.hashes.record(granted, []byte(content))
	return nil
}

func (s *SingleFileService) RevealSingleFile(path string) error {
	granted, err := s.grantedPath(path)
	if err != nil {
		return err
	}
	revealWorkspaceItem(granted)
	return nil
}

func (s *SingleFileService) ReleaseSingleFile(path string) {
	s.mu.Lock()
	clean := filepath.Clean(path)
	delete(s.grants, clean)
	resolved, err := filepath.EvalSymlinks(clean)
	if err == nil {
		delete(s.grants, resolved)
	}
	s.mu.Unlock()
	s.hashes.forget(clean)
	if err == nil && resolved != clean {
		s.hashes.forget(resolved)
	}
}

func (s *SingleFileService) offer(path string) string {
	clean := filepath.Clean(path)
	if !filepath.IsAbs(clean) {
		return ""
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.nextOffer++
	offerID := strconv.FormatUint(s.nextOffer, 10)
	resolved := clean
	if target, err := filepath.EvalSymlinks(clean); err == nil {
		resolved = target
	}
	s.offered[clean] = offerID
	s.offered[resolved] = offerID

	for existing := range s.offered {
		if existing == clean || existing == resolved {
			continue
		}
		if target, err := filepath.EvalSymlinks(existing); err == nil &&
			target == resolved {
			s.offered[existing] = offerID
		}
	}
	return offerID
}

func (s *SingleFileService) DismissOfferedFile(path, offerID string) {
	clean := filepath.Clean(path)
	if !filepath.IsAbs(clean) || offerID == "" {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	key := clean
	if s.offered[key] != offerID {
		if resolved, err := filepath.EvalSymlinks(clean); err == nil {
			key = resolved
		}
	}
	if s.offered[key] != offerID {
		return
	}
	s.deleteOfferID(offerID)
}

func (s *SingleFileService) deleteOfferID(offerID string) {
	for path, offeredID := range s.offered {
		if offeredID == offerID {
			delete(s.offered, path)
		}
	}
}

func (s *SingleFileService) takeOfferedFolder(folder string) bool {
	clean := filepath.Clean(folder)
	resolvedFolder := clean
	if resolved, err := filepath.EvalSymlinks(clean); err == nil {
		resolvedFolder = filepath.Clean(resolved)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	matched := false
	for path := range s.offered {
		parent := filepath.Dir(path)
		if parent == clean || parent == resolvedFolder {
			delete(s.offered, path)
			matched = true
		}
	}
	return matched
}

func (s *SingleFileService) offeredPaths() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	paths := make([]string, 0, len(s.offered))
	for path := range s.offered {
		paths = append(paths, path)
	}
	sort.Strings(paths)
	return paths
}

func (s *SingleFileService) grantedPaths() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	paths := make([]string, 0, len(s.grants))
	for path := range s.grants {
		paths = append(paths, path)
	}
	sort.Strings(paths)
	return paths
}

func (s *SingleFileService) grantRecovered(path string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.grants[path] = struct{}{}
}

func (s *SingleFileService) grantedPath(path string) (string, error) {
	clean := filepath.Clean(path)
	if !filepath.IsAbs(clean) {
		return "", fmt.Errorf("%w: %q", errSingleFileNotGranted, path)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.grants[clean]; ok {
		return clean, nil
	}
	if resolved, err := filepath.EvalSymlinks(clean); err == nil {
		if _, ok := s.grants[resolved]; ok {
			return resolved, nil
		}
	}
	return "", fmt.Errorf("%w: %q", errSingleFileNotGranted, path)
}

func resolveSingleFile(path string) (SingleFile, error) {
	if !filepath.IsAbs(path) {
		return SingleFile{}, fmt.Errorf("single file: path must be absolute: %q", path)
	}
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil {
		return SingleFile{}, err
	}
	info, err := os.Stat(resolved)
	if err != nil {
		return SingleFile{}, err
	}
	if !info.Mode().IsRegular() {
		return SingleFile{}, fmt.Errorf("%w: %q", errNotRegular, path)
	}
	if !isMarkdownName(resolved) {
		return SingleFile{}, fmt.Errorf("%w: %q", errSingleFileNotMarkdown, path)
	}
	return SingleFile{Path: resolved, Name: filepath.Base(resolved)}, nil
}
