package app

import (
	"runtime"
	"slices"
	"testing"

	"github.com/egoist/mygo"
)

func menuRoles(items []*mygo.MenuItem) []mygo.MenuRole {
	roles := make([]mygo.MenuRole, 0, len(items))
	for _, item := range items {
		roles = append(roles, item.Role)
	}
	return roles
}

func menuLabels(items []*mygo.MenuItem) []string {
	labels := make([]string, 0, len(items))
	for _, item := range items {
		labels = append(labels, item.Label)
	}
	return labels
}

func wantMenuLabels(t *testing.T, name string, items []*mygo.MenuItem, want ...string) {
	t.Helper()
	got := menuLabels(items)
	for _, label := range want {
		requireTrue(t, slices.Contains(got, label), "%s = %v, missing %q", name, got, label)
	}
}

func TestViewWindowAndFileMenus(t *testing.T) {
	roles := menuRoles(viewMenuItems(false))
	for _, forbidden := range []mygo.MenuRole{mygo.RoleReload, mygo.RoleForceReload, mygo.RoleToggleDevTools} {
		requireTrue(t, !slices.Contains(roles, forbidden), "release View menu has %q", forbidden)
	}
	for _, required := range []mygo.MenuRole{mygo.RoleResetZoom, mygo.RoleZoomIn, mygo.RoleZoomOut, mygo.RoleToggleFullScreen} {
		requireTrue(t, slices.Contains(roles, required), "View menu missing %q", required)
	}
	devRoles := menuRoles(viewMenuItems(true))
	requireTrue(t, len(devRoles) > 0 && devRoles[0] == mygo.RoleToggleDevTools, "devRoles = %v", devRoles)

	winRoles := menuRoles(windowMenuItems())
	requireTrue(t, !slices.Contains(winRoles, mygo.RoleClose), "Window menu contains RoleClose")
	if runtime.GOOS == "darwin" {
		for _, required := range []mygo.MenuRole{mygo.RoleMinimize, mygo.RoleZoom, mygo.RoleFront} {
			requireTrue(t, slices.Contains(winRoles, required), "Window menu missing %q", required)
		}
	}

	files := fileMenuItems()
	requireEqual(t, len(files), 1)
	requireTrue(t, files[0].Label == "关闭工作区" && files[0].Click != nil && files[0].Accelerator == "", "file item = %+v", files[0])

	tops := mygo.NewMenu(menuBarItems(&mygo.MenuItem{Label: "Nicole"}, false)).Items()
	requireDeepEqual(t, menuLabels(tops), []string{"Nicole", "文件", "编辑", "显示", "窗口"})
	requireDeepEqual(t, menuLabels(tops[1].Submenu), []string{"关闭工作区"})
}

func TestSettingsAndHistoryMenuAccelerators(t *testing.T) {
	menu := appMenu(false)
	item := menu.ItemByID("app.settings")
	if runtime.GOOS != "darwin" {
		requireTrue(t, item == nil, "non-macOS has Settings item")
	} else {
		requireTrue(t, item != nil && item.Label == "设置" && item.Click != nil && item.Accelerator == "", "Settings = %+v", item)
		svc := NewNativeMenu(menu)
		requireNoErr(t, svc.SetSettingsAccelerator(" CmdOrCtrl+, "))
		requireEqual(t, item.Accelerator, "CmdOrCtrl+,")
		requireErr(t, svc.SetSettingsAccelerator("  "))
		requireErr(t, (NativeMenu{}).SetSettingsAccelerator("CmdOrCtrl+,"))
	}

	undo := &mygo.MenuItem{Role: mygo.RoleUndo, Accelerator: "CmdOrCtrl+Z"}
	redo := &mygo.MenuItem{Role: mygo.RoleRedo, Accelerator: "Shift+CmdOrCtrl+Z"}
	pastePlain := &mygo.MenuItem{Role: mygo.RolePasteAndMatchStyle, Accelerator: "Alt+Shift+Cmd+V"}
	editBar := mygo.NewMenu([]*mygo.MenuItem{{Role: mygo.RoleEditMenu, Submenu: []*mygo.MenuItem{undo, redo, pastePlain}}})
	customizeEditMenu(editBar)
	svc := NewNativeMenu(editBar)
	requireNoErr(t, svc.SetEditAccelerators("Cmd+Alt+Z", ""))
	requireNoErr(t, svc.SetPastePlainAccelerator("Shift+Cmd+V"))
	requireTrue(t, undo.Accelerator == "Cmd+Alt+Z" && redo.Accelerator == "" && pastePlain.Accelerator == "Shift+Cmd+V", "accels = %q %q %q", undo.Accelerator, redo.Accelerator, pastePlain.Accelerator)
	requireTrue(t, undo.Click != nil && redo.Click != nil && pastePlain.Click != nil, "missing Click")
	requireTrue(t, pastePlain.Role == "" && pastePlain.ID == "edit.paste-plain", "pastePlain = (%q, %q)", pastePlain.Role, pastePlain.ID)

	defaultEdit := mygo.NewMenu([]*mygo.MenuItem{{Role: mygo.RoleEditMenu}})
	customizeEditMenu(defaultEdit)
	edit := defaultEdit.Items()[0]
	requireEqual(t, edit.Role, mygo.RoleEditMenu)
	var defUndo, defRedo, cut *mygo.MenuItem
	for _, it := range edit.Submenu {
		if it.Role == mygo.RoleCut {
			cut = it
		}
		if it.Label == "Undo" || it.Label == "撤销" || (it.Click != nil && it.Role == "" && it.Accelerator == "CmdOrCtrl+Z") {
			defUndo = it
		}
		if it.Label == "Redo" || it.Label == "重做" || (it.Click != nil && it.Role == "" && (it.Accelerator == "Shift+CmdOrCtrl+Z" || it.Accelerator == "Ctrl+Y")) {
			defRedo = it
		}
	}
	requireTrue(t, defUndo != nil && defRedo != nil && defUndo.Role == "" && defRedo.Role == "", "undo=%v redo=%v", defUndo, defRedo)
	requireTrue(t, cut != nil && cut.Role == mygo.RoleCut, "cut lost role")
}

func TestMenusUseSimplifiedChinese(t *testing.T) {
	menu := appMenu(false)
	customizeEditMenu(menu)
	tops := menu.Items()
	name := mygo.App.Name()
	if runtime.GOOS == "darwin" {
		wantMenuLabels(t, "app menu", tops[0].Submenu, "关于"+name, "检查更新…", "设置", "退出"+name, "隐藏"+name, "隐藏其他", "全部显示")
	} else {
		wantMenuLabels(t, "app menu", tops[0].Submenu, "检查更新…", "退出")
	}
	wantMenuLabels(t, "File menu", tops[1].Submenu, "关闭工作区")
	wantMenuLabels(t, "Edit menu", tops[2].Submenu, "撤销", "重做", "剪切", "复制", "粘贴", "全选")
	wantMenuLabels(t, "View menu", tops[3].Submenu, "实际大小", "放大", "缩小", "切换全屏幕")
	wantMenuLabels(t, "Window menu", tops[4].Submenu, "最小化")
	if runtime.GOOS == "darwin" {
		wantMenuLabels(t, "Edit menu", tops[2].Submenu, "粘贴并匹配样式", "删除", "语音")
		wantMenuLabels(t, "Window menu", tops[4].Submenu, "缩放", "前置全部窗口")
		for _, item := range tops[2].Submenu {
			if item.Label == "语音" {
				wantMenuLabels(t, "Speech menu", item.Submenu, "开始讲话", "停止讲话")
			}
		}
	}
}

func TestTrimPageContextMenuNativeItemsAndWindowOptions(t *testing.T) {
	removed := []string{
		mygo.ContextMenuReload, mygo.ContextMenuBack, mygo.ContextMenuForward,
		mygo.ContextMenuOpenLink, mygo.ContextMenuOpenLinkInNewWindow, mygo.ContextMenuDownloadLink,
		mygo.ContextMenuOpenImageInNewWindow, mygo.ContextMenuDownloadImage,
		mygo.ContextMenuCopyImageURL, mygo.ContextMenuInspect,
	}
	kept := []string{mygo.ContextMenuCopyLink, mygo.ContextMenuCopyImage, mygo.ContextMenuUndo}
	var menuItems []*mygo.MenuItem
	for _, id := range append(append([]string{}, removed...), kept...) {
		menuItems = append(menuItems, &mygo.MenuItem{ID: id, Label: id})
	}
	menu := mygo.NewMenu(menuItems)
	trimPageContextMenu(&mygo.ContextMenuEvent{Menu: menu}, false)
	for _, id := range removed {
		requireTrue(t, menu.ItemByID(id) == nil, "release context menu has %q", id)
	}
	for _, id := range kept {
		requireTrue(t, menu.ItemByID(id) != nil, "release context menu lost %q", id)
	}

	devMenu := mygo.NewMenu([]*mygo.MenuItem{{ID: mygo.ContextMenuInspect, Label: "Inspect"}})
	trimPageContextMenu(&mygo.ContextMenuEvent{Menu: devMenu}, true)
	requireTrue(t, devMenu.ItemByID(mygo.ContextMenuInspect) != nil, "dev menu lost Inspect")
	trimPageContextMenu(nil, false)
	trimPageContextMenu(&mygo.ContextMenuEvent{}, false)

	items := must2(nativeMenuItems([]NativeMenuItem{
		{ID: "new-file", Label: "新建文件", Accelerator: "CmdOrCtrl+N"},
		{Separator: true},
		{ID: "trash", Label: "移到废纸篓", Disabled: true},
	}))(t)
	requireTrue(t, len(items) == 3 && items[1].Type == mygo.MenuItemSeparator &&
		items[0].ID == "new-file" && items[0].Accelerator == "CmdOrCtrl+N" && items[2].Disabled, "items = %+v", items)

	for _, specs := range [][]NativeMenuItem{
		nil, {{Label: "x"}}, {{ID: "x"}}, {{ID: "x", Label: "x"}, {ID: "x", Label: "y"}}, {{Separator: true, ID: "x"}},
	} {
		_, err := nativeMenuItems(specs)
		requireErr(t, err)
	}
	tooMany := make([]NativeMenuItem, maxNativeMenuItems+1)
	for i := range tooMany {
		tooMany[i] = NativeMenuItem{ID: string(rune('a' + i)), Label: "x"}
	}
	_, err := nativeMenuItems(tooMany)
	requireErr(t, err)

	opts := mainWindowOptions()
	requireTrue(t, opts.TitleBarStyle == mygo.TitleBarHidden && opts.TitleBarHeight == titleBarHeight && titleBarHeight == 40, "opts = %+v", opts)
	if runtime.GOOS == "darwin" {
		requireTrue(t, opts.TrafficLightPosition != nil && opts.TrafficLightPosition.X == trafficLightX && opts.TrafficLightPosition.Y == trafficLightY, "traffic = %+v", opts.TrafficLightPosition)
	} else {
		requireTrue(t, opts.TrafficLightPosition == nil, "traffic set outside macOS")
	}
}
