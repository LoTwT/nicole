package app

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"unicode/utf8"
)

const (
	snippetsParentDir = ".nicole"
	snippetsDir       = "snippets"

	snippetMaxFiles      = 100
	snippetMaxFileBytes  = 64 * 1024
	snippetMaxTotalBytes = 1024 * 1024

	snippetIDPrefix = "snippet:"
)

var (
	errSnippetNotDir  = errors.New("workspace: snippet directory is not a regular folder")
	errSnippetChanged = errors.New("workspace: snippet directory changed while reading")
	errSnippetTooMany = errors.New("workspace: too many snippet files")
)

type WorkspaceSnippet struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Body  string `json:"body"`
}

type WorkspaceSnippets struct {
	Snippets []WorkspaceSnippet `json:"snippets"`
	Warnings []string           `json:"warnings"`
}

func (w *Workspace) ListSnippets(generation int) (WorkspaceSnippets, error) {
	root, err := w.currentRoot(generation)
	if err != nil {
		return WorkspaceSnippets{}, err
	}
	rootFS, err := os.OpenRoot(root)
	if err != nil {
		return WorkspaceSnippets{}, err
	}
	defer rootFS.Close()

	stop := func() bool {
		currentRoot, currentGeneration := w.state.snapshot()
		return currentRoot != root || currentGeneration != generation
	}
	snippets, warnings, err := listSnippetsFromRoot(rootFS, stop)
	if err != nil {
		return WorkspaceSnippets{}, err
	}
	if snippets == nil {
		snippets = []WorkspaceSnippet{}
	}
	if warnings == nil {
		warnings = []string{}
	}
	return WorkspaceSnippets{Snippets: snippets, Warnings: warnings}, nil
}

func listSnippetsFromRoot(root *os.Root, stop func() bool) ([]WorkspaceSnippet, []string, error) {
	parent, err := openSnippetDir(root, snippetsParentDir, stop)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, nil, nil
		}
		if errors.Is(err, errWorkspaceChange) {
			return nil, nil, err
		}
		return nil, []string{snippetDirWarning(err)}, nil
	}
	defer parent.Close()

	snippetsRoot, err := openSnippetDir(parent, snippetsDir, stop)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, nil, nil
		}
		if errors.Is(err, errWorkspaceChange) {
			return nil, nil, err
		}
		return nil, []string{snippetDirWarning(err)}, nil
	}
	defer snippetsRoot.Close()

	names, err := snippetFileNames(snippetsRoot, stop)
	if err != nil {
		if errors.Is(err, errWorkspaceChange) || errors.Is(err, errSearchStopped) {
			return nil, nil, errWorkspaceChange
		}
		if errors.Is(err, errSnippetTooMany) {
			return nil, []string{fmt.Sprintf(
				"用户模板目录的 .md 文件超过 %d 个，未加载用户模板",
				snippetMaxFiles,
			)}, nil
		}
		return nil, []string{snippetDirWarning(err)}, nil
	}

	snippets := make([]WorkspaceSnippet, 0, len(names))
	warnings := make([]string, 0)
	total := 0
	for _, name := range names {
		if stop() {
			return nil, nil, errWorkspaceChange
		}
		data, err := readRegularFile(snippetsRoot, name, snippetMaxFileBytes, stop)
		if err != nil {

			if errors.Is(err, errWorkspaceChange) || errors.Is(err, errSearchStopped) {
				return nil, nil, errWorkspaceChange
			}
			warnings = append(warnings, snippetFileWarning(name, err))
			continue
		}
		data = bytes.TrimPrefix(data, []byte{0xEF, 0xBB, 0xBF})
		if !utf8.Valid(data) {
			warnings = append(warnings, fmt.Sprintf("用户模板“%s”不是有效的 UTF-8 文本，已跳过", name))
			continue
		}

		body := normalizeNewlines(string(data))
		if total+len(body) > snippetMaxTotalBytes {
			reason := fmt.Sprintf(
				"用户模板正文合计超过 %d MiB，未加载用户模板",
				snippetMaxTotalBytes/(1024*1024),
			)
			return nil, append([]string{reason}, warnings...), nil
		}
		total += len(body)
		label := strings.TrimSuffix(name, filepath.Ext(name))
		if label == "" {
			label = name
		}
		snippets = append(snippets, WorkspaceSnippet{
			ID:    snippetIDPrefix + name,
			Label: label,
			Body:  body,
		})
	}

	if stop() {
		return nil, nil, errWorkspaceChange
	}
	return snippets, warnings, nil
}

func openSnippetDir(parent *os.Root, name string, stop func() bool) (*os.Root, error) {
	if stop() {
		return nil, errWorkspaceChange
	}
	dir, err := openVerifiedDir(parent, name)
	if err != nil {
		switch {
		case errors.Is(err, errVerifiedNotDir):
			return nil, errSnippetNotDir
		case errors.Is(err, errVerifiedDirChanged):
			return nil, errSnippetChanged
		default:
			return nil, err
		}
	}
	if stop() {
		_ = dir.Close()
		return nil, errWorkspaceChange
	}
	return dir, nil
}

func snippetFileNames(dir *os.Root, stop func() bool) ([]string, error) {
	file, err := dir.Open(".")
	if err != nil {
		return nil, err
	}
	defer file.Close()

	names := make([]string, 0, 16)
	for {
		if stop() {
			return nil, errWorkspaceChange
		}
		entries, readErr := file.ReadDir(64)
		for _, entry := range entries {
			if !isMarkdownName(entry.Name()) {
				continue
			}
			if len(names) == snippetMaxFiles {
				return nil, errSnippetTooMany
			}
			names = append(names, entry.Name())
		}
		if errors.Is(readErr, io.EOF) {
			break
		}
		if readErr != nil {
			return nil, readErr
		}
	}
	sort.Strings(names)
	return names, nil
}

func snippetDirWarning(err error) string {
	switch {
	case errors.Is(err, errSnippetNotDir):
		return fmt.Sprintf("用户模板目录 %s/%s 不是普通文件夹，已忽略", snippetsParentDir, snippetsDir)
	case errors.Is(err, errSnippetChanged):
		return fmt.Sprintf("用户模板目录 %s/%s 在读取期间发生变化，已忽略", snippetsParentDir, snippetsDir)
	case errors.Is(err, fs.ErrPermission):
		return fmt.Sprintf("无法读取用户模板目录 %s/%s（没有读取权限）", snippetsParentDir, snippetsDir)
	default:
		return fmt.Sprintf("无法读取用户模板目录 %s/%s：%s", snippetsParentDir, snippetsDir, err)
	}
}

func snippetFileWarning(name string, err error) string {
	switch {
	case errors.Is(err, errFileReadLimit):
		return fmt.Sprintf(
			"用户模板“%s”超过 %d KiB，已跳过",
			name,
			snippetMaxFileBytes/1024,
		)
	case errors.Is(err, errSearchSkip):
		return fmt.Sprintf("用户模板“%s”是符号链接、不是普通文件或路径不安全，已跳过", name)
	case errors.Is(err, fs.ErrNotExist):
		return fmt.Sprintf("用户模板“%s”已不存在，已跳过", name)
	case errors.Is(err, fs.ErrPermission):
		return fmt.Sprintf("无法读取用户模板“%s”（没有读取权限），已跳过", name)
	default:
		return fmt.Sprintf("无法读取用户模板“%s”：%s", name, err)
	}
}
