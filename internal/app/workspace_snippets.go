package app

import (
	"bytes"
	"cmp"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"unicode/utf8"
)

const (
	snippetsParentDir, snippetsDir                             = ".nicole", "snippets"
	snippetMaxFiles, snippetMaxFileBytes, snippetMaxTotalBytes = 100, 64 * 1024, 1 << 20
)

var errSnippetTooMany = errors.New("workspace: too many snippet files")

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
	return withRoot(w, generation, false, func(root string, rootFS *os.Root) (WorkspaceSnippets, error) {
		snippets, warnings, err := listSnippetsFromRoot(rootFS, func() bool {
			r, g := w.state.snapshot()
			return r != root || g != generation
		})
		return WorkspaceSnippets{Snippets: append([]WorkspaceSnippet{}, snippets...), Warnings: append([]string{}, warnings...)}, err
	})
}

func openVerifiedSnippets(root *os.Root, maxFiles int, stop func() bool) (*os.Root, func(), []string, string, error) {
	stopped := func() bool { return stop != nil && stop() }
	var owned []*os.Root
	closeAll := func() {
		for i := len(owned) - 1; i >= 0; i-- {
			_ = owned[i].Close()
		}
	}
	abort := func(st string, e error) (*os.Root, func(), []string, string, error) {
		closeAll()
		return nil, nil, nil, st, e
	}
	snippetsRoot, stage := root, ""
	for _, name := range []string{snippetsParentDir, snippetsDir} {
		if stage = strings.TrimPrefix(stage+"/"+name, "/"); stopped() {
			return abort("", errWorkspaceChange)
		}
		next, err := openVerifiedDir(snippetsRoot, name)
		if err == nil {
			owned, snippetsRoot = append(owned, next), next
		} else if !errors.Is(err, fs.ErrNotExist) {
			return abort(stage, err)
		} else if stopped() {
			return abort("", errWorkspaceChange)
		} else {
			return abort("", nil)
		}
	}
	if stopped() {
		return abort("", errWorkspaceChange)
	}
	file, err := snippetsRoot.Open(".")
	if err != nil {
		return abort("read", err)
	}
	defer file.Close()
	var names []string
	for {
		if stopped() {
			return abort("", errWorkspaceChange)
		}
		entries, readErr := file.ReadDir(64)
		for _, entry := range entries {
			if isMarkdownName(entry.Name()) {
				if len(names) >= maxFiles {
					return abort("read", errSnippetTooMany)
				}
				names = append(names, entry.Name())
			}
		}
		if errors.Is(readErr, io.EOF) {
			break
		}
		if readErr != nil {
			return abort("read", readErr)
		}
	}
	if stopped() {
		return abort("", errWorkspaceChange)
	}
	slices.Sort(names)
	return snippetsRoot, closeAll, names, "", nil
}

func listSnippetsFromRoot(root *os.Root, stop func() bool) ([]WorkspaceSnippet, []string, error) {
	snippetsRoot, closeAll, names, _, err := openVerifiedSnippets(root, snippetMaxFiles, stop)
	if err != nil {
		if errors.Is(err, errWorkspaceChange) || errors.Is(err, errSearchStopped) {
			return nil, nil, errWorkspaceChange
		}
		dir := snippetsParentDir + "/" + snippetsDir
		msg := fmt.Sprintf("无法读取用户模板目录 %s：%s", dir, err)
		switch {
		case errors.Is(err, errSnippetTooMany):
			msg = fmt.Sprintf("用户模板目录的 .md 文件超过 %d 个，未加载用户模板", snippetMaxFiles)
		case errors.Is(err, errVerifiedNotDir):
			msg = fmt.Sprintf("用户模板目录 %s 不是普通文件夹，已忽略", dir)
		case errors.Is(err, errVerifiedDirChanged):
			msg = fmt.Sprintf("用户模板目录 %s 在读取期间发生变化，已忽略", dir)
		case errors.Is(err, fs.ErrPermission):
			msg = fmt.Sprintf("无法读取用户模板目录 %s（没有读取权限）", dir)
		}
		return nil, []string{msg}, nil
	}
	if closeAll == nil {
		return nil, nil, nil
	}
	defer closeAll()
	snippets, total, warnings := make([]WorkspaceSnippet, 0, len(names)), 0, []string(nil)
	for _, name := range names {
		if stop() {
			return nil, nil, errWorkspaceChange
		}
		data, err := readRegularFile(snippetsRoot, name, snippetMaxFileBytes, stop)
		if err != nil {
			if errors.Is(err, errWorkspaceChange) || errors.Is(err, errSearchStopped) {
				return nil, nil, errWorkspaceChange
			}
			msg := fmt.Sprintf("无法读取用户模板“%s”：%s", name, err)
			switch {
			case errors.Is(err, errFileReadLimit):
				msg = fmt.Sprintf("用户模板“%s”超过 %d KiB，已跳过", name, snippetMaxFileBytes/1024)
			case errors.Is(err, errSearchSkip):
				msg = fmt.Sprintf("用户模板“%s”是符号链接、不是普通文件或路径不安全，已跳过", name)
			case errors.Is(err, fs.ErrNotExist):
				msg = fmt.Sprintf("用户模板“%s”已不存在，已跳过", name)
			case errors.Is(err, fs.ErrPermission):
				msg = fmt.Sprintf("无法读取用户模板“%s”（没有读取权限），已跳过", name)
			}
			warnings = append(warnings, msg)
			continue
		}
		if data = bytes.TrimPrefix(data, []byte{0xEF, 0xBB, 0xBF}); !utf8.Valid(data) {
			warnings = append(warnings, fmt.Sprintf("用户模板“%s”不是有效的 UTF-8 文本，已跳过", name))
			continue
		}
		body := normalizeNewlines(string(data))
		if total += len(body); total > snippetMaxTotalBytes {
			return nil, append([]string{fmt.Sprintf("用户模板正文合计超过 %d MiB，未加载用户模板", snippetMaxTotalBytes/(1024*1024))}, warnings...), nil
		}
		snippets = append(snippets, WorkspaceSnippet{ID: "snippet:" + name, Label: cmp.Or(strings.TrimSuffix(name, filepath.Ext(name)), name), Body: body})
	}
	if stop() {
		return nil, nil, errWorkspaceChange
	}
	return snippets, warnings, nil
}
