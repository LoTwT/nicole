package app

import (
	"bytes"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"strings"
	"unicode/utf8"
)

const (
	previewKindImage, previewKindText, previewKindTable, previewKindNone                                                                = "image", "text", "table", "none"
	openPolicyDirect, openPolicyConfirm, openPolicyBlocked                                                                              = "direct", "confirm", "blocked"
	previewTextStatusOK, previewTextStatusTooLarge, previewTextStatusBinary, previewTextStatusInvalidUTF8, previewTextStatusUnsupported = "ok", "tooLarge", "binary", "invalidUtf8", "unsupported"
	maxPreviewTextBytes                                                                                                                 = int64(512 * 1024)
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

var (
	sensitivePreviewExtensions       = stringSet(".pem .key .p12 .pfx .jks .keystore .kdbx .gpg .pgp .age .der .csr .ovpn .rdp .mobileprovision")
	sensitivePreviewFileNames        = stringSet("id_rsa id_dsa id_ecdsa id_ed25519 id_xmss kubeconfig bunfig.toml pip.conf pip.ini nuget.config .npmrc .yarnrc .yarnrc.yml .yarnrc.yaml .pypirc .netrc .pgpass .my.cnf .s3cfg .htpasswd")
	allowedPreviewDotfiles           = stringSet(".gitignore .gitattributes .gitmodules .editorconfig .browserslistrc .npmignore .vscodeignore .prettierrc .prettierrc.json .prettierrc.yml .prettierrc.yaml .prettierrc.cjs .prettierrc.mjs .prettierignore .eslintrc .eslintrc.json .eslintrc.yml .eslintrc.yaml .eslintignore .stylelintrc .stylelintrc.json .dockerignore .nvmrc .node-version .python-version .ruby-version .tool-versions .oxfmtrc.json .oxlintrc.json")
	allowedExtensionlessPreviewFiles = stringSet("license copying notice authors changelog makefile gnumakefile dockerfile containerfile justfile procfile brewfile gemfile rakefile vagrantfile")
	allowedTextPreviewExtensions     = stringSet(".txt .log .json .jsonc .json5 .yaml .yml .toml .ini .conf .cfg .properties .xml .xsd .xsl .plist .css .scss .sass .less .html .htm .xhtml .js .mjs .cjs .ts .mts .cts .jsx .tsx .vue .svelte .astro .go .mod .sum .py .pyi .rs .rb .java .kt .kts .c .h .cc .cpp .cxx .hpp .hxx .cs .swift .m .mm .php .sh .bash .zsh .fish .ps1 .bat .cmd .sql .graphql .gql .proto .tf .hcl .lua .r .dart .scala .ex .exs .erl .clj .zig .nim .nix .tex .bib .rst .adoc .org .diff .patch")
)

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
func classifyWorkspacePreviewKind(rel string) string {
	base := path.Base(rel)
	if validateVisibleAnyPath(rel) != nil || isMarkdownName(base) {
		return previewKindNone
	}
	if _, ok := imageContentType(base); ok {
		return previewKindImage
	}
	lower := strings.ToLower(base)
	ext := strings.ToLower(path.Ext(lower))
	switch {
	case lower == ".env" || strings.HasPrefix(lower, ".env.") || strings.HasSuffix(lower, ".env") || lower == ".envrc" ||
		strings.HasSuffix(lower, ".tfstate") || strings.Contains(lower, ".tfstate.") ||
		strings.HasSuffix(lower, ".tfvars") || strings.HasSuffix(lower, ".tfvars.json") ||
		sensitivePreviewFileNames[lower] || sensitivePreviewExtensions[ext]:
		return previewKindNone
	case strings.HasPrefix(lower, "."):
		if allowedPreviewDotfiles[lower] {
			return previewKindText
		}
	case ext == ".csv" || ext == ".tsv":
		return previewKindTable
	case allowedExtensionlessPreviewFiles[lower] || allowedTextPreviewExtensions[ext]:
		return previewKindText
	}
	return previewKindNone
}
func validateVisibleAnyPath(rel string) error {
	return cmpError(validateTreePath(rel), validateVisibleWorkspacePath(rel, func(string) bool { return true }, nil))
}
func openVerifiedParentDir(root *os.Root, rel string) (*os.Root, string, func(), error) {
	parent, name, cleanup, err := openVerifiedAncestors(root, rel, nil)
	if errors.Is(err, errVerifiedNotFolder) {
		err = fmt.Errorf("%w: %q", errNotFolder, rel)
	} else if errors.Is(err, errVerifiedNotDir) || errors.Is(err, errVerifiedDirChanged) {
		err = fmt.Errorf("%w: %q", errSymlinkEntry, rel)
	}
	return parent, name, cleanup, err
}
func statVerifiedRegularLeaf(root *os.Root, rel string) (*os.Root, string, fs.FileInfo, func(), error) {
	parent, name, cleanup, err := openVerifiedParentDir(root, rel)
	if err != nil {
		return nil, "", nil, nil, err
	}
	info, err := parent.Lstat(name)
	if err != nil || !isRegularFileInfo(info) {
		cleanup()
		if err == nil && info.Mode()&fs.ModeSymlink != 0 {
			err = fmt.Errorf("%w: %q", errSymlinkEntry, rel)
		}
		return nil, "", nil, nil, cmpError(err, fmt.Errorf("%w: %q", errNotRegular, rel))
	}
	return parent, name, info, cleanup, nil
}
func (w *Workspace) inspectFile(rel string, gen int, validate func(string) error) (PreviewFileInfo, error) {
	return withRoot(w, gen, false, func(_ string, rootFS *os.Root) (PreviewFileInfo, error) {
		if err := validate(rel); err != nil {
			return PreviewFileInfo{}, err
		}
		_, name, info, cleanup, err := statVerifiedRegularLeaf(rootFS, rel)
		if err != nil {
			return PreviewFileInfo{}, err
		}
		cleanup()
		isMD, kind := isMarkdownName(name), previewKindNone
		if !isMD {
			kind = classifyWorkspacePreviewKind(rel)
		}
		return PreviewFileInfo{Path: rel, Name: name, Size: info.Size(), IsMarkdown: isMD, PreviewKind: kind, OpenPolicy: openPolicyFor(name, info)}, nil
	})
}
func (w *Workspace) InspectVisibleFile(rel string, gen int) (PreviewFileInfo, error) {
	return w.inspectFile(rel, gen, validateVisibleAnyPath)
}
func (w *Workspace) InspectTreeFile(rel string, gen int) (PreviewFileInfo, error) {
	return w.inspectFile(rel, gen, validateTreePath)
}
func (w *Workspace) ReadPreviewText(rel string, generation int) (PreviewTextResult, error) {
	return withRoot(w, generation, false, func(_ string, rootFS *os.Root) (PreviewTextResult, error) {
		if err := validateVisibleAnyPath(rel); err != nil {
			return PreviewTextResult{}, err
		}
		parent, name, before, cleanup, err := statVerifiedRegularLeaf(rootFS, rel)
		if err != nil {
			return PreviewTextResult{}, err
		}
		defer cleanup()
		res := func(status string, size int64, pol string) (PreviewTextResult, error) {
			return PreviewTextResult{Status: status, Size: size, OpenPolicy: pol}, nil
		}
		policy := openPolicyFor(name, before)
		if kind := classifyWorkspacePreviewKind(rel); kind != previewKindText && kind != previewKindTable {
			return res(previewTextStatusUnsupported, before.Size(), policy)
		}
		if before.Size() > maxPreviewTextBytes {
			return res(previewTextStatusTooLarge, before.Size(), policy)
		}
		data, opened, err := readVerifiedRegularLeaf(parent, name, maxPreviewTextBytes, nil)
		if err != nil {
			if errors.Is(err, errFileReadLimit) {
				size := before.Size()
				if opened != nil {
					policy, size = openPolicyFor(name, opened), max(size, opened.Size())
				}
				return res(previewTextStatusTooLarge, size, policy)
			}
			if errors.Is(err, errVerifiedNotRegular) || errors.Is(err, errVerifiedFileChanged) {
				return PreviewTextResult{}, fmt.Errorf("%w: %q", errVerifiedFileChanged, rel)
			}
			return PreviewTextResult{}, err
		}
		policy = openPolicyFor(name, opened)
		if (len(data) >= 2 && ((data[0] == 0xFF && data[1] == 0xFE) || (data[0] == 0xFE && data[1] == 0xFF))) || (bytes.IndexByte(data, 0) < 0 && !utf8.Valid(data)) {
			return res(previewTextStatusInvalidUTF8, opened.Size(), policy)
		}
		if bytes.IndexByte(data, 0) >= 0 {
			return res(previewTextStatusBinary, opened.Size(), policy)
		}
		return PreviewTextResult{Status: previewTextStatusOK, Size: opened.Size(), OpenPolicy: policy, Content: normalizeNewlines(string(bytes.TrimPrefix(data, []byte{0xEF, 0xBB, 0xBF})))}, nil
	})
}
