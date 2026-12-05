import { createApp, defineComponent, h, nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import RecoveryDialog from "./RecoveryDialog.vue";

let host: HTMLElement;
let app: ReturnType<typeof createApp> | null = null;

async function settle() {
  for (let i = 0; i < 4; i++) await nextTick();
}

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div>';
  host = document.querySelector<HTMLElement>("#app")!;
});

afterEach(() => {
  app?.unmount();
  app = null;
  document.body.innerHTML = "";
});

describe("RecoveryDialog", () => {
  it("omits the redundant location line for workspace-root files while keeping subfolder paths", async () => {
    const Comp = defineComponent({
      setup() {
        return () =>
          h(RecoveryDialog, {
            open: true,
            otherFolders: 0,
            items: [
              {
                id: "1",
                name: "保存失败示例.md",
                location: "保存失败示例.md",
                time: "今天 20:34",
                note: "多 14 字",
                unable: false,
              },
              {
                id: "2",
                name: "写作计划.md",
                location: "notes/写作计划.md",
                time: "今天 20:35",
                note: "多 8 字",
                unable: false,
              },
            ],
          });
      },
    });
    app = createApp(Comp);
    app.mount(host);
    await settle();

    const rows = document.body.querySelectorAll<HTMLLIElement>(
      '[role="dialog"] ul li',
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]!.querySelector('[title="保存失败示例.md"]')).toBeNull();
    expect(rows[0]!.textContent?.match(/保存失败示例\.md/g)).toHaveLength(1);
    expect(
      rows[1]!.querySelector('[title="notes/写作计划.md"]')?.textContent?.trim(),
    ).toBe("notes/写作计划.md");
  });
});
