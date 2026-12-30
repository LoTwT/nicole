package app

import (
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"sync"
)

var errSingleFileNotGranted, errSingleFileNotMarkdown = errors.New("single file: the file was not chosen by the user"), errors.New("single file: only .md files can be opened")

type SingleFile struct {
	Path string `json:"path"`
	Name string `json:"name"`
}
type SingleFileService struct {
	mu                   sync.Mutex
	grants               map[string]uint64
	offered              map[string]string
	nextGrant, nextOffer uint64
	hashes               *diskHashes
}

func NewSingleFileService() *SingleFileService {
	return &SingleFileService{grants: map[string]uint64{}, offered: map[string]string{}}
}
func (s *SingleFileService) useDiskHashes(hashes *diskHashes) { s.hashes = hashes }
func (s *SingleFileService) deleteOfferIDLocked(offerID string) {
	maps.DeleteFunc(s.offered, func(_, id string) bool { return id == offerID })
}
func (s *SingleFileService) matchOfferedKeyLocked(clean, offerID string) (string, bool) {
	if offerID == "" {
		return "", false
	}
	if s.offered[clean] == offerID {
		return clean, true
	}
	resolved := evalClean(clean)
	return resolved, s.offered[resolved] == offerID
}
func (s *SingleFileService) AcceptSingleFile(path, offerID string) (SingleFile, error) {
	clean := filepath.Clean(path)
	s.mu.Lock()
	defer s.mu.Unlock()
	key, ok := s.matchOfferedKeyLocked(clean, offerID)
	if !filepath.IsAbs(clean) || !ok {
		return SingleFile{}, fmt.Errorf("%w: %q", errSingleFileNotGranted, path)
	}
	file, err := resolveSingleFile(key)
	if err == nil {
		s.nextGrant++
		s.grants[file.Path] = s.nextGrant
		s.deleteOfferIDLocked(offerID)
	}
	return file, err
}
func (s *SingleFileService) recordGrantedHash(granted string, epoch uint64, data []byte) {
	if s.hashes != nil {
		sum := hashBytesHex(data)
		s.mu.Lock()
		if epoch > 0 && s.grants[granted] == epoch {
			s.hashes.recordHex(granted, sum)
		}
		s.mu.Unlock()
	}
}
func (s *SingleFileService) ReadSingleFile(path string) (string, error) {
	granted, epoch, err := s.grantedPathWithEpoch(path)
	if err != nil {
		return "", err
	}
	data, err := readVerifiedLocalFile(granted, 0, true, errNotRegular)
	if err == nil {
		s.recordGrantedHash(granted, epoch, data)
	}
	return string(data), err
}
func (s *SingleFileService) WriteSingleFile(path, content string) error {
	granted, epoch, err := s.grantedPathWithEpoch(path)
	if err != nil {
		return err
	}
	if info, err := os.Lstat(granted); err == nil {
		if !info.Mode().IsRegular() {
			return fmt.Errorf("%w: %q", errNotRegular, granted)
		}
		if info.Mode().Perm()&0o222 == 0 {
			return fmt.Errorf("%w: %q", errReadOnlyFile, granted)
		}
	} else if !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	data := []byte(content)
	if err := writeFileAtomicAbs(granted, data); err != nil {
		return err
	}
	s.recordGrantedHash(granted, epoch, data)
	return nil
}
func (s *SingleFileService) RevealSingleFile(path string) error {
	granted, _, err := s.grantedPathWithEpoch(path)
	if err == nil {
		revealWorkspaceItem(granted)
	}
	return err
}
func (s *SingleFileService) ReleaseSingleFile(path string) {
	clean, resolved := filepath.Clean(path), evalClean(path)
	s.mu.Lock()
	delete(s.grants, clean)
	delete(s.grants, resolved)
	s.hashes.forget(clean)
	s.hashes.forget(resolved)
	s.mu.Unlock()
}
func (s *SingleFileService) offer(path string) string {
	if path == "" {
		return ""
	}
	if abs, err := filepath.Abs(path); err == nil {
		path = abs
	}
	if path = filepath.Clean(path); !filepath.IsAbs(path) {
		return ""
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.nextOffer++
	offerID, resolved := strconv.FormatUint(s.nextOffer, 10), evalClean(path)
	s.offered[path], s.offered[resolved] = offerID, offerID
	for existing := range s.offered {
		if evalClean(existing) == resolved {
			s.offered[existing] = offerID
		}
	}
	return offerID
}
func (s *SingleFileService) DismissOfferedFile(path, offerID string) {
	if clean := filepath.Clean(path); filepath.IsAbs(clean) {
		s.mu.Lock()
		if _, ok := s.matchOfferedKeyLocked(clean, offerID); ok {
			s.deleteOfferIDLocked(offerID)
		}
		s.mu.Unlock()
	}
}
func (s *SingleFileService) takeOfferedFolder(folder string) bool {
	clean, resolved, removed := filepath.Clean(folder), evalClean(folder), false
	s.mu.Lock()
	defer s.mu.Unlock()
	for p, id := range s.offered {
		parent := filepath.Clean(filepath.Dir(p))
		if rp := evalClean(parent); parent == clean || parent == resolved || rp == clean || rp == resolved {
			s.deleteOfferIDLocked(id)
			removed = true
		}
	}
	return removed
}
func (s *SingleFileService) offeredPaths() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Sorted(maps.Keys(s.offered))
}
func (s *SingleFileService) grantedPaths() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Sorted(maps.Keys(s.grants))
}
func (s *SingleFileService) grantRecovered(path string) {
	s.mu.Lock()
	s.nextGrant++
	s.grants[path] = s.nextGrant
	s.mu.Unlock()
}
func (s *SingleFileService) grantedPathWithEpoch(path string) (string, uint64, error) {
	clean := filepath.Clean(path)
	if !filepath.IsAbs(clean) {
		return "", 0, fmt.Errorf("%w: %q", errSingleFileNotGranted, path)
	}
	resolved := evalClean(clean)
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, c := range []string{clean, resolved} {
		if epoch, ok := s.grants[c]; ok {
			return c, epoch, nil
		}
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
	if err != nil || !info.Mode().IsRegular() {
		return SingleFile{}, cmpError(err, fmt.Errorf("%w: %q", errNotRegular, path))
	}
	if !isMarkdownName(resolved) {
		return SingleFile{}, fmt.Errorf("%w: %q", errSingleFileNotMarkdown, path)
	}
	return SingleFile{Path: resolved, Name: filepath.Base(resolved)}, nil
}
