import { defineConfig } from "mygo-cli";

type ReleaseEnvironment = {
  NICOLE_RELEASE_VERSION?: string;
  NICOLE_RELEASE_TAG_PREFIX?: string;
  NICOLE_DISABLE_UPDATES?: string;
};

const environment =
  (globalThis as { process?: { env?: ReleaseEnvironment } }).process?.env ?? {};

const releaseVersion = environment.NICOLE_RELEASE_VERSION;
const releaseTagPrefix = environment.NICOLE_RELEASE_TAG_PREFIX;
if ((releaseVersion === undefined) !== (releaseTagPrefix === undefined)) {
  throw new Error(
    "set both NICOLE_RELEASE_VERSION and NICOLE_RELEASE_TAG_PREFIX, or neither",
  );
}

const updatesDisabled = environment.NICOLE_DISABLE_UPDATES === "1";

const updates = {
  publicKey: "JUV50KDgCfG2HqXbO0rr+Qrx6xzWTvX59BCg5gGHo+0=",
  github: "LoTwT/nicole",
  tagPrefix: releaseTagPrefix ?? "v",
};

export default defineConfig({
  name: "Nicole",
  identifier: "me.eruoo.nicole",
  version: releaseVersion ?? "0.0.0-dev",
  icon: "resources/icon.png",
  devUrl: "http://localhost:5173",
  devCommand: "bun run dev:web",
  buildCommand: "bun run build:web",
  frontendDist: "dist",
  bindings: "src/services/mygo.ts",
  resources: ["THIRD-PARTY-NOTICES.md", "THIRD-PARTY-LICENSES.md"],
  fileAssociations: [
    {
      ext: ["md"],
      name: "Markdown Document",
      mimeType: "text/markdown",
      role: "Editor",
    },
  ],
  macos: {
    icon: "assets/icons/AppIcon.icon",
    infoPlist: {
      CFBundleDevelopmentRegion: "zh-Hans",
      CFBundleLocalizations: ["zh-Hans"],
    },
  },
  linux: {
    formats: ["deb"],
  },
  out: "build",
  ...(updatesDisabled ? {} : { updates }),
});
