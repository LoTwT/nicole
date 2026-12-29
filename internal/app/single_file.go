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
	grants    map[string]uint64
	nextGrant uint64
	offered   map[string]string
	nextOffer uint64
	hashes    *diskHashes
}

func NewSingleFileService() *SingleFileService {
	return &SingleFileService{
		grants:  map[string]uint64{},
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
	s.nextGrant++
	s.grants[file.Path] = s.nextGrant
	s.deleteOfferID(offerID)
	return file, nil
}

func (s *SingleFileService) ReadSingleFile(path string) (string, error) {
	granted, epoch, err := s.grantedPathWithEpoch(path)
	if err != nil {
		return "", err
	}
	data, err := readVerifiedLocalFile(granted, 0, true, errNotRegular)
	if err != nil {
		return "", err
	}
	s.recordGrantedHash(granted, epoch, data)
	return string(data), nil
}

func (s *SingleFileService) WriteSingleFile(path, content string) error {
	granted, epoch, err := s.grantedPathWithEpoch(path)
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

	data := []byte(content)
	if err := writeFileAtomicAbs(granted, data); err != nil {
		return err
	}
	s.recordGrantedHash(granted, epoch, data)
	return nil
}

func (s *SingleFileService) recordGrantedHash(granted string, epoch uint64, data []byte) {
	if s.hashes == nil {
		return
	}
	sum := hashBytesHex(data)
	s.mu.Lock()
	defer s.mu.Unlock()
	if current, ok := s.grants[granted]; !ok || current != epoch {
		return
	}
	s.hashes.recordHex(granted, sum)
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
	clean := filepath.Clean(path)
	resolved, err := filepath.EvalSymlinks(clean)
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.grants, clean)
	if err == nil {
		delete(s.grants, resolved)
	}
	s.hashes.forget(clean)
	if err == nil && resolved != clean {
		s.hashes.forget(resolved)
	}
}

func (s *SingleFileService) offer(path string) string {
	if path == "" {
		return ""
	}
	if absolute, err := filepath.Abs(path); err == nil {
		path = absolute
	}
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
	var offerIDs []string
	for path, offerID := range s.offered {
		parent := filepath.Clean(filepath.Dir(path))
		matched := parent == clean || parent == resolvedFolder
		if !matched {
			if resolvedParent, err := filepath.EvalSymlinks(parent); err == nil {
				resolvedParent = filepath.Clean(resolvedParent)
				matched = resolvedParent == clean || resolvedParent == resolvedFolder
			}
		}
		if matched {
			offerIDs = append(offerIDs, offerID)
		}
	}
	if len(offerIDs) == 0 {
		return false
	}
	for _, offerID := range offerIDs {
		s.deleteOfferID(offerID)
	}
	return true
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
	s.nextGrant++
	s.grants[path] = s.nextGrant
}

func (s *SingleFileService) grantedPath(path string) (string, error) {
	granted, _, err := s.grantedPathWithEpoch(path)
	return granted, err
}

func (s *SingleFileService) grantedPathWithEpoch(path string) (string, uint64, error) {
	clean := filepath.Clean(path)
	if !filepath.IsAbs(clean) {
		return "", 0, fmt.Errorf("%w: %q", errSingleFileNotGranted, path)
	}
	s.mu.Lock()
	if epoch, ok := s.grants[clean]; ok {
		s.mu.Unlock()
		return clean, epoch, nil
	}
	s.mu.Unlock()
	if resolved, err := filepath.EvalSymlinks(clean); err == nil {
		s.mu.Lock()
		if epoch, ok := s.grants[resolved]; ok {
			s.mu.Unlock()
			return resolved, epoch, nil
		}
		s.mu.Unlock()
	}
	return "", 0, fmt.Errorf("%w: %q", errSingleFileNotGranted, path)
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
