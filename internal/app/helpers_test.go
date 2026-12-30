package app

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io/fs"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

func requireNoErr(t testing.TB, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func must2[T any](v T, err error) func(testing.TB) T {
	return func(t testing.TB) T {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
}

func requireErr(t testing.TB, err error) {
	t.Helper()
	if err == nil {
		t.Fatal("got nil error, want non-nil")
	}
}

func requireErrIs(t testing.TB, err, target error) {
	t.Helper()
	if !errors.Is(err, target) {
		t.Fatalf("err = %v, want %v", err, target)
	}
}

func requireErrContains(t testing.TB, err error, substr string) {
	t.Helper()
	if err == nil || !strings.Contains(err.Error(), substr) {
		t.Fatalf("err = %v, want containing %q", err, substr)
	}
}

func requireEqual[T comparable](t testing.TB, got, want T) {
	t.Helper()
	if got != want {
		t.Fatalf("got %v, want %v", got, want)
	}
}

func requireDeepEqual[T any](t testing.TB, got, want T) {
	t.Helper()
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %#v, want %#v", got, want)
	}
}

func requireTrue(t testing.TB, ok bool, format string, args ...any) {
	t.Helper()
	if !ok {
		t.Fatalf(format, args...)
	}
}

func resolveTestPath(t testing.TB, p string) string {
	t.Helper()
	return must2(filepath.EvalSymlinks(p))(t)
}

func realTempDir(t testing.TB) string {
	t.Helper()
	return resolveTestPath(t, t.TempDir())
}

func mustMkdirAll(t testing.TB, p string) {
	t.Helper()
	requireNoErr(t, os.MkdirAll(p, 0o755))
}

func mustWriteFile(t testing.TB, name string, content []byte) {
	t.Helper()
	mustMkdirAll(t, filepath.Dir(name))
	requireNoErr(t, os.WriteFile(name, content, 0o644))
}

func mustWriteText(t testing.TB, name, content string) {
	t.Helper()
	mustWriteFile(t, name, []byte(content))
}

func mustWriteFiles(t testing.TB, root string, files map[string]string) {
	t.Helper()
	for rel, body := range files {
		if trimmed, isDir := strings.CutSuffix(rel, "/"); isDir {
			mustMkdirAll(t, filepath.Join(root, filepath.FromSlash(trimmed)))
			continue
		}
		mustWriteText(t, filepath.Join(root, filepath.FromSlash(rel)), body)
	}
}

func mustRemove(t testing.TB, p string) {
	t.Helper()
	requireNoErr(t, os.Remove(p))
}

func mustRemoveAll(t testing.TB, p string) {
	t.Helper()
	requireNoErr(t, os.RemoveAll(p))
}

func mustChmod(t testing.TB, p string, mode os.FileMode) {
	t.Helper()
	requireNoErr(t, os.Chmod(p, mode))
}

func mustReadFile(t testing.TB, p string) []byte {
	t.Helper()
	return must2(os.ReadFile(p))(t)
}

func mustReadText(t testing.TB, p string) string {
	t.Helper()
	return string(mustReadFile(t, p))
}

func mustReadDir(t testing.TB, p string) []os.DirEntry {
	t.Helper()
	return must2(os.ReadDir(p))(t)
}

func mustGlob(t testing.TB, pattern string) []string {
	t.Helper()
	return must2(filepath.Glob(pattern))(t)
}

func requireFileBytes(t testing.TB, p string, want []byte) {
	t.Helper()
	requireDeepEqual(t, mustReadFile(t, p), want)
}

func requireFileText(t testing.TB, p, want string) {
	t.Helper()
	requireEqual(t, mustReadText(t, p), want)
}

func requireNotExist(t testing.TB, p string) {
	t.Helper()
	_, err := os.Lstat(p)
	requireErrIs(t, err, os.ErrNotExist)
}

func requireExists(t testing.TB, p string) os.FileInfo {
	t.Helper()
	return must2(os.Stat(p))(t)
}

func requireNoTempFiles(t testing.TB, root string) {
	t.Helper()
	var leftover []string
	err := filepath.WalkDir(root, func(current string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		name := entry.Name()
		if !entry.IsDir() && (isWorkspaceTempName(name) || (strings.HasPrefix(name, tempFilePrefix) && strings.HasSuffix(name, tempFileSuffix))) {
			rel, _ := filepath.Rel(root, current)
			leftover = append(leftover, rel)
		}
		return nil
	})
	requireNoErr(t, err)
	requireTrue(t, len(leftover) == 0, "uncleaned temp files: %v", leftover)
}

func skipOnWindows(t testing.TB) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("skipped on Windows")
	}
}

func mustSymlink(t testing.TB, target, link string) {
	t.Helper()
	mustMkdirAll(t, filepath.Dir(link))
	if err := os.Symlink(target, link); err != nil {
		if runtime.GOOS == "windows" {
			t.Skipf("symlinks unavailable: %v", err)
		}
		t.Fatal(err)
	}
}

func requireUnixPerms(t testing.TB, p string, want os.FileMode) {
	t.Helper()
	if runtime.GOOS != "windows" {
		requireEqual(t, requireExists(t, p).Mode().Perm(), want)
	}
}

func runConcurrent(n int, fn func(int)) {
	start := make(chan struct{})
	var wg sync.WaitGroup
	wg.Add(n)
	for i := range n {
		go func(idx int) {
			defer wg.Done()
			<-start
			fn(idx)
		}(i)
	}
	close(start)
	wg.Wait()
}

func mustRunConcurrent(t testing.TB, n int, fn func(int) error) {
	t.Helper()
	errs := make([]error, n)
	runConcurrent(n, func(i int) { errs[i] = fn(i) })
	for _, err := range errs {
		requireNoErr(t, err)
	}
}

func openTestWorkspace(t testing.TB, root string) *Workspace {
	t.Helper()
	ws := NewWorkspace()
	if _, err := ws.open(root); err != nil {
		t.Fatalf("open(%q): %v", root, err)
	}
	return ws
}

func newTestWorkspace(t testing.TB, files map[string]string) (*Workspace, string, int) {
	t.Helper()
	root := realTempDir(t)
	if len(files) > 0 {
		mustWriteFiles(t, root, files)
	}
	ws := openTestWorkspace(t, root)
	return ws, ws.openRoot(), ws.openGeneration()
}

func writeTestAssets(t testing.TB, root string, names ...string) {
	t.Helper()
	mustMkdirAll(t, filepath.Join(root, assetsFolder))
	for _, name := range names {
		mustWriteFile(t, filepath.Join(root, assetsFolder, name), testPNG())
	}
}

type systemActionLog struct {
	trashed  []string
	revealed []string
	opened   []string
}

type openConfirmationLog struct {
	calls      int
	name       string
	executable bool
	allow      bool
	err        error
	during     func()
}

func stubOpenConfirmation(t testing.TB, log *openConfirmationLog) {
	t.Helper()
	original := confirmRiskyOpen
	confirmRiskyOpen = func(_ *mygo.Window, name string, executable bool) (bool, error) {
		log.calls++
		log.name = name
		log.executable = executable
		if log.during != nil {
			log.during()
		}
		return log.allow, log.err
	}
	t.Cleanup(func() { confirmRiskyOpen = original })
}

func stubSystemActions(t testing.TB) *systemActionLog {
	t.Helper()
	log := &systemActionLog{}
	origTrash, origReveal, origOpen := trashWorkspaceItem, revealWorkspaceItem, openWorkspaceItem
	trashWorkspaceItem = func(p string) error { log.trashed = append(log.trashed, p); return nil }
	revealWorkspaceItem = func(p string) { log.revealed = append(log.revealed, p) }
	openWorkspaceItem = func(p string) error { log.opened = append(log.opened, p); return nil }
	t.Cleanup(func() {
		trashWorkspaceItem, revealWorkspaceItem, openWorkspaceItem = origTrash, origReveal, origOpen
	})
	return log
}

func referenceRequest(t testing.TB, ws *Workspace, source, name string, updates []WorkspaceReferenceDocument) WorkspaceReferenceRenameRequest {
	t.Helper()
	gen := ws.openGeneration()
	snap := must2(ws.ReadReferenceSnapshot(gen))(t)
	return WorkspaceReferenceRenameRequest{Source: source, Name: name, Generation: gen, Documents: snap.Files, Updates: updates}
}

func testPNG() []byte {
	return append([]byte("\x89PNG\r\n\x1a\n"), []byte("test image")...)
}

func testJPEG() []byte {
	return []byte{0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 'J', 'F', 'I', 'F', 0, 0x01, 0x02, 0x03}
}

type fakeClipboard struct {
	image    []byte
	imageErr error
	files    []string
	filesErr error
	text     string
	onRead   func()
}

func (c fakeClipboard) Image() ([]byte, error) {
	if c.onRead != nil {
		c.onRead()
	}
	return c.image, c.imageErr
}

func (c fakeClipboard) Files() ([]string, error) { return c.files, c.filesErr }
func (c fakeClipboard) Text() string             { return c.text }

func testAssets(ws *Workspace, clipboard clipboardSource) *Assets {
	a := NewAssets(ws)
	a.now = func() time.Time { return time.Date(2026, time.November, 1, 12, 0, 0, 0, time.Local) }
	a.clipboard = clipboard
	return a
}

func pngClipboard() fakeClipboard { return fakeClipboard{image: testPNG()} }

func solidNRGBAImage(width, height int, c color.NRGBA) *image.NRGBA {
	img := image.NewNRGBA(image.Rect(0, 0, width, height))
	for y := range height {
		for x := range width {
			img.SetNRGBA(x, y, c)
		}
	}
	return img
}

func writeSolidPNG(t testing.TB, p string, width, height int, c color.NRGBA) {
	t.Helper()
	var buf bytes.Buffer
	requireNoErr(t, png.Encode(&buf, solidNRGBAImage(width, height, c)))
	mustWriteFile(t, p, buf.Bytes())
}

func injectJPEGExifOrientation(t testing.TB, jpegData []byte, orientation uint16) []byte {
	t.Helper()
	requireTrue(t, len(jpegData) >= 2 && jpegData[0] == 0xff && jpegData[1] == 0xd8, "not a JPEG")
	var tiff bytes.Buffer
	tiff.WriteString("MM")
	for _, v := range []any{uint16(42), uint32(8), uint16(1), uint16(0x0112), uint16(3), uint32(1), orientation, uint16(0), uint32(0)} {
		requireNoErr(t, binary.Write(&tiff, binary.BigEndian, v))
	}
	payload := append([]byte("Exif\x00\x00"), tiff.Bytes()...)
	var out bytes.Buffer
	out.Write(jpegData[:2])
	out.Write([]byte{0xff, 0xe1})
	requireNoErr(t, binary.Write(&out, binary.BigEndian, uint16(len(payload)+2)))
	out.Write(payload)
	out.Write(jpegData[2:])
	return out.Bytes()
}

func imageRequest(state *workspaceState, method, target string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, target, nil)
	rec := httptest.NewRecorder()
	newImageHandler(state, nil).ServeHTTP(rec, req)
	return rec
}

func imageURL(generation int, rel string) string {
	return fmt.Sprintf("nicole-image://localhost/%d/%s", generation, rel)
}

func newTestSettings(t testing.TB) (*settingsStore, string) {
	t.Helper()
	dir := t.TempDir()
	return newSettingsStoreIn(filepath.Join(dir, settingsFileName)), dir
}

func writeSettingsJSON(t testing.TB, filePath string, value any) []byte {
	t.Helper()
	content := append(must2(json.Marshal(value))(t), '\n')
	mustWriteFile(t, filePath, content)
	return content
}

func assertSettingsFileUnchanged(t testing.TB, filePath string, want []byte, context string) {
	t.Helper()
	after := mustReadFile(t, filePath)
	requireTrue(t, bytes.Equal(after, want), "reading %s rewrote the file: %q", context, after)
	backups := mustGlob(t, filePath+corruptBackupMarker+"*")
	requireTrue(t, len(backups) == 0, "%s created a corrupt backup: %q", context, backups)
}

func captureThemeSource(t testing.TB) *[]string {
	t.Helper()
	var applied []string
	original := applyThemeSource
	applyThemeSource = func(theme string) { applied = append(applied, theme) }
	t.Cleanup(func() { applyThemeSource = original })
	return &applied
}

type testSettingsEnv struct {
	t     testing.TB
	store *settingsStore
	svc   *Settings
	dir   string
	file  string
}

func newTestSettingsEnv(t testing.TB) *testSettingsEnv {
	t.Helper()
	store, dir := newTestSettings(t)
	return &testSettingsEnv{t: t, store: store, svc: NewSettings(store), dir: dir, file: filepath.Join(dir, settingsFileName)}
}

func (e *testSettingsEnv) writeRaw(raw string) []byte {
	e.t.Helper()
	b := []byte(raw)
	mustWriteFile(e.t, e.file, b)
	return b
}

func (e *testSettingsEnv) writeJSON(v any) []byte {
	e.t.Helper()
	return writeSettingsJSON(e.t, e.file, v)
}

func (e *testSettingsEnv) readJSONMap() map[string]any {
	e.t.Helper()
	var stored map[string]any
	requireNoErr(e.t, json.Unmarshal(mustReadFile(e.t, e.file), &stored))
	return stored
}

func (e *testSettingsEnv) mustGet() AppSettings {
	e.t.Helper()
	return must2(e.store.get())(e.t)
}

func (e *testSettingsEnv) assertUnchanged(want []byte, ctx string) {
	e.t.Helper()
	assertSettingsFileUnchanged(e.t, e.file, want, ctx)
}

func (s *SingleFileService) grant(p string) (SingleFile, error) {
	file, err := resolveSingleFile(p)
	if err != nil {
		return SingleFile{}, err
	}
	s.mu.Lock()
	s.nextGrant++
	s.grants[file.Path] = s.nextGrant
	s.mu.Unlock()
	return file, nil
}

func acceptOffered(t testing.TB, service *SingleFileService, p string) SingleFile {
	t.Helper()
	return must2(service.AcceptSingleFile(p, service.offer(p)))(t)
}

func newTestRecovery(t testing.TB, root string) (*Workspace, *SingleFileService, *Recovery) {
	t.Helper()
	hashes := newDiskHashes()
	ws := NewWorkspace()
	ws.useDiskHashes(hashes)
	if root != "" {
		must2(ws.open(root))(t)
	}
	singles := NewSingleFileService()
	singles.useDiskHashes(hashes)
	ws.useOpenSingleFiles(singles.grantedPaths)
	rec := NewRecovery(newRecoveryStoreIn(filepath.Join(t.TempDir(), recoveryDirName)), singles, hashes)
	rec.useWorkspace(ws.openRoot, ws.openGeneration)
	return ws, singles, rec
}

func saveTestCopy(t testing.TB, rec *Recovery, cp RecoveryCopy, generation int) string {
	t.Helper()
	return must2(rec.Save(cp, generation))(t)
}

type testRecoveryEnv struct {
	t       testing.TB
	ws      *Workspace
	singles *SingleFileService
	rec     *Recovery
	hashes  *diskHashes
	root    string
	gen     int
}

func newTestRecoveryEnv(t testing.TB, withWS bool, files map[string]string) *testRecoveryEnv {
	t.Helper()
	var root string
	if withWS {
		root = realTempDir(t)
		if len(files) > 0 {
			mustWriteFiles(t, root, files)
		}
	}
	ws, singles, rec := newTestRecovery(t, root)
	return &testRecoveryEnv{
		t:       t,
		ws:      ws,
		singles: singles,
		rec:     rec,
		hashes:  rec.hashes,
		root:    ws.openRoot(),
		gen:     ws.openGeneration(),
	}
}

func (e *testRecoveryEnv) saveWS(rel, text string) string {
	e.t.Helper()
	return saveTestCopy(e.t, e.rec, RecoveryCopy{Kind: recoveryKindWorkspace, Root: e.root, Path: rel, LineEnding: "\n", Text: text}, e.gen)
}

func (e *testRecoveryEnv) saveSingle(abs, text string) string {
	e.t.Helper()
	return saveTestCopy(e.t, e.rec, RecoveryCopy{Kind: recoveryKindSingle, Path: abs, LineEnding: "\n", Text: text}, 0)
}

func (e *testRecoveryEnv) grantSingle(abs, content string) SingleFile {
	e.t.Helper()
	mustWriteText(e.t, abs, content)
	return must2(e.singles.grant(abs))(e.t)
}

func (e *testRecoveryEnv) mustList() RecoveryListing {
	e.t.Helper()
	return must2(e.rec.List(e.ws.openGeneration()))(e.t)
}

func (s *recoveryStore) pruneCorruptLocked() { pruneCorruptBackups(s.dir, "") }

func (s *selfWrites) suppress(root string, event mygo.FileEvent) bool {
	var rootFS *os.Root
	ok := s.suppressWithRoot(root, &rootFS, event)
	if rootFS != nil {
		_ = rootFS.Close()
	}
	return ok
}

func utf16LengthChecked(text string, stop func() bool) (int, error) {
	units, seen := 0, 0
	for _, r := range text {
		if seen%searchCheckInterval == 0 && stop() {
			return 0, errSearchStopped
		}
		seen, units = seen+1, units+runeUTF16Length(r)
	}
	return units, nil
}
