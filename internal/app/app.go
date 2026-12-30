package app

import (
	"errors"
	"log"
	"os"
	"runtime"
	"strings"

	"github.com/egoist/mygo"
	_ "github.com/egoist/mygo/locales/zh-Hans"
	"github.com/egoist/mygo/plugins/updater"
)

type AppInfo struct {
	Version   string `json:"version"`
	OS        string `json:"os"`
	Arch      string `json:"arch"`
	GoVersion string `json:"goVersion"`
	HomeDir   string `json:"homeDir"`
}
type Application struct{ version string }

var openExternal, checkForUpdates = mygo.Shell.OpenExternal, updater.CheckForUpdates

func NewApplication(version string) Application { return Application{version: version} }
func (app Application) Info() AppInfo {
	home, _ := os.UserHomeDir()
	return AppInfo{Version: app.version, OS: runtime.GOOS, Arch: runtime.GOARCH, GoVersion: runtime.Version(), HomeDir: home}
}
func validExternalURL(target string) bool {
	parsed, ok := parseAuthorityURL(target, true)
	return ok && (strings.EqualFold(parsed.Scheme, "http") || strings.EqualFold(parsed.Scheme, "https"))
}
func (Application) OpenExternalURL(target string) error {
	if !validExternalURL(target) {
		return errors.New("external URL must be a complete HTTP(S) URL")
	}
	return openExternal(target)
}
func (Application) CheckForUpdates() { checkForUpdates() }
func must[T any](v T, err error) T {
	if err != nil {
		log.Fatal(err)
	}
	return v
}
func configureAppLanguage() {
	mygo.App.SetLanguages("zh-Hans")
	if !generatingClient() {
		_ = mygo.App.Locale()
	}
}
func Run() {
	must(0, configureUserDataPath())
	if !acquireSingleInstanceLock() {
		return
	}
	mygo.App.OnSecondInstance(func([]string, string) {
		focusMainWindowWith(mygo.Windows, func(win *mygo.Window) { win.Restore(); win.Show(); win.Focus() })
	})
	configureAppLanguage()

	workspace, settingsStore := NewWorkspace(), must(startupSettingsStore())
	workspace.useSettings(settingsStore)
	workspaceTabs := NewWorkspaceTabs(newTabsStoreIn(must(startupUserDataPath(tabsFileName))))
	workspaceTabs.useCurrentRoot(workspace.openRoot)
	if !generatingClient() {
		if saved, err := settingsStore.get(); err == nil {
			applyThemeSource(resolvedTheme(saved))
		}
	}
	assets, diskHashes, singleFiles := NewAssets(workspace), newDiskHashes(), NewSingleFileService()
	workspace.useDiskHashes(diskHashes)
	singleFiles.useDiskHashes(diskHashes)
	workspace.useOpenSingleFiles(singleFiles.grantedPaths)
	workspace.useOfferedFiles(singleFiles.offeredPaths, singleFiles.takeOfferedFolder)
	recovery := NewRecovery(newRecoveryStoreIn(must(startupUserDataPath(recoveryDirName))), singleFiles, diskHashes)
	recovery.useWorkspace(workspace.openRoot, workspace.openGeneration)
	openingGuard := newOpeningGuard(must(startupUserDataPath(openingGuardFileName)))
	settings, openedFiles := NewSettings(settingsStore), NewOpenedFiles()

	mygo.Use(updater.Plugin)
	must(0, registerImageProtocol(workspace, settingsStore))
	mygo.App.OnOpenFile(func(path string) { openedFiles.addWithOffer(path, singleFiles.offer(path)) })
	mygo.App.SetWindowStateStore(must(startupWindowStateStore()))

	menu := appMenu(mygo.IsDev())
	customizeEditMenu(menu)
	mygo.App.SetMenu(menu)
	mygo.Bind(NewApplication(mygo.App.Version()), NewDocumentExports(), workspace, assets, settings, workspaceTabs, singleFiles, recovery, openingGuard, openedFiles, NewNativeMenu(menu))

	mygo.App.WhenReady(func() {
		window, dev := mygo.NewWindow(mainWindowOptions()), mygo.IsDev()
		if page := window.Page(); page != nil {
			page.OnContextMenu(func(ev *mygo.ContextMenuEvent) { trimPageContextMenu(ev, dev) })
			lockMainWindowNavigation(page, dev)
		}
		window.OnClose(func(ev *mygo.CloseEvent) {
			if workspace.requestClose(window) {
				ev.PreventDefault()
			}
		})
		window.OnFileDrop(newAssetDropHandler(assets, workspace, func(drop AssetDrop) error { return assetFileDrop.Emit(window, drop) }))
	})
	must(0, mygo.App.Run())
	_ = openingGuard.Complete(0)
}
