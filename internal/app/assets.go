package app

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/transfer"
)

const (
	assetsFolder = "assets"

	maxImageBytes = 64 << 20

	imageNameStampFormat = "20060102-150405"

	dropTokenLifetime = 10 * time.Second
)

var (
	errNoClipboardImage = errors.New("assets: no image in the clipboard")
	errUnsupportedImage = errors.New("assets: unsupported image")
	errAssetsNotFolder  = errors.New("assets: assets is not a regular folder")
	errDropToken        = errors.New("assets: unknown or expired drop token")
	errAssetNameTaken   = errors.New("assets: image name already exists")
)

type AssetDrop struct {
	Token       string `json:"token"`
	FolderToken string `json:"folderToken,omitempty"`
	X           int    `json:"x"`
	Y           int    `json:"y"`
}

var assetFileDrop = mygo.NewEvent[AssetDrop]("assets:file-drop")

func newAssetDropHandler(assets *Assets, workspace *Workspace, emit func(AssetDrop) error) func(*mygo.FileDropEvent) {
	return func(drop *mygo.FileDropEvent) {
		token, ok := assets.acceptDrop(drop.Paths)
		if !ok {
			return
		}
		folderToken, _ := workspace.acceptFolderDrop(drop.Paths)
		_ = emit(AssetDrop{Token: token, FolderToken: folderToken, X: drop.X, Y: drop.Y})
	}
}

type clipboardSource interface {
	Image() ([]byte, error)
	Files() ([]string, error)
	Text() string
}

type systemClipboard struct{}

func (systemClipboard) Image() ([]byte, error) {
	data, err := mygo.Clipboard.ReadFormat(transfer.PNG)
	if errors.Is(err, transfer.ErrFormat) {
		return nil, errNoClipboardImage
	}
	return data, err
}

func (systemClipboard) Files() ([]string, error) {
	return mygo.Clipboard.ReadFiles()
}

func (systemClipboard) Text() string {
	return mygo.Clipboard.ReadText()
}

type SavedImage struct {
	Path     string `json:"path"`
	Markdown string `json:"markdown"`
}

type dropTokenEntry[T any] struct {
	value   T
	expires time.Time
}

type dropTokenStore[T any] struct {
	mu      sync.Mutex
	entries map[string]dropTokenEntry[T]
}

func newDropTokenStore[T any]() *dropTokenStore[T] {
	return &dropTokenStore[T]{entries: map[string]dropTokenEntry[T]{}}
}

func (s *dropTokenStore[T]) add(now time.Time, value T) (string, bool) {
	var random [16]byte
	if _, err := rand.Read(random[:]); err != nil {
		return "", false
	}
	token := hex.EncodeToString(random[:])
	s.mu.Lock()
	defer s.mu.Unlock()
	s.pruneLocked(now)
	s.entries[token] = dropTokenEntry[T]{
		value:   value,
		expires: now.Add(dropTokenLifetime),
	}
	return token, true
}

func (s *dropTokenStore[T]) take(now time.Time, token string) (T, bool) {
	var zero T
	s.mu.Lock()
	defer s.mu.Unlock()
	s.pruneLocked(now)
	entry, ok := s.entries[token]
	if !ok || !now.Before(entry.expires) {
		delete(s.entries, token)
		return zero, false
	}
	delete(s.entries, token)
	return entry.value, true
}

func (s *dropTokenStore[T]) pruneLocked(now time.Time) {
	for token, entry := range s.entries {
		if !now.Before(entry.expires) {
			delete(s.entries, token)
		}
	}
}

type Assets struct {
	workspace *Workspace

	now       func() time.Time
	clipboard clipboardSource
	write     func(*os.Root, string, []byte) error

	drops *dropTokenStore[[]string]
}

func NewAssets(workspace *Workspace) *Assets {
	return &Assets{
		workspace: workspace,
		now:       time.Now,
		clipboard: systemClipboard{},
		write:     writeNewWorkspaceFile,
		drops:     newDropTokenStore[[]string](),
	}
}

func (a *Assets) acceptDrop(paths []string) (string, bool) {
	if len(paths) == 0 {
		return "", false
	}
	return a.drops.add(a.now(), append([]string(nil), paths...))
}

func (a *Assets) takeDrop(token string) ([]string, error) {
	paths, ok := a.drops.take(a.now(), token)
	if !ok {
		return nil, errDropToken
	}
	return paths, nil
}

type pendingImage struct {
	base string
	ext  string
	data []byte
}

func (a *Assets) ReadClipboardText() string {
	return a.clipboard.Text()
}

func (a *Assets) PasteImage(docPath string, generation int) ([]SavedImage, error) {
	if _, err := a.workspace.currentRoot(generation); err != nil {
		return nil, err
	}
	if files, err := a.clipboard.Files(); err == nil && len(files) > 0 {

		if pending, err := readImages(files); err != nil {
			return nil, err
		} else if len(pending) == 0 {
			return nil, errNoClipboardImage
		} else {
			return a.saveImages(generation, docPath, pending)
		}
	}

	data, err := a.clipboard.Image()
	if err != nil {
		return nil, err
	}
	if len(data) == 0 {
		return nil, errNoClipboardImage
	}
	if len(data) > maxImageBytes {
		return nil, fmt.Errorf("%w: clipboard image is too large", errUnsupportedImage)
	}
	if !bytes.HasPrefix(data, []byte("\x89PNG\r\n\x1a\n")) {
		return nil, fmt.Errorf("%w: clipboard data is not PNG", errUnsupportedImage)
	}
	return a.saveImages(generation, docPath, []pendingImage{{base: "", ext: ".png", data: data}})
}

func (a *Assets) ImportImages(docPath string, generation int, dropToken string) ([]SavedImage, error) {
	if _, err := a.workspace.currentRoot(generation); err != nil {
		return nil, err
	}
	paths, err := a.takeDrop(dropToken)
	if err != nil {
		return nil, err
	}
	pending, err := readImages(paths)
	if err != nil {
		return nil, err
	}
	if len(pending) == 0 {
		return []SavedImage{}, nil
	}
	return a.saveImages(generation, docPath, pending)
}

func (a *Assets) saveImages(generation int, docPath string, pending []pendingImage) ([]SavedImage, error) {
	a.workspace.referenceMu.Lock()
	defer a.workspace.referenceMu.Unlock()

	root, err := a.workspace.currentRoot(generation)
	if err != nil {
		return nil, err
	}
	if _, err := resolveExistingFile(root, docPath); err != nil {
		return nil, err
	}
	rootFS, err := os.OpenRoot(root)
	if err != nil {
		return nil, err
	}
	defer rootFS.Close()
	if err := ensureAssetsFolder(rootFS); err != nil {
		return nil, err
	}

	images := make([]SavedImage, 0, len(pending))
	for _, image := range pending {
		saved, err := a.saveImage(rootFS, docPath, image)
		if err != nil {
			for _, written := range images {
				_ = rootFS.Remove(filepath.FromSlash(written.Path))
			}
			return nil, err
		}
		images = append(images, saved)
	}
	return images, nil
}

func (a *Assets) saveImage(root *os.Root, docPath string, image pendingImage) (SavedImage, error) {
	for suffix := 1; suffix <= 1000; suffix++ {
		name := a.assetName(image.base, image.ext, suffix)
		target := path.Join(assetsFolder, name)
		err := a.write(root, target, image.data)
		if errors.Is(err, errAssetNameTaken) {
			continue
		}
		if err != nil {
			return SavedImage{}, err
		}
		markdownPath, err := markdownImagePath(docPath, target)
		if err != nil {
			_ = root.Remove(filepath.FromSlash(target))
			return SavedImage{}, err
		}
		return SavedImage{
			Path:     target,
			Markdown: "![](" + markdownPath + ")",
		}, nil
	}
	return SavedImage{}, fmt.Errorf("assets: too many files named %q", image.base)
}

func (a *Assets) assetName(base, ext string, suffix int) string {
	if base == "" {
		base = "image-" + a.now().Format(imageNameStampFormat)
	}
	if suffix > 1 {
		base += "-" + fmt.Sprint(suffix)
	}
	return base + ext
}

func ensureAssetsFolder(root *os.Root) error {
	info, err := root.Lstat(assetsFolder)
	if err == nil {
		if info.Mode()&fs.ModeSymlink != 0 || !info.IsDir() {
			return fmt.Errorf("%w: %q", errAssetsNotFolder, assetsFolder)
		}
		return nil
	}
	if !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	if err := root.Mkdir(assetsFolder, 0o777); err != nil && !errors.Is(err, fs.ErrExist) {
		return err
	}
	return nil
}

func readImages(sources []string) ([]pendingImage, error) {
	pending := make([]pendingImage, 0, len(sources))
	for _, source := range sources {
		ext := strings.ToLower(filepath.Ext(source))
		if _, ok := imageContentTypes[ext]; !ok {
			continue
		}
		data, err := readImageFile(source, ext)
		if err != nil {
			return nil, err
		}
		base := strings.TrimSuffix(filepath.Base(source), filepath.Ext(source))
		pending = append(pending, pendingImage{
			base: sanitizeImageBase(base),
			ext:  ext,
			data: data,
		})
	}
	return pending, nil
}

func readVerifiedLocalFile(source string, maxBytes int64, allowEmpty bool, errWrap error) ([]byte, error) {
	info, err := os.Lstat(source)
	if err != nil {
		return nil, err
	}
	if info.Mode()&fs.ModeSymlink != 0 {
		return nil, fmt.Errorf("%w: %q is a symbolic link", errWrap, source)
	}
	if !info.Mode().IsRegular() {
		return nil, fmt.Errorf("%w: %q is not a regular file", errWrap, source)
	}
	if (!allowEmpty && info.Size() == 0) || (maxBytes > 0 && info.Size() > maxBytes) {
		return nil, fmt.Errorf("%w: %q size out of range", errWrap, source)
	}
	file, err := os.OpenFile(source, os.O_RDONLY|searchOpenNonblock, 0)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	statInfo, err := file.Stat()
	if err != nil {
		return nil, err
	}
	if !os.SameFile(info, statInfo) || !statInfo.Mode().IsRegular() {
		return nil, fmt.Errorf("%w: %q changed during read", errWrap, source)
	}
	var reader io.Reader = file
	if maxBytes > 0 {
		reader = io.LimitReader(file, maxBytes+1)
	}
	data, err := io.ReadAll(reader)
	if err != nil {
		return nil, err
	}
	if (!allowEmpty && len(data) == 0) || (maxBytes > 0 && int64(len(data)) > maxBytes) {
		return nil, fmt.Errorf("%w: %q size out of range", errWrap, source)
	}
	postInfo, err := os.Lstat(source)
	if err != nil || !os.SameFile(info, postInfo) {
		return nil, fmt.Errorf("%w: %q changed during read", errWrap, source)
	}
	return data, nil
}

func readImageFile(source, ext string) ([]byte, error) {
	data, err := readVerifiedLocalFile(source, maxImageBytes, true, errUnsupportedImage)
	if err != nil {
		return nil, err
	}
	if !looksLikeImage(data, ext) {
		return nil, fmt.Errorf("%w: %q", errUnsupportedImage, source)
	}
	return data, nil
}

func looksLikeImage(data []byte, ext string) bool {
	if ext == ".svg" {
		return isSVG(data)
	}
	return strings.HasPrefix(http.DetectContentType(data), "image/")
}

func hasFoldPrefix(data, prefix []byte) bool {
	return len(data) >= len(prefix) && bytes.EqualFold(data[:len(prefix)], prefix)
}

func isASCIIWhitespace(b byte) bool {
	return b == ' ' || b == '\t' || b == '\r' || b == '\n'
}

func skipSVGDoctype(data []byte) ([]byte, bool) {
	if len(data) <= len("<!doctype") || !isASCIIWhitespace(data[len("<!doctype")]) {
		return nil, false
	}
	i := len("<!doctype") + 1
	for i < len(data) && isASCIIWhitespace(data[i]) {
		i++
	}
	if !hasFoldPrefix(data[i:], []byte("svg")) || i+3 >= len(data) {
		return nil, false
	}
	afterName := data[i+3]
	if !isASCIIWhitespace(afterName) && afterName != '[' && afterName != '>' {
		return nil, false
	}
	i += 3
	inBracket := false
	seenBracket := false
	var quote byte
	for ; i < len(data); i++ {
		b := data[i]
		if quote != 0 {
			if !inBracket && (b == '<' || b == '>') {
				return nil, false
			}
			if b == quote {
				quote = 0
			}
			continue
		}
		if inBracket && b == '<' && bytes.HasPrefix(data[i:], []byte("<!--")) {
			end := bytes.Index(data[i+4:], []byte("-->"))
			if end < 0 {
				return nil, false
			}
			i += 4 + end + 2
			continue
		}
		if inBracket && b == '<' && bytes.HasPrefix(data[i:], []byte("<?")) {
			end := bytes.Index(data[i+2:], []byte("?>"))
			if end < 0 {
				return nil, false
			}
			i += 2 + end + 1
			continue
		}
		switch b {
		case '"', '\'':
			quote = b
		case '[':
			if inBracket || seenBracket {
				return nil, false
			}
			inBracket = true
			seenBracket = true
		case ']':
			if !inBracket {
				return nil, false
			}
			inBracket = false
		case '<':
			if !inBracket {
				return nil, false
			}
		case '>':
			if !inBracket {
				return bytes.TrimSpace(data[i+1:]), true
			}
		}
	}
	return nil, false
}

func isSVG(data []byte) bool {
	data = bytes.TrimPrefix(data, []byte("\xef\xbb\xbf"))
	data = bytes.TrimSpace(data)
	for {
		switch {
		case hasFoldPrefix(data, []byte("<?xml")):
			if len(data) <= 5 || (!isASCIIWhitespace(data[5]) && !(data[5] == '?' && len(data) > 6 && data[6] == '>')) {
				return false
			}
			end := bytes.Index(data[5:], []byte("?>"))
			if end < 0 {
				return false
			}
			data = bytes.TrimSpace(data[5+end+2:])
		case bytes.HasPrefix(data, []byte("<!--")):
			end := bytes.Index(data[4:], []byte("-->"))
			if end < 0 {
				return false
			}
			data = bytes.TrimSpace(data[4+end+3:])
		case hasFoldPrefix(data, []byte("<!doctype")):
			rest, ok := skipSVGDoctype(data)
			if !ok {
				return false
			}
			data = rest
		default:
			if !hasFoldPrefix(data, []byte("<svg")) || len(data) == 4 {
				return false
			}
			switch data[4] {
			case '>', '/', ' ', '\t', '\r', '\n':
				return true
			}
			return false
		}
	}
}

func sanitizeImageBase(name string) string {
	var cleaned strings.Builder
	lastDash := false
	for _, r := range name {
		switch {
		case r == '/' || r == '\\' || r == ':' || r == '*' || r == '?' ||
			r == '"' || r == '<' || r == '>' || r == '|':
			if !lastDash {
				cleaned.WriteByte('-')
				lastDash = true
			}
		case r == ' ' || r == '\t' || r < 0x20 || r == 0x7f:
			if !lastDash {
				cleaned.WriteByte('-')
				lastDash = true
			}
		default:
			cleaned.WriteRune(r)
			lastDash = false
		}
	}
	cleanedName := strings.Trim(cleaned.String(), " .-")
	runes := []rune(cleanedName)
	if len(runes) > 60 {
		cleanedName = string(runes[:60])
		cleanedName = strings.TrimRight(cleanedName, " .-")
	}
	return cleanedName
}

func markdownImagePath(docPath, imagePath string) (string, error) {
	relative, err := filepath.Rel(filepath.Dir(filepath.FromSlash(docPath)), filepath.FromSlash(imagePath))
	if err != nil {
		return "", err
	}
	parts := strings.Split(filepath.ToSlash(relative), "/")
	for index, part := range parts {
		parts[index] = url.PathEscape(part)
	}
	return strings.Join(parts, "/"), nil
}

func resolveExistingImage(root, rel string) (string, error) {
	return resolveExistingPath(root, rel, validateImagePath)
}

func validateImagePath(rel string) error {
	return validateVisibleWorkspacePath(rel, func(name string) bool {
		_, ok := imageContentType(name)
		return ok
	}, errUnsupportedImage)
}

func openExistingImage(root, rel string) (string, *os.File, fs.FileInfo, error) {
	target, err := resolveExistingImage(root, rel)
	if err != nil {
		return "", nil, nil, err
	}
	rootFS, err := os.OpenRoot(root)
	if err != nil {
		return "", nil, nil, err
	}
	defer rootFS.Close()
	file, err := rootFS.Open(filepath.FromSlash(target))
	if err != nil {
		return "", nil, nil, err
	}
	info, err := file.Stat()
	if err != nil {
		_ = file.Close()
		return "", nil, nil, err
	}
	if !info.Mode().IsRegular() {
		_ = file.Close()
		return "", nil, nil, fmt.Errorf("%w: %q", errNotRegular, rel)
	}
	return target, file, info, nil
}

func writeNewWorkspaceFile(root *os.Root, target string, data []byte) error {
	return writeNewWorkspaceFileWithHooks(root, target, data, defaultNewFileHooks())
}

type newFileHooks struct {
	link   func(*os.Root, string, string) error
	remove func(*os.Root, string) error
	sync   func(*os.Root, string) error
}

func defaultNewFileHooks() newFileHooks {
	return newFileHooks{
		link:   (*os.Root).Link,
		remove: (*os.Root).Remove,
		sync:   syncRootDirectory,
	}
}

func writeNewWorkspaceFileWithHooks(root *os.Root, target string, data []byte, hooks newFileHooks) (err error) {
	dir := path.Dir(target)
	targetPath := filepath.FromSlash(target)
	tempPath, err := createRootTempFile(root, dir, data, hooks.remove)
	if err != nil {
		return err
	}
	defer func() {
		if err != nil {
			_ = hooks.remove(root, tempPath)
		}
	}()

	if err = hooks.link(root, tempPath, targetPath); err != nil {
		if errors.Is(err, fs.ErrExist) {
			return fmt.Errorf("%w: %v", errAssetNameTaken, err)
		}
		if !hardLinkUnsupported(err) {
			return err
		}
		if removeErr := hooks.remove(root, tempPath); removeErr != nil {
			log.Printf("assets: remove temporary file %q before fallback: %v", tempPath, removeErr)
		}
		if err = writeNewFileExclusive(root, targetPath, data); err != nil {
			return err
		}
		if syncErr := hooks.sync(root, dir); syncErr != nil {
			log.Printf("assets: sync %q after fallback publish of %q: %v", dir, target, syncErr)
		}
		return nil
	}

	if removeErr := hooks.remove(root, tempPath); removeErr != nil {
		log.Printf("assets: remove temporary file %q after publishing %q: %v", tempPath, target, removeErr)
	}
	if syncErr := hooks.sync(root, dir); syncErr != nil {
		log.Printf("assets: sync %q after publishing %q: %v", dir, target, syncErr)
	}
	return nil
}

func writeNewFileExclusive(root *os.Root, target string, data []byte) error {
	file, err := root.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o666)
	if err != nil {
		if errors.Is(err, fs.ErrExist) {
			return fmt.Errorf("%w: %v", errAssetNameTaken, err)
		}
		return err
	}
	if err := writeAndSyncFile(file, data); err != nil {
		_ = root.Remove(target)
		return err
	}
	return nil
}
