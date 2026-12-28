package app

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"strings"
	"unicode/utf8"
)

const (
	previewKindImage = "image"
	previewKindText  = "text"
	previewKindTable = "table"
	previewKindNone  = "none"

	openPolicyDirect  = "direct"
	openPolicyConfirm = "confirm"
	openPolicyBlocked = "blocked"

	previewTextStatusOK          = "ok"
	previewTextStatusTooLarge    = "tooLarge"
	previewTextStatusBinary      = "binary"
	previewTextStatusInvalidUTF8 = "invalidUtf8"
	previewTextStatusUnsupported = "unsupported"

	maxPreviewTextBytes int64 = 512 * 1024
)

type PreviewFileInfo struct {
	Path        string `json:"path"`
	Name        string `json:"name"`
	Size        int64  `json:"size"`
	IsMarkdown  bool   `json:"isMarkdown"`
	PreviewKind string `json:"previewKind"`
	OpenPolicy  string `json:"openPolicy"`
}

type PreviewTextResult struct {
	Status     string `json:"status"`
	Size       int64  `json:"size"`
	OpenPolicy string `json:"openPolicy"`
	Content    string `json:"content"`
}

var sensitivePreviewExtensions = map[string]bool{
	".pem": true, ".key": true, ".p12": true, ".pfx": true, ".jks": true,
	".keystore": true, ".kdbx": true, ".gpg": true, ".pgp": true, ".age": true,
	".der": true, ".csr": true, ".ovpn": true, ".rdp": true, ".mobileprovision": true,
}

var sensitivePreviewFileNames = map[string]bool{
	"id_rsa": true, "id_dsa": true, "id_ecdsa": true, "id_ed25519": true, "id_xmss": true,
	"kubeconfig": true, "bunfig.toml": true, "pip.conf": true, "pip.ini": true, "nuget.config": true,
	".npmrc": true, ".yarnrc": true, ".yarnrc.yml": true, ".yarnrc.yaml": true,
	".pypirc": true, ".netrc": true, ".pgpass": true, ".my.cnf": true, ".s3cfg": true, ".htpasswd": true,
}

var allowedPreviewDotfiles = map[string]bool{
	".gitignore": true, ".gitattributes": true, ".gitmodules": true,
	".editorconfig": true, ".browserslistrc": true, ".npmignore": true, ".vscodeignore": true,
	".prettierrc": true, ".prettierrc.json": true, ".prettierrc.yml": true, ".prettierrc.yaml": true,
	".prettierrc.cjs": true, ".prettierrc.mjs": true, ".prettierignore": true,
	".eslintrc": true, ".eslintrc.json": true, ".eslintrc.yml": true, ".eslintrc.yaml": true, ".eslintignore": true,
	".stylelintrc": true, ".stylelintrc.json": true,
	".dockerignore": true, ".nvmrc": true, ".node-version": true, ".python-version": true,
	".ruby-version": true, ".tool-versions": true, ".oxfmtrc.json": true, ".oxlintrc.json": true,
}

var allowedExtensionlessPreviewFiles = map[string]bool{
	"license": true, "copying": true, "notice": true, "authors": true, "changelog": true,
	"makefile": true, "gnumakefile": true, "dockerfile": true, "containerfile": true,
	"justfile": true, "procfile": true, "brewfile": true, "gemfile": true, "rakefile": true, "vagrantfile": true,
}

var allowedTextPreviewExtensions = map[string]bool{
	".txt": true, ".log": true, ".json": true, ".jsonc": true, ".json5": true,
	".yaml": true, ".yml": true, ".toml": true, ".ini": true, ".conf": true, ".cfg": true, ".properties": true,
	".xml": true, ".xsd": true, ".xsl": true, ".plist": true,
	".css": true, ".scss": true, ".sass": true, ".less": true,
	".html": true, ".htm": true, ".xhtml": true,
	".js": true, ".mjs": true, ".cjs": true, ".ts": true, ".mts": true, ".cts": true,
	".jsx": true, ".tsx": true, ".vue": true, ".svelte": true, ".astro": true,
	".go": true, ".mod": true, ".sum": true, ".py": true, ".pyi": true, ".rs": true, ".rb": true,
	".java": true, ".kt": true, ".kts": true, ".c": true, ".h": true, ".cc": true, ".cpp": true, ".cxx": true, ".hpp": true, ".hxx": true,
	".cs": true, ".swift": true, ".m": true, ".mm": true, ".php": true,
	".sh": true, ".bash": true, ".zsh": true, ".fish": true, ".ps1": true, ".bat": true, ".cmd": true,
	".sql": true, ".graphql": true, ".gql": true, ".proto": true, ".tf": true, ".hcl": true,
	".lua": true, ".r": true, ".dart": true, ".scala": true, ".ex": true, ".exs": true, ".erl": true, ".clj": true,
	".zig": true, ".nim": true, ".nix": true, ".tex": true, ".bib": true, ".rst": true, ".adoc": true, ".org": true,
	".diff": true, ".patch": true,
}

func openPolicyFor(name string, info fs.FileInfo) string {
	switch classifyOpenAction(name, info) {
	case openDirectly:
		return openPolicyDirect
	case openRejected:
		return openPolicyBlocked
	default:
		return openPolicyConfirm
	}
}

func isSensitivePreviewFile(lowerBase string) bool {
	if lowerBase == ".env" || strings.HasPrefix(lowerBase, ".env.") || strings.HasSuffix(lowerBase, ".env") || lowerBase == ".envrc" {
		return true
	}
	if strings.HasSuffix(lowerBase, ".tfstate") || strings.Contains(lowerBase, ".tfstate.") ||
		strings.HasSuffix(lowerBase, ".tfvars") || strings.HasSuffix(lowerBase, ".tfvars.json") {
		return true
	}
	if sensitivePreviewFileNames[lowerBase] {
		return true
	}
	return sensitivePreviewExtensions[strings.ToLower(path.Ext(lowerBase))]
}

func isVisiblePreviewDirectoryPath(rel string) bool {
	if validateTreePath(rel) != nil {
		return false
	}
	dir := path.Dir(rel)
	if dir == "." {
		return true
	}
	for _, part := range strings.Split(dir, "/") {
		if ignoredFolder(part) {
			return false
		}
	}
	return true
}

func classifyWorkspacePreviewKind(rel string) string {
	if !isVisiblePreviewDirectoryPath(rel) {
		return previewKindNone
	}
	base := path.Base(rel)
	if isMarkdownName(base) {
		return previewKindNone
	}
	if _, ok := imageContentType(base); ok {
		return previewKindImage
	}
	lower := strings.ToLower(base)
	if isSensitivePreviewFile(lower) {
		return previewKindNone
	}
	if strings.HasPrefix(lower, ".") {
		if allowedPreviewDotfiles[lower] {
			return previewKindText
		}
		return previewKindNone
	}
	ext := strings.ToLower(path.Ext(lower))
	if ext == ".csv" || ext == ".tsv" {
		return previewKindTable
	}
	if allowedExtensionlessPreviewFiles[lower] || allowedTextPreviewExtensions[ext] {
		return previewKindText
	}
	return previewKindNone
}

func validateVisibleAnyPath(rel string) error {
	if err := validateTreePath(rel); err != nil {
		return err
	}
	dir := path.Dir(rel)
	if dir == "." {
		return nil
	}
	for _, part := range strings.Split(dir, "/") {
		if ignoredFolder(part) {
			return fmt.Errorf("%w: %q", errIgnoredFolder, rel)
		}
	}
	return nil
}

func openVerifiedParentDir(root *os.Root, rel string) (*os.Root, string, func(), error) {
	parts := strings.Split(rel, "/")
	current := root
	var owned []*os.Root
	cleanup := func() {
		for i := len(owned) - 1; i >= 0; i-- {
			_ = owned[i].Close()
		}
	}
	for _, part := range parts[:len(parts)-1] {
		before, err := current.Lstat(part)
		if err != nil {
			cleanup()
			return nil, "", nil, err
		}
		if before.Mode()&fs.ModeSymlink != 0 {
			cleanup()
			return nil, "", nil, fmt.Errorf("%w: %q", errSymlinkEntry, rel)
		}
		if !before.IsDir() {
			cleanup()
			return nil, "", nil, fmt.Errorf("%w: %q", errNotFolder, rel)
		}
		next, err := openVerifiedDir(current, part)
		if err != nil {
			cleanup()
			if errors.Is(err, errVerifiedNotDir) || errors.Is(err, errVerifiedDirChanged) {
				return nil, "", nil, fmt.Errorf("%w: %q", errSymlinkEntry, rel)
			}
			return nil, "", nil, err
		}
		owned = append(owned, next)
		current = next
	}
	return current, parts[len(parts)-1], cleanup, nil
}

func statVerifiedRegularFile(root *os.Root, rel string) (fs.FileInfo, error) {
	parent, name, cleanup, err := openVerifiedParentDir(root, rel)
	if err != nil {
		return nil, err
	}
	defer cleanup()

	info, err := parent.Lstat(name)
	if err != nil {
		return nil, err
	}
	if info.Mode()&fs.ModeSymlink != 0 {
		return nil, fmt.Errorf("%w: %q", errSymlinkEntry, rel)
	}
	if !info.Mode().IsRegular() {
		return nil, fmt.Errorf("%w: %q", errNotRegular, rel)
	}
	return info, nil
}

func (w *Workspace) inspectFile(rel string, generation int, visibleOnly bool) (PreviewFileInfo, error) {
	root, err := w.currentRoot(generation)
	if err != nil {
		return PreviewFileInfo{}, err
	}
	if visibleOnly {
		if err := validateVisibleAnyPath(rel); err != nil {
			return PreviewFileInfo{}, err
		}
	} else {
		if err := validateTreePath(rel); err != nil {
			return PreviewFileInfo{}, err
		}
	}
	rootFS, err := os.OpenRoot(root)
	if err != nil {
		return PreviewFileInfo{}, err
	}
	defer rootFS.Close()

	info, err := statVerifiedRegularFile(rootFS, rel)
	if err != nil {
		return PreviewFileInfo{}, err
	}
	base := path.Base(rel)
	isMarkdown := isMarkdownName(base)
	previewKind := previewKindNone
	if !isMarkdown {
		previewKind = classifyWorkspacePreviewKind(rel)
	}
	return PreviewFileInfo{
		Path:        rel,
		Name:        base,
		Size:        info.Size(),
		IsMarkdown:  isMarkdown,
		PreviewKind: previewKind,
		OpenPolicy:  openPolicyFor(base, info),
	}, nil
}

func (w *Workspace) InspectVisibleFile(rel string, generation int) (PreviewFileInfo, error) {
	return w.inspectFile(rel, generation, true)
}

func (w *Workspace) InspectTreeFile(rel string, generation int) (PreviewFileInfo, error) {
	return w.inspectFile(rel, generation, false)
}

func (w *Workspace) ReadPreviewText(rel string, generation int) (PreviewTextResult, error) {
	root, err := w.currentRoot(generation)
	if err != nil {
		return PreviewTextResult{}, err
	}
	if err := validateVisibleAnyPath(rel); err != nil {
		return PreviewTextResult{}, err
	}
	rootFS, err := os.OpenRoot(root)
	if err != nil {
		return PreviewTextResult{}, err
	}
	defer rootFS.Close()

	parent, name, cleanup, err := openVerifiedParentDir(rootFS, rel)
	if err != nil {
		return PreviewTextResult{}, err
	}
	defer cleanup()

	before, err := parent.Lstat(name)
	if err != nil {
		return PreviewTextResult{}, err
	}
	if before.Mode()&fs.ModeSymlink != 0 {
		return PreviewTextResult{}, fmt.Errorf("%w: %q", errSymlinkEntry, rel)
	}
	if !before.Mode().IsRegular() {
		return PreviewTextResult{}, fmt.Errorf("%w: %q", errNotRegular, rel)
	}

	policy := openPolicyFor(name, before)
	kind := classifyWorkspacePreviewKind(rel)
	if kind != previewKindText && kind != previewKindTable {
		return PreviewTextResult{
			Status:     previewTextStatusUnsupported,
			Size:       before.Size(),
			OpenPolicy: policy,
		}, nil
	}
	if before.Size() > maxPreviewTextBytes {
		return PreviewTextResult{
			Status:     previewTextStatusTooLarge,
			Size:       before.Size(),
			OpenPolicy: policy,
		}, nil
	}

	file, err := openSearchFile(parent, name)
	if err != nil {
		return PreviewTextResult{}, err
	}
	defer file.Close()

	opened, err := file.Stat()
	if err != nil {
		return PreviewTextResult{}, err
	}
	after, err := parent.Lstat(name)
	if err != nil {
		return PreviewTextResult{}, err
	}
	if !opened.Mode().IsRegular() || after.Mode()&fs.ModeSymlink != 0 ||
		!after.Mode().IsRegular() || !os.SameFile(before, opened) ||
		!os.SameFile(opened, after) {
		return PreviewTextResult{}, fmt.Errorf("%w: %q", errVerifiedFileChanged, rel)
	}

	policy = openPolicyFor(name, opened)
	if opened.Size() > maxPreviewTextBytes {
		return PreviewTextResult{
			Status:     previewTextStatusTooLarge,
			Size:       opened.Size(),
			OpenPolicy: policy,
		}, nil
	}

	data, err := io.ReadAll(io.LimitReader(file, maxPreviewTextBytes+1))
	if err != nil {
		return PreviewTextResult{}, err
	}
	postAfter, err := parent.Lstat(name)
	if err != nil || postAfter.Mode()&fs.ModeSymlink != 0 ||
		!postAfter.Mode().IsRegular() || !os.SameFile(opened, postAfter) {
		return PreviewTextResult{}, fmt.Errorf("%w: %q", errVerifiedFileChanged, rel)
	}
	if int64(len(data)) > maxPreviewTextBytes {
		size := opened.Size()
		if int64(len(data)) > size {
			size = int64(len(data))
		}
		return PreviewTextResult{
			Status:     previewTextStatusTooLarge,
			Size:       size,
			OpenPolicy: policy,
		}, nil
	}

	if hasUTF16BOM(data) {
		return PreviewTextResult{
			Status:     previewTextStatusInvalidUTF8,
			Size:       opened.Size(),
			OpenPolicy: policy,
		}, nil
	}
	if bytes.IndexByte(data, 0) != -1 {
		return PreviewTextResult{
			Status:     previewTextStatusBinary,
			Size:       opened.Size(),
			OpenPolicy: policy,
		}, nil
	}
	if !utf8.Valid(data) {
		return PreviewTextResult{
			Status:     previewTextStatusInvalidUTF8,
			Size:       opened.Size(),
			OpenPolicy: policy,
		}, nil
	}

	stripped := bytes.TrimPrefix(data, []byte{0xEF, 0xBB, 0xBF})
	normalized := strings.ReplaceAll(strings.ReplaceAll(string(stripped), "\r\n", "\n"), "\r", "\n")
	return PreviewTextResult{
		Status:     previewTextStatusOK,
		Size:       opened.Size(),
		OpenPolicy: policy,
		Content:    normalized,
	}, nil
}

func hasUTF16BOM(data []byte) bool {
	if len(data) < 2 {
		return false
	}
	return (data[0] == 0xFF && data[1] == 0xFE) || (data[0] == 0xFE && data[1] == 0xFF)
}
