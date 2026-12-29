package app

import (
	"errors"
	"log"
	"net/url"
	"os"
	"runtime"
	"strings"

	"github.com/egoist/mygo"
	_ "github.com/egoist/mygo/locales/zh-Hans"
	"github.com/egoist/mygo/plugins/updater"
)

const appLanguage = "zh-Hans"

func configureAppLanguage() {
	mygo.App.SetLanguages(appLanguage)
	if generatingClient() {

		return
	}
	_ = mygo.App.Locale()
}

type AppInfo struct {
	Version   string `json:"version"`
	OS        string `json:"os"`
	Arch      string `json:"arch"`
	GoVersion string `json:"goVersion"`

	HomeDir string `json:"homeDir"`
}

type Application struct {
	version string
}

var (
	openExternal    = mygo.Shell.OpenExternal
	checkForUpdates = updater.CheckForUpdates
)

func NewApplication(version string) Application {
	return Application{version: version}
}

func (app Application) Info() AppInfo {
	home, _ := os.UserHomeDir()
	return AppInfo{
		Version:   app.version,
		OS:        runtime.GOOS,
		Arch:      runtime.GOARCH,
		GoVersion: runtime.Version(),
		HomeDir:   home,
	}
}

func validExternalURL(target string) bool {
	if strings.IndexFunc(target, func(character rune) bool {
		return character < 0x20 || character == 0x7f
	}) != -1 {
		return false
	}
	parsed, err := url.Parse(target)
	if err != nil {
		return false
	}
	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "http" && scheme != "https" {
		return false
	}
	return parsed.Opaque == "" && parsed.Host != "" && parsed.Hostname() != ""
}

func (app Application) OpenExternalURL(target string) error {
	if !validExternalURL(target) {
		return errors.New("external URL must be a complete HTTP(S) URL")
	}
	return openExternal(target)
}

func (Application) CheckForUpdates() {
	checkForUpdates()
}

func Run() {
	if err := configureUserDataPath(); err != nil {
		log.Fatal(err)
	}
	if !acquireSingleInstanceLock() {
		return
	}
	installSecondInstanceFocus()
	configureAppLanguage()
	workspace := NewWorkspace()
	settingsStore, err := startupSettingsStore()
	if err != nil {
		log.Fatal(err)
	}
	workspace.useSettings(settingsStore)
	tabsStore, err := startupTabsStore()
	if err != nil {
		log.Fatal(err)
	}
	workspaceTabs := NewWorkspaceTabs(tabsStore)
	workspaceTabs.useCurrentRoot(workspace.openRoot)
	if !generatingClient() {
		applySavedTheme(settingsStore)
	}
	assets := NewAssets(workspace)

	diskHashes := newDiskHashes()
	workspace.useDiskHashes(diskHashes)
	singleFiles := NewSingleFileService()
	singleFiles.useDiskHashes(diskHashes)
	workspace.useOpenSingleFiles(singleFiles.grantedPaths)
	workspace.useOfferedFiles(singleFiles.offeredPaths, singleFiles.takeOfferedFolder)
	recoveryStore, err := startupRecoveryStore()
	if err != nil {
		log.Fatal(err)
	}
	recovery := NewRecovery(recoveryStore, singleFiles, diskHashes)
	recovery.useWorkspace(workspace.openRoot, workspace.openGeneration)
	openingGuard, err := startupOpeningGuard()
	if err != nil {
		log.Fatal(err)
	}
	settings := NewSettings(settingsStore)
	openedFiles := NewOpenedFiles()

	mygo.Use(updater.Plugin)

	if err := registerImageProtocol(workspace, settingsStore); err != nil {
		log.Fatal(err)
	}

	mygo.App.OnOpenFile(func(path string) {
		offerID := singleFiles.offer(path)
		openedFiles.addWithOffer(path, offerID)
	})

	stateStore, err := startupWindowStateStore()
	if err != nil {
		log.Fatal(err)
	}
	mygo.App.SetWindowStateStore(stateStore)

	menu := appMenu(mygo.IsDev())
	customizeEditMenu(menu)
	mygo.App.SetMenu(menu)

	mygo.Bind(
		NewApplication(mygo.App.Version()),
		NewDocumentExports(),
		workspace,
		assets,
		settings,
		workspaceTabs,
		singleFiles,
		recovery,
		openingGuard,
		openedFiles,
		NewNativeMenu(menu),
	)

	mygo.App.WhenReady(func() {
		window := mygo.NewWindow(mainWindowOptions())
		dev := mygo.IsDev()
		if page := window.Page(); page != nil {
			page.OnContextMenu(func(event *mygo.ContextMenuEvent) {
				trimPageContextMenu(event, dev)
			})
			lockMainWindowNavigation(page, dev)
		}

		window.OnClose(func(event *mygo.CloseEvent) {
			if workspace.requestClose(window) {
				event.PreventDefault()
			}
		})

		window.OnFileDrop(newAssetDropHandler(assets, workspace, func(drop AssetDrop) error {
			return assetFileDrop.Emit(window, drop)
		}))
	})

	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
	_ = openingGuard.Complete(0)
}
