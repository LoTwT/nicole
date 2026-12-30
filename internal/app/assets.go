package app

import (
	"bytes"
	"cmp"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"maps"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/transfer"
)

const assetsFolder, maxImageBytes, dropTokenLifetime = "assets", 64 << 20, 10 * time.Second

var (
	assetFileDrop                            = mygo.NewEvent[AssetDrop]("assets:file-drop")
	errNoClipboardImage, errUnsupportedImage = errors.New("assets: no image in the clipboard"), errors.New("assets: unsupported image")
	errAssetsNotFolder, errDropToken         = errors.New("assets: assets is not a regular folder"), errors.New("assets: unknown or expired drop token")
	errAssetNameTaken                        = errors.New("assets: image name already exists")
)

type AssetDrop struct {
	Token       string `json:"token"`
	FolderToken string `json:"folderToken,omitempty"`
	X           int    `json:"x"`
	Y           int    `json:"y"`
}

func newAssetDropHandler(assets *Assets, workspace *Workspace, emit func(AssetDrop) error) func(*mygo.FileDropEvent) {
	return func(drop *mygo.FileDropEvent) {
		if token, ok := assets.acceptDrop(drop.Paths); ok {
			folderToken, _ := workspace.acceptFolderDrop(drop.Paths)
			_ = emit(AssetDrop{Token: token, FolderToken: folderToken, X: drop.X, Y: drop.Y})
		}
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
func (systemClipboard) Files() ([]string, error) { return mygo.Clipboard.ReadFiles() }
func (systemClipboard) Text() string             { return mygo.Clipboard.ReadText() }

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
func (s *dropTokenStore[T]) pruneLocked(now time.Time) {
	maps.DeleteFunc(s.entries, func(_ string, e dropTokenEntry[T]) bool { return !now.Before(e.expires) })
}
func (s *dropTokenStore[T]) add(now time.Time, value T) (string, bool) {
	token, err := randomHex(16)
	if err != nil {
		return "", false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.pruneLocked(now)
	s.entries[token] = dropTokenEntry[T]{value: value, expires: now.Add(dropTokenLifetime)}
	return token, true
}
func (s *dropTokenStore[T]) take(now time.Time, token string) (T, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.pruneLocked(now)
	entry, ok := s.entries[token]
	delete(s.entries, token)
	return entry.value, ok
}

type Assets struct {
	workspace *Workspace
	now       func() time.Time
	clipboard clipboardSource
	write     func(*os.Root, string, []byte) error
	drops     *dropTokenStore[[]string]
}
type pendingImage struct {
	base, ext string
	data      []byte
}

func NewAssets(workspace *Workspace) *Assets {
	return &Assets{workspace: workspace, now: time.Now, clipboard: systemClipboard{}, write: writeNewWorkspaceFile, drops: newDropTokenStore[[]string]()}
}
func (a *Assets) ReadClipboardText() string { return a.clipboard.Text() }
func (a *Assets) acceptDrop(paths []string) (string, bool) {
	if len(paths) == 0 {
		return "", false
	}
	return a.drops.add(a.now(), slices.Clone(paths))
}
func (a *Assets) PasteImage(docPath string, generation int) ([]SavedImage, error) {
	if _, err := a.workspace.currentRoot(generation); err != nil {
		return nil, err
	}
	if files, err := a.clipboard.Files(); err == nil && len(files) > 0 {
		pending, err := readImages(files)
		if err != nil || len(pending) == 0 {
			return nil, cmpError(err, errNoClipboardImage)
		}
		return a.saveImages(generation, docPath, pending)
	}
	data, err := a.clipboard.Image()
	if err != nil || len(data) == 0 {
		return nil, cmpError(err, errNoClipboardImage)
	}
	if len(data) > maxImageBytes || !bytes.HasPrefix(data, []byte("\x89PNG\r\n\x1a\n")) {
		return nil, fmt.Errorf("%w: invalid clipboard PNG", errUnsupportedImage)
	}
	return a.saveImages(generation, docPath, []pendingImage{{ext: ".png", data: data}})
}
func (a *Assets) ImportImages(docPath string, generation int, dropToken string) ([]SavedImage, error) {
	if _, err := a.workspace.currentRoot(generation); err != nil {
		return nil, err
	}
	paths, ok := a.drops.take(a.now(), dropToken)
	if !ok {
		return nil, errDropToken
	}
	pending, err := readImages(paths)
	if err != nil || len(pending) == 0 {
		return []SavedImage{}, err
	}
	return a.saveImages(generation, docPath, pending)
}
func (a *Assets) saveImages(generation int, docPath string, pending []pendingImage) ([]SavedImage, error) {
	return withRoot(a.workspace, generation, true, func(root string, rootFS *os.Root) ([]SavedImage, error) {
		if _, err := resolveExistingFile(root, docPath); err != nil {
			return nil, err
		}
		info, err := rootFS.Lstat(assetsFolder)
		if errors.Is(err, fs.ErrNotExist) {
			if err = rootFS.Mkdir(assetsFolder, 0o777); errors.Is(err, fs.ErrExist) {
				err = nil
			}
			info, _ = rootFS.Lstat(assetsFolder)
		}
		if err != nil || !isRegularDirInfo(info) {
			return nil, cmpError(err, fmt.Errorf("%w: %q", errAssetsNotFolder, assetsFolder))
		}
		images := make([]SavedImage, 0, len(pending))
		rollback := func(err error) ([]SavedImage, error) {
			for _, w := range images {
				_ = rootFS.Remove(filepath.FromSlash(w.Path))
			}
			return nil, err
		}
		for _, img := range pending {
			var saved SavedImage
			for suffix := 1; suffix <= 1000 && saved.Path == ""; suffix++ {
				base := cmp.Or(img.base, "image-"+a.now().Format("20060102-150405"))
				if suffix > 1 {
					base = fmt.Sprintf("%s-%d", base, suffix)
				}
				target := path.Join(assetsFolder, base+img.ext)
				if err := a.write(rootFS, target, img.data); errors.Is(err, errAssetNameTaken) {
					continue
				} else if err != nil {
					return rollback(err)
				}
				mdPath, err := markdownImagePath(docPath, target)
				if err != nil {
					_ = rootFS.Remove(filepath.FromSlash(target))
					return rollback(err)
				}
				saved = SavedImage{Path: target, Markdown: "![](" + mdPath + ")"}
			}
			if saved.Path == "" {
				return rollback(fmt.Errorf("assets: too many files named %q", img.base))
			}
			images = append(images, saved)
		}
		return images, nil
	})
}
func readImages(sources []string) (pending []pendingImage, err error) {
	for _, src := range sources {
		if ext := strings.ToLower(filepath.Ext(src)); imageContentTypes[ext] != "" {
			data, err := readImageFile(src, ext)
			if err != nil {
				return nil, err
			}
			pending = append(pending, pendingImage{sanitizeImageBase(strings.TrimSuffix(filepath.Base(src), filepath.Ext(src))), ext, data})
		}
	}
	return pending, nil
}
func readVerifiedLocalFile(source string, maxBytes int64, allowEmpty bool, errWrap error) ([]byte, error) {
	info, err := os.Lstat(source)
	if err != nil || !isRegularFileInfo(info) {
		return nil, cmpError(err, fmt.Errorf("%w: %q is not a regular file", errWrap, source))
	}
	inRange := func(n int64) bool { return (allowEmpty || n > 0) && (maxBytes <= 0 || n <= maxBytes) }
	if !inRange(info.Size()) {
		return nil, fmt.Errorf("%w: %q size out of range", errWrap, source)
	}
	file, err := os.OpenFile(source, os.O_RDONLY|searchOpenNonblock, 0)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	if statInfo, err := file.Stat(); err != nil || !os.SameFile(info, statInfo) || !statInfo.Mode().IsRegular() {
		return nil, cmpError(err, fmt.Errorf("%w: %q changed during read", errWrap, source))
	}
	reader := io.Reader(file)
	if maxBytes > 0 {
		reader = io.LimitReader(file, maxBytes+1)
	}
	data, err := io.ReadAll(reader)
	if err != nil || !inRange(int64(len(data))) {
		return nil, cmpError(err, fmt.Errorf("%w: %q size out of range", errWrap, source))
	}
	if postInfo, err := os.Lstat(source); err != nil || !os.SameFile(info, postInfo) {
		return nil, fmt.Errorf("%w: %q changed during read", errWrap, source)
	}
	return data, nil
}
func readImageFile(source, ext string) ([]byte, error) {
	data, err := readVerifiedLocalFile(source, maxImageBytes, true, errUnsupportedImage)
	if err == nil && ((ext == ".svg" && !isSVG(data)) || (ext != ".svg" && !strings.HasPrefix(http.DetectContentType(data), "image/"))) {
		err = fmt.Errorf("%w: %q", errUnsupportedImage, source)
	}
	return data, err
}
func isSVG(data []byte) bool {
	skipXML := func(d []byte) (int, bool) {
		if bytes.HasPrefix(d, []byte("<!--")) {
			end := bytes.Index(d[4:], []byte("-->"))
			b := d[4 : 4+max(0, end)]
			if end >= 0 && !bytes.HasPrefix(b, []byte(">")) && !bytes.HasPrefix(b, []byte("->")) && !bytes.HasSuffix(b, []byte("-")) && !bytes.Contains(b, []byte("--")) {
				return 7 + end, true
			}
		} else if bytes.HasPrefix(d, []byte("<?")) {
			if end := bytes.Index(d[2:], []byte("?>")); end >= 0 && bytes.IndexAny(d[2:2+end], "<>") < 0 {
				return 4 + end, true
			}
		}
		return 0, false
	}
	hasFold := func(d []byte, p string) bool { return len(d) >= len(p) && bytes.EqualFold(d[:len(p)], []byte(p)) }
	isWS := func(b byte) bool { return strings.IndexByte(" \t\r\n", b) >= 0 }
	data = bytes.TrimSpace(bytes.TrimPrefix(data, []byte("\xef\xbb\xbf")))
	for {
		if hasFold(data, "<?xml") || bytes.HasPrefix(data, []byte("<!--")) {
			if hasFold(data, "<?xml") && (len(data) <= 5 || (!isWS(data[5]) && !bytes.HasPrefix(data[5:], []byte("?>")))) {
				return false
			}
			n, ok := skipXML(data)
			if !ok {
				return false
			}
			data = bytes.TrimSpace(data[n:])
			continue
		}
		if !hasFold(data, "<!doctype") {
			return hasFold(data, "<svg") && len(data) > 4 && (data[4] == '>' || data[4] == '/' || isWS(data[4]))
		}
		if len(data) <= 9 || !isWS(data[9]) {
			return false
		}
		i := 10
		for i < len(data) && isWS(data[i]) {
			i++
		}
		if !hasFold(data[i:], "svg") || i+3 >= len(data) || (!isWS(data[i+3]) && data[i+3] != '[' && data[i+3] != '>') {
			return false
		}
		inBracket, seenBracket, quote, closed := false, false, byte(0), false
		for i += 3; i < len(data) && !closed; i++ {
			b := data[i]
			if quote != 0 {
				if !inBracket && (b == '<' || b == '>') {
					return false
				} else if b == quote {
					quote = 0
				}
			} else if inBracket && (bytes.HasPrefix(data[i:], []byte("<!--")) || bytes.HasPrefix(data[i:], []byte("<?"))) {
				n, ok := skipXML(data[i:])
				if !ok {
					return false
				}
				i += n - 1
			} else if b == '"' || b == '\'' {
				quote = b
			} else if b == '[' && !inBracket && !seenBracket {
				inBracket, seenBracket = true, true
			} else if b == ']' && inBracket {
				inBracket = false
			} else if b == '>' && !inBracket {
				data, closed = bytes.TrimSpace(data[i+1:]), true
			} else if b == '[' || b == ']' || (b == '<' && !inBracket) {
				return false
			}
		}
		if !closed {
			return false
		}
	}
}
func sanitizeImageBase(name string) string {
	var b strings.Builder
	dash := false
	for _, r := range name {
		if !(r < 0x20 || r == 0x7f || r == ' ' || strings.ContainsRune(`/\:*?"<>|`, r)) {
			b.WriteRune(r)
			dash = false
		} else if !dash {
			b.WriteByte('-')
			dash = true
		}
	}
	runes := []rune(strings.Trim(b.String(), " .-"))
	return strings.TrimRight(string(runes[:min(len(runes), 60)]), " .-")
}
func markdownImagePath(docPath, imagePath string) (string, error) {
	rel, err := filepath.Rel(filepath.Dir(filepath.FromSlash(docPath)), filepath.FromSlash(imagePath))
	parts := strings.Split(filepath.ToSlash(rel), "/")
	for i, part := range parts {
		parts[i] = encodePathSegmentLikeJS(part)
	}
	return strings.Join(parts, "/"), err
}
func openExistingImage(root, rel string) (string, *os.File, fs.FileInfo, error) {
	target, err := resolveExistingPath(root, rel, func(p string) error {
		return validateVisibleWorkspacePath(p, func(n string) bool { _, ok := imageContentType(n); return ok }, errUnsupportedImage)
	})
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
	if err != nil || !info.Mode().IsRegular() {
		_ = file.Close()
		return "", nil, nil, cmpError(err, fmt.Errorf("%w: %q", errNotRegular, rel))
	}
	return target, file, info, nil
}

type newFileHooks struct {
	link         func(*os.Root, string, string) error
	remove, sync func(*os.Root, string) error
}

func defaultNewFileHooks() newFileHooks {
	return newFileHooks{link: (*os.Root).Link, remove: (*os.Root).Remove, sync: syncRootDirectory}
}
func writeNewWorkspaceFile(root *os.Root, target string, data []byte) error {
	return writeNewWorkspaceFileWithHooks(root, target, data, defaultNewFileHooks())
}
func writeNewWorkspaceFileWithHooks(root *os.Root, target string, data []byte, hooks newFileHooks) (err error) {
	dir, targetPath := path.Dir(target), filepath.FromSlash(target)
	tempPath, err := createRootTempFileWithMode(root, dir, data, 0, hooks.remove)
	if err != nil {
		return err
	}
	defer func() {
		if err != nil {
			_ = hooks.remove(root, tempPath)
		}
	}()
	wrapExist := func(e error) error {
		if errors.Is(e, fs.ErrExist) {
			return fmt.Errorf("%w: %v", errAssetNameTaken, e)
		}
		return e
	}
	if err = hooks.link(root, tempPath, targetPath); err != nil {
		if !hardLinkUnsupported(err) {
			return wrapExist(err)
		}
		if rErr := hooks.remove(root, tempPath); rErr != nil {
			log.Printf("assets: remove temporary file %q before fallback: %v", tempPath, rErr)
		}
		file, oErr := root.OpenFile(targetPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o666)
		if oErr != nil {
			return wrapExist(oErr)
		}
		if err = writeChmodAndSyncFile(file, data, 0, false); err != nil {
			_ = root.Remove(targetPath)
			return err
		}
	} else if rErr := hooks.remove(root, tempPath); rErr != nil {
		log.Printf("assets: remove temporary file %q after publishing %q: %v", tempPath, target, rErr)
	}
	if sErr := hooks.sync(root, dir); sErr != nil {
		log.Printf("assets: sync %q after publishing %q: %v", dir, target, sErr)
	}
	return nil
}
