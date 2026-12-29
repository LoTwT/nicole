package app

import (
	"runtime"
	"slices"
	"testing"

	"github.com/egoist/mygo"
)

func TestViewMenuHasNoReloadAndKeepsZoom(t *testing.T) {
	items := viewMenuItems(false)
	roles := make([]mygo.MenuRole, 0, len(items))
	for _, item := range items {
		roles = append(roles, item.Role)
	}
	for _, forbidden := range []mygo.MenuRole{mygo.RoleReload, mygo.RoleForceReload, mygo.RoleToggleDevTools} {
		if slices.Contains(roles, forbidden) {
			t.Errorf("release View menu contains %q", forbidden)
		}
	}
	for _, required := range []mygo.MenuRole{mygo.RoleResetZoom, mygo.RoleZoomIn, mygo.RoleZoomOut, mygo.RoleToggleFullScreen} {
		if !slices.Contains(roles, required) {
			t.Errorf("View menu is missing %q", required)
		}
	}

	devRoles := make([]mygo.MenuRole, 0, len(viewMenuItems(true)))
	for _, item := range viewMenuItems(true) {
		devRoles = append(devRoles, item.Role)
	}
	if len(devRoles) == 0 || devRoles[0] != mygo.RoleToggleDevTools {
		t.Errorf("development View menu starts with %q, want %q", devRoles, mygo.RoleToggleDevTools)
	}
}

func TestWindowMenuHasNoCloseShortcut(t *testing.T) {
	for _, item := range windowMenuItems() {
		if item.Role == mygo.RoleClose {
			t.Fatal("Window menu contains RoleClose, which binds Ctrl+W to closing the window")
		}
	}
	if runtime.GOOS == "darwin" {
		roles := make([]mygo.MenuRole, 0, len(windowMenuItems()))
		for _, item := range windowMenuItems() {
			roles = append(roles, item.Role)
		}
		for _, required := range []mygo.MenuRole{mygo.RoleMinimize, mygo.RoleZoom, mygo.RoleFront} {
			if !slices.Contains(roles, required) {
				t.Errorf("Window menu is missing %q", required)
			}
		}
	}
}

func TestFileMenuRunsThePageCommandWithoutAnAccelerator(t *testing.T) {
	items := fileMenuItems()
	if len(items) != 1 {
		t.Fatalf("file menu has %d items, want 1", len(items))
	}
	item := items[0]
	if item.Label != "关闭工作区" {
		t.Errorf("file menu item label = %q", item.Label)
	}
	if item.Click == nil {
		t.Error("file menu item does not run a page command")
	}
	if item.Accelerator != "" {
		t.Errorf("file menu item accelerator = %q, want none", item.Accelerator)
	}

	menu := mygo.NewMenu(menuBarItems(&mygo.MenuItem{Label: "Nicole"}, false))
	tops := menu.Items()
	if len(tops) < 2 || tops[0].Label != "Nicole" || tops[1].Label != "文件" {
		t.Fatalf("top menus = %v, want Nicole then 文件", menuLabels(tops))
	}
	if len(tops[1].Submenu) != 1 || tops[1].Submenu[0].Label != "关闭工作区" {
		t.Errorf("文件 submenu = %v", menuLabels(tops[1].Submenu))
	}
}

func TestSettingsMenuItemUsesThePageRegistry(t *testing.T) {
	menu := appMenu(false)
	item := menu.ItemByID("app.settings")
	if runtime.GOOS != "darwin" {
		if item != nil {
			t.Fatal("non-macOS app menu contains a Settings item")
		}
		return
	}
	if item == nil {
		t.Fatal("macOS app menu is missing the Settings item")
	}
	if item.Label != "设置" || item.Click == nil {
		t.Errorf("Settings item = %+v, want label 设置 and a page command", item)
	}
	if item.Accelerator != "" {
		t.Errorf("Settings item starts with accelerator %q, want the page to send it", item.Accelerator)
	}
	service := NewNativeMenu(menu)
	if err := service.SetSettingsAccelerator(" CmdOrCtrl+, "); err != nil {
		t.Fatal(err)
	}
	if item.Accelerator != "CmdOrCtrl+," {
		t.Errorf("Settings accelerator = %q, want CmdOrCtrl+,", item.Accelerator)
	}
	if err := service.SetSettingsAccelerator("  "); err == nil {
		t.Error("SetSettingsAccelerator accepted an empty accelerator")
	}
	if err := (NativeMenu{}).SetSettingsAccelerator("CmdOrCtrl+,"); err == nil {
		t.Error("a menu without the Settings item accepted an accelerator")
	}
}

func TestCustomizedHistoryMenuUsesEffectiveAccelerators(t *testing.T) {
	undo := &mygo.MenuItem{Role: mygo.RoleUndo, Accelerator: "CmdOrCtrl+Z"}
	redo := &mygo.MenuItem{Role: mygo.RoleRedo, Accelerator: "Shift+CmdOrCtrl+Z"}
	pastePlain := &mygo.MenuItem{Role: mygo.RolePasteAndMatchStyle, Accelerator: "Alt+Shift+Cmd+V"}
	menu := mygo.NewMenu([]*mygo.MenuItem{{Role: mygo.RoleEditMenu, Submenu: []*mygo.MenuItem{undo, redo, pastePlain}}})
	customizeEditMenu(menu)
	service := NewNativeMenu(menu)
	if err := service.SetEditAccelerators("Cmd+Alt+Z", ""); err != nil {
		t.Fatal(err)
	}
	if err := service.SetPastePlainAccelerator("Shift+Cmd+V"); err != nil {
		t.Fatal(err)
	}
	if undo.Accelerator != "Cmd+Alt+Z" || redo.Accelerator != "" || pastePlain.Accelerator != "Shift+Cmd+V" {
		t.Fatalf("native bindings not updated: %q %q %q", undo.Accelerator, redo.Accelerator, pastePlain.Accelerator)
	}
	if undo.Click == nil || redo.Click == nil || pastePlain.Click == nil {
		t.Fatal("disabling a binding removed the menu action")
	}
	if pastePlain.Role != "" || pastePlain.ID != "edit.paste-plain" {
		t.Fatalf("pastePlain = (%q, %q), want page command edit.paste-plain", pastePlain.Role, pastePlain.ID)
	}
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
		if !slices.Contains(got, label) {
			t.Errorf("%s = %v, missing %q", name, got, label)
		}
	}
}

func TestMenusUseSimplifiedChinese(t *testing.T) {

	bar := mygo.NewMenu(menuBarItems(&mygo.MenuItem{Label: "Nicole"}, false))
	if got, want := menuLabels(bar.Items()), []string{"Nicole", "文件", "编辑", "显示", "窗口"}; !slices.Equal(got, want) {
		t.Fatalf("top menus = %v, want %v", got, want)
	}

	menu := appMenu(false)
	customizeEditMenu(menu)
	tops := menu.Items()
	name := mygo.App.Name()
	if runtime.GOOS == "darwin" {
		wantMenuLabels(t, "app menu", tops[0].Submenu, "关于"+name, "检查更新…", "设置", "退出"+name)
		wantMenuLabels(t, "app menu", tops[0].Submenu, "隐藏"+name, "隐藏其他", "全部显示")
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

func TestTrimPageContextMenu(t *testing.T) {
	menu := mygo.NewMenu([]*mygo.MenuItem{
		{ID: mygo.ContextMenuReload, Label: "Reload"},
		{ID: mygo.ContextMenuBack, Label: "Back"},
		{ID: mygo.ContextMenuForward, Label: "Forward"},
		{ID: mygo.ContextMenuOpenLink, Label: "Open Link"},
		{ID: mygo.ContextMenuOpenLinkInNewWindow, Label: "Open Link in New Window"},
		{ID: mygo.ContextMenuDownloadLink, Label: "Download Linked File"},
		{ID: mygo.ContextMenuCopyLink, Label: "Copy Link"},
		{ID: mygo.ContextMenuOpenImageInNewWindow, Label: "Open Image"},
		{ID: mygo.ContextMenuDownloadImage, Label: "Download Image"},
		{ID: mygo.ContextMenuCopyImageURL, Label: "Copy Image URL"},
		{ID: mygo.ContextMenuCopyImage, Label: "Copy Image"},
		{ID: mygo.ContextMenuInspect, Label: "Inspect"},
		{ID: mygo.ContextMenuUndo, Label: "Undo"},
	})
	trimPageContextMenu(&mygo.ContextMenuEvent{Menu: menu}, false)
	for _, id := range []string{
		mygo.ContextMenuReload,
		mygo.ContextMenuBack,
		mygo.ContextMenuForward,
		mygo.ContextMenuOpenLink,
		mygo.ContextMenuOpenLinkInNewWindow,
		mygo.ContextMenuDownloadLink,
		mygo.ContextMenuOpenImageInNewWindow,
		mygo.ContextMenuDownloadImage,
		mygo.ContextMenuCopyImageURL,
		mygo.ContextMenuInspect,
	} {
		if menu.ItemByID(id) != nil {
			t.Errorf("release context menu still has %q", id)
		}
	}
	if menu.ItemByID(mygo.ContextMenuUndo) == nil {
		t.Error("context menu lost Undo")
	}
	if menu.ItemByID(mygo.ContextMenuCopyLink) == nil {
		t.Error("context menu lost Copy Link")
	}
	if menu.ItemByID(mygo.ContextMenuCopyImage) == nil {
		t.Error("context menu lost Copy Image")
	}

	devMenu := mygo.NewMenu([]*mygo.MenuItem{
		{ID: mygo.ContextMenuInspect, Label: "Inspect"},
	})
	trimPageContextMenu(&mygo.ContextMenuEvent{Menu: devMenu}, true)
	if devMenu.ItemByID(mygo.ContextMenuInspect) == nil {
		t.Error("development context menu lost Inspect")
	}

	trimPageContextMenu(nil, false)
	trimPageContextMenu(&mygo.ContextMenuEvent{}, false)
}

func TestNativeMenuItemsValidate(t *testing.T) {
	items, err := nativeMenuItems([]NativeMenuItem{
		{ID: "new-file", Label: "新建文件", Accelerator: "CmdOrCtrl+N"},
		{Separator: true},
		{ID: "trash", Label: "移到废纸篓", Disabled: true},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 3 || items[1].Type != mygo.MenuItemSeparator {
		t.Fatalf("items = %+v", items)
	}
	if items[0].ID != "new-file" || items[0].Accelerator != "CmdOrCtrl+N" {
		t.Errorf("first item = %+v", items[0])
	}
	if !items[2].Disabled {
		t.Error("disabled item is enabled")
	}

	for name, specs := range map[string][]NativeMenuItem{
		"empty":     nil,
		"no id":     {{Label: "x"}},
		"no label":  {{ID: "x"}},
		"duplicate": {{ID: "x", Label: "x"}, {ID: "x", Label: "y"}},
		"separator": {{Separator: true, ID: "x"}},
	} {
		if _, err := nativeMenuItems(specs); err == nil {
			t.Errorf("%s menu was accepted", name)
		}
	}

	tooMany := make([]NativeMenuItem, maxNativeMenuItems+1)
	for i := range tooMany {
		tooMany[i] = NativeMenuItem{ID: string(rune('a' + i)), Label: "x"}
	}
	if _, err := nativeMenuItems(tooMany); err == nil {
		t.Error("menu over the item limit was accepted")
	}
}

func TestMainWindowOptions(t *testing.T) {
	options := mainWindowOptions()
	if options.TitleBarStyle != mygo.TitleBarHidden {
		t.Errorf("TitleBarStyle = %q, want %q", options.TitleBarStyle, mygo.TitleBarHidden)
	}
	if options.TitleBarHeight != titleBarHeight {
		t.Errorf("TitleBarHeight = %d, want %d", options.TitleBarHeight, titleBarHeight)
	}
	if titleBarHeight != 40 {
		t.Errorf("titleBarHeight = %d, want 40", titleBarHeight)
	}
	if runtime.GOOS == "darwin" {
		if options.TrafficLightPosition == nil {
			t.Fatal("macOS window has no TrafficLightPosition")
		}
		if options.TrafficLightPosition.X != trafficLightX || options.TrafficLightPosition.Y != trafficLightY {
			t.Errorf("TrafficLightPosition = %+v", *options.TrafficLightPosition)
		}
	} else if options.TrafficLightPosition != nil {
		t.Error("TrafficLightPosition is set outside macOS")
	}
}

func TestCustomizeEditMenuKeepsUndoRedoOutOfNativeSelectors(t *testing.T) {
	menu := mygo.NewMenu([]*mygo.MenuItem{{Role: mygo.RoleEditMenu}})
	customizeEditMenu(menu)
	edit := menu.Items()[0]
	if edit.Role != mygo.RoleEditMenu {
		t.Fatalf("top item role = %q, want %q", edit.Role, mygo.RoleEditMenu)
	}
	var undo, redo, cut *mygo.MenuItem
	for _, item := range edit.Submenu {
		switch item.Role {
		case mygo.RoleCut:
			cut = item
		}
		if item.Label == "Undo" || item.Label == "撤销" {
			undo = item
		}
		if item.Label == "Redo" || item.Label == "重做" {
			redo = item
		}
	}

	for _, item := range edit.Submenu {
		if item.Click != nil && item.Role == "" && item.Accelerator == "CmdOrCtrl+Z" {
			undo = item
		}
		if item.Click != nil && item.Role == "" && (item.Accelerator == "Shift+CmdOrCtrl+Z" || item.Accelerator == "Ctrl+Y") {
			redo = item
		}
	}
	if undo == nil || redo == nil {
		t.Fatalf("Undo or Redo item not found: undo=%v redo=%v", undo, redo)
	}
	if undo.Role != "" || redo.Role != "" {
		t.Errorf("Undo/Redo roles = %q/%q, want page commands", undo.Role, redo.Role)
	}
	if cut == nil || cut.Role != mygo.RoleCut {
		t.Error("cut item lost its role")
	}
}
