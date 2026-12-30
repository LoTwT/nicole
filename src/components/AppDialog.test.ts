import { h, ref } from "vue";
import { describe, expect, it } from "vitest";

import AppDialog from "./AppDialog.vue";
import { mountComponent, pressKey, settle } from "./test-helpers";

function mountDialog() {
  const open = ref(false);
  const cancel = ref(0);
  const { host } = mountComponent(() =>
    h("div", [
      h("button", { id: "opener", onClick: () => (open.value = true) }, "open"),
      h(
        AppDialog,
        {
          open: open.value,
          title: "切换到“博客”",
          onCancel: () => {
            cancel.value++;
            open.value = false;
          },
        },
        {
          default: () => h("p", "当前标签页会关闭"),
          actions: () => [
            h("button", { "data-autofocus": "" }, "取消"),
            h("button", {}, "切换"),
          ],
        },
      ),
    ]),
  );
  return { host, open, cancel };
}

describe("AppDialog", () => {
  it("uses dialog semantics and moves focus into the dialog", async () => {
    const { host, open } = mountDialog();
    await settle(6);
    host.querySelector<HTMLButtonElement>("#opener")!.focus();
    open.value = true;
    await settle(6);

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement?.textContent).toBe("取消");
  });

  it("traps Tab and restores focus after Escape", async () => {
    const { host, open, cancel } = mountDialog();
    await settle(6);
    const opener = host.querySelector<HTMLButtonElement>("#opener")!;
    opener.focus();
    open.value = true;
    await settle(6);

    const [first, last] = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
    ];
    last!.focus();
    pressKey(last!, "Tab");
    expect(document.activeElement).toBe(first);

    pressKey(first!, "Tab", { shiftKey: true });
    expect(document.activeElement).toBe(last);

    pressKey(last!, "Escape");
    await settle(6);
    expect(cancel.value).toBe(1);
    expect(document.activeElement).toBe(opener);
  });
});
