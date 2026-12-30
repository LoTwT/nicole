import { describe, expect, it, vi } from "vitest";

import type { SaveStatusPresentation } from "../app/status";
import StatusBar from "./StatusBar.vue";
import { mountComponent } from "./test-helpers";

interface MountOptions {
  isDark?: boolean;
  saveStatus?: SaveStatusPresentation | null;
  notice?: string | null;
  noticeTone?: "success" | "danger" | "muted";
  noticeDetail?: string;
  settingsActive?: boolean;
}

function mount(showThemeToggle: boolean, options: MountOptions = {}) {
  const onToggle = vi.fn();
  const onOpenSettings = vi.fn();
  const { host } = mountComponent(StatusBar, {
    saveStatus: options.saveStatus ?? null,
    notice: options.notice ?? null,
    noticeTone: options.noticeTone,
    noticeDetail: options.noticeDetail,
    showThemeToggle,
    isDark: options.isDark ?? false,
    platform: "macos",
    settingsActive: options.settingsActive ?? false,
    onToggleTheme: onToggle,
    onOpenSettings,
  });
  return { host, onToggle, onOpenSettings };
}

describe("StatusBar", () => {
  it("puts the fallback theme toggle in the bottom row below the divider", () => {
    const { host, onToggle } = mount(true);
    const theme = host.querySelector<HTMLButtonElement>(
      'footer button[aria-label="切换到暗色主题"]',
    );
    expect(theme).not.toBeNull();
    expect(theme!.className).toContain("size-6");
    theme!.click();
    expect(onToggle).toHaveBeenCalledOnce();
  });

  it("follows the current theme label and hides the toggle elsewhere", () => {
    expect(
      mount(true, { isDark: true }).host.querySelector(
        'button[aria-label="切换到亮色主题"]',
      ),
    ).not.toBeNull();
    expect(mount(false).host.querySelector("button")).toBeNull();
  });

  it("right-aligns save status after the theme toggle", () => {
    const { host } = mount(true, {
      saveStatus: { label: "已保存", tone: "success" },
    });
    const footer = host.querySelector("footer")!;
    const [toggleRow, statusRow] = [...footer.children] as HTMLElement[];
    expect(toggleRow!.querySelector("button")).not.toBeNull();
    expect(footer.className).toContain("px-3.5");
    expect(statusRow!.className).toContain("ml-auto");
    expect(statusRow!.className).toContain("justify-end");
    expect(statusRow!.className).not.toContain("-mr-1.5");
    expect(statusRow!.className).toContain("flex-1");
    expect(statusRow!.className).toContain("min-w-0");
    expect(statusRow!.textContent?.trim()).toBe("已保存");

    const dot = statusRow!.querySelector<HTMLElement>("span")!;
    const label = dot.nextElementSibling as HTMLElement;
    expect(dot.className).toContain("size-[7px]");
    expect(dot.className).toContain("shrink-0");
    expect(label.className).toContain("truncate");
    expect(label.className).toContain("min-w-0");
  });

  it("right-aligns status when the sidebar owns the theme toggle", () => {
    const { host } = mount(false, {
      saveStatus: { label: "已保存", tone: "success" },
    });
    const statusRow = host.querySelector("footer")!.firstElementChild as HTMLElement;
    expect(statusRow.tagName).toBe("SPAN");
    expect(statusRow.className).toContain("justify-end");
    expect(statusRow.textContent?.trim()).toBe("已保存");
  });

  it("keeps long notices truncated with their tooltip", () => {
    const { host } = mount(true, {
      notice: "已载入磁盘上的新内容，但还有更多文字用于测试截断",
      noticeDetail: "raw backend error",
    });
    const label = host.querySelector<HTMLElement>("footer > span span[title]")!;
    expect(label.textContent).toContain("已载入磁盘上的新内容");
    expect(label.className).toContain("truncate");
    expect(label.className).toContain("min-w-0");
    expect(label.getAttribute("title")).toBe("raw backend error");
  });

  it("keeps the toggle from squeezing or overlapping status text", () => {
    const { host } = mount(true);
    const footer = host.querySelector("footer")!;
    const toggleRow = footer.querySelector<HTMLElement>("div")!;
    const statusRow = footer.querySelector<HTMLElement>("span")!;
    expect(toggleRow.className).toContain("shrink-0");
    expect(statusRow.className).toContain("min-w-0");
    expect(statusRow.className).toContain("flex-1");
    expect(statusRow.className).toContain("justify-end");
  });

  it("pairs the settings button with the fallback theme toggle and reflects active state", () => {
    const { host, onOpenSettings } = mount(true, { settingsActive: true });
    const footerButtons = [...host.querySelectorAll("footer button")].map((button) =>
      button.getAttribute("aria-label"),
    );
    expect(footerButtons).toEqual(["设置 ⌘,", "切换到暗色主题"]);
    const settingsBtn = host.querySelector<HTMLButtonElement>(
      '[data-settings-button="status"]',
    )!;
    expect(settingsBtn).not.toBeNull();
    expect(settingsBtn.getAttribute("aria-label")).toBe("设置 ⌘,");
    expect(settingsBtn.getAttribute("aria-current")).toBe("page");
    settingsBtn.click();
    expect(onOpenSettings).toHaveBeenCalledOnce();

    expect(
      mount(false).host.querySelector('[data-settings-button="status"]'),
    ).toBeNull();
  });
});
