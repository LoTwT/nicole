package app

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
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
	// A screenshot or photo larger than this is more likely a mistake than
	// something the editor should load and hold in memory.
	maxImageBytes = 64 << 20
	// imageNameStampFormat keeps pasted screenshots distinct without random
	// names; collisions within the same second get a numeric suffix.
	imageNameStampFormat = "20060102-150405"

	// dropTokenLifetime bounds how long a page may claim a native file drop.
	// The page receives the token immediately with the drop event.
	dropTokenLifetime = 10 * time.Second
)

var (
	errNoClipboardImage = errors.New("assets: no image in the clipboard")
	errUnsupportedImage = errors.New("assets: unsupported image")
	errAssetsNotFolder  = errors.New("assets: assets is not a regular folder")
	errDropToken        = errors.New("assets: unknown or expired drop token")
	errAssetNameTaken   = errors.New("assets: image name already exists")
)

// AssetDrop tells the page that native files were dropped and names the
// one-time token that lets it import them. FolderToken is set only when the
// drop was exactly one real folder; it lets the page open that folder without
// ever seeing the path. The paths stay in Go.
type AssetDrop struct {
	Token       string `json:"token"`
	FolderToken string `json:"folderToken,omitempty"`
	X           int    `json:"x"`
	Y           int    `json:"y"`
}

// assetFileDrop is emitted to the page after Window.OnFileDrop receives
// paths. The page uses the coordinates to place the insertion.
var assetFileDrop = mygo.NewEvent[AssetDrop]("assets:file-drop")

// newAssetDropHandler turns a native drop into a page event. Paths stay in
// Assets and Workspace; the page receives only one-time tokens and the drop
// position. A single real folder also gets a folder token.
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

// clipboardSource reads image data, local file paths, and plain text from the
// system clipboard. It is an interface so tests never touch the real clipboard.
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

// SavedImage is an image added to the workspace. Path is relative to the
// workspace root; Markdown is the image syntax relative to the document that
// asked for it.
type SavedImage struct {
	Path     string `json:"path"`
	Markdown string `json:"markdown"`
}

type dropTokenEntry[T any] struct {
	value   T
	expires time.Time
}

// dropTokenStore holds one-time expiring native drop payloads keyed by random
// hex tokens. Paths never leave Go; each token expires after dropTokenLifetime
// and can be consumed at most once.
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

// Assets saves images next to the workspace root and reads the system
// clipboard and native file drops in Go, so image bytes and page-untrusted
// paths never cross the IPC boundary. `mygo generate` turns its methods into
// typed functions in src/services/mygo.ts.
type Assets struct {
	workspace *Workspace

	now       func() time.Time
	clipboard clipboardSource
	write     func(*os.Root, string, []byte) error

	drops *dropTokenStore[[]string]
}

// NewAssets returns the image service for workspace.
func NewAssets(workspace *Workspace) *Assets {
	return &Assets{
		workspace: workspace,
		now:       time.Now,
		clipboard: systemClipboard{},
		write:     writeNewWorkspaceFile,
		drops:     newDropTokenStore[[]string](),
	}
}

// acceptDrop stores the paths of a native file drop and returns a one-time
// token for the page. It is called from Window.OnFileDrop, not from the page.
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

// ReadClipboardText returns the current plain-text clipboard content so
// "Paste as Plain Text" works reliably without WebView clipboard permission
// prompts.
func (a *Assets) ReadClipboardText() string {
	return a.clipboard.Text()
}

// PasteImage saves an image from the system clipboard. If the clipboard
// contains local image files, as after copying them in Finder or Explorer,
// those files are imported instead of a bitmap representation. generation is
// the value OpenFolder or OpenDroppedFolder returned for that folder.
func (a *Assets) PasteImage(docPath string, generation int) ([]SavedImage, error) {
	root, err := a.workspace.currentRoot(generation)
	if err != nil {
		return nil, err
	}
	if files, err := a.clipboard.Files(); err == nil && len(files) > 0 {
		// A non-empty file list means the clipboard represents files. Do not
		// fall back to the bitmap in that case: it may render a file icon as
		// if it were the copied image.
		if pending, err := readImages(files); err != nil {
			return nil, err
		} else if len(pending) == 0 {
			return nil, errNoClipboardImage
		} else {
			return a.saveImages(root, docPath, pending)
		}
	}

	data, err := a.clipboard.Image()
	if err != nil {
		return nil, err
	}
	if len(data) == 0 {
		return nil, errNoClipboardImage
	}
	if !bytes.HasPrefix(data, []byte("\x89PNG\r\n\x1a\n")) {
		return nil, fmt.Errorf("%w: clipboard data is not PNG", errUnsupportedImage)
	}
	return a.saveImages(root, docPath, []pendingImage{{base: "", ext: ".png", data: data}})
}

// ImportImages copies the image files of a native drop into the workspace's
// assets folder. The page passes the one-time drop token instead of paths, so
// it cannot make Go read a file the user did not drop. Files without an image
// extension are ignored.
func (a *Assets) ImportImages(docPath string, generation int, dropToken string) ([]SavedImage, error) {
	root, err := a.workspace.currentRoot(generation)
	if err != nil {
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
	return a.saveImages(root, docPath, pending)
}

// saveImages validates the document once, then writes every image. All
// sources are read before the first write; a failed write removes images
// already added by this call, so a rejected batch leaves no partial batch.
func (a *Assets) saveImages(root, docPath string, pending []pendingImage) ([]SavedImage, error) {
	// The caller-visible path defines the relative Markdown base. Resolving it
	// only validates the document; a symlink must not change the base.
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

// ensureAssetsFolder creates the assets folder when it is missing. A symlink
// is refused: writes must land in a real folder below the workspace, not
// wherever a link points.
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

// readImages filters sources by extension and reads every image before any
// file is written. Source symlinks are refused: a dropped link must not make
// Go read a file outside the user's selection.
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

func readImageFile(source, ext string) ([]byte, error) {
	info, err := os.Lstat(source)
	if err != nil {
		return nil, err
	}
	if info.Mode()&fs.ModeSymlink != 0 {
		return nil, fmt.Errorf("%w: %q is a symbolic link", errUnsupportedImage, source)
	}
	if !info.Mode().IsRegular() {
		return nil, fmt.Errorf("%w: %q is not a file", errUnsupportedImage, source)
	}
	if info.Size() > maxImageBytes {
		return nil, fmt.Errorf("%w: %q is too large", errUnsupportedImage, source)
	}
	data, err := os.ReadFile(source)
	if err != nil {
		return nil, err
	}
	if !looksLikeImage(data, ext) {
		return nil, fmt.Errorf("%w: %q", errUnsupportedImage, source)
	}
	return data, nil
}

// looksLikeImage rejects files whose extension claims an image but whose
// bytes are something else. SVG is text, so its root element is checked after
// any BOM, XML declaration and comments.
func looksLikeImage(data []byte, ext string) bool {
	if ext == ".svg" {
		return isSVG(data)
	}
	return strings.HasPrefix(http.DetectContentType(data), "image/")
}

func isSVG(data []byte) bool {
	data = bytes.TrimPrefix(data, []byte("\xef\xbb\xbf"))
	data = bytes.TrimSpace(data)
	for {
		lower := bytes.ToLower(data)
		switch {
		case bytes.HasPrefix(lower, []byte("<?xml")):
			end := bytes.Index(data, []byte("?>"))
			if end < 0 {
				return false
			}
			data = bytes.TrimSpace(data[end+2:])
		case bytes.HasPrefix(data, []byte("<!--")):
			end := bytes.Index(data, []byte("-->"))
			if end < 0 {
				return false
			}
			data = bytes.TrimSpace(data[end+3:])
		case bytes.HasPrefix(lower, []byte("<!doctype")):
			end := bytes.IndexByte(data, '>')
			if end < 0 {
				return false
			}
			data = bytes.TrimSpace(data[end+1:])
		default:
			lower = bytes.ToLower(data)
			if !bytes.HasPrefix(lower, []byte("<svg")) {
				return false
			}
			if len(data) == 4 {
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

// sanitizeImageBase keeps dropped file names readable while removing
// characters that are unsafe in paths or awkward in Markdown links. Windows
// reserved characters are removed on every platform so a name behaves the
// same everywhere.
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

// markdownImagePath returns imagePath relative to the folder of docPath, in
// the slash form Markdown uses, with each segment escaped for a link.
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

// resolveExistingImage resolves a path relative to root to an existing image
// below it, after following symlinks inside the workspace. The same checks as
// the Markdown file guard apply: no escaping the root, hidden folders or
// node_modules, and only allowed image extensions.
func resolveExistingImage(root, rel string) (string, error) {
	return resolveExistingPath(root, rel, validateImagePath)
}

func validateImagePath(rel string) error {
	return validateVisibleWorkspacePath(rel, func(name string) bool {
		_, ok := imageContentType(name)
		return ok
	}, errUnsupportedImage)
}

// openExistingImage resolves rel to an allowed image file inside root, opens
// it through os.Root, and verifies that it is a regular file. The caller closes
// the returned file.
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

// writeNewWorkspaceFile writes data to a new file without replacing an
// existing one. The temporary file gets its final bytes first; Link then
// publishes it only when the name is still free. A taken name is reported as
// errAssetNameTaken so the caller can try the next suffix. Filesystems without
// hard links fall back to an exclusive create, which still never replaces a
// file.
func writeNewWorkspaceFile(root *os.Root, target string, data []byte) error {
	return writeNewWorkspaceFileWithHooks(root, target, data, defaultNewFileHooks())
}

// newFileHooks lets tests inject failures at each step after the temporary
// file is complete without making the production path rely on globals.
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
	// The image is already published. Removing the temporary name or syncing
	// the directory cannot undo that, and returning an error here would make
	// the caller roll back earlier images while leaving this target behind.
	// Keep the successful save and leave a diagnostic instead.
	if removeErr := hooks.remove(root, tempPath); removeErr != nil {
		log.Printf("assets: remove temporary file %q after publishing %q: %v", tempPath, target, removeErr)
	}
	if syncErr := hooks.sync(root, dir); syncErr != nil {
		log.Printf("assets: sync %q after publishing %q: %v", dir, target, syncErr)
	}
	return nil
}

// writeNewFileExclusive is the fallback for filesystems that cannot create
// hard links, such as exFAT, FAT, and some SMB/NFS mounts. O_EXCL keeps the
// no-overwrite contract, but the final name exists while data is still being
// written, so a reader can observe a partial image; a failed write removes it.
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
