import { expect, it, vi } from "vite-plus/test";
import { errorMessage, notify, notifyOnCompletion } from "../src/web/dom";

it("keeps the diagnostic from a failed viewer operation", () => {
  expect(errorMessage(new TypeError("ファイルを開けませんでした。"))).toBe(
    "ファイルを開けませんでした。",
  );
});

it("shows a readable status when a rejection has no usable error message", () => {
  for (const reason of [null, undefined, "", { message: "not an Error" }, new Error(" ")]) {
    expect(errorMessage(reason)).toBe("操作に失敗しました。");
  }
});

it("dismisses only the exact live notification even when two messages use the same text", () => {
  const status = { textContent: "", tabIndex: -1 };
  vi.stubGlobal("document", { getElementById: (id: string) => (id === "status" ? status : null) });
  try {
    const older = notify("0件");
    const newer = notify("0件");
    expect(status.tabIndex).toBe(0);
    older();
    expect(status.textContent).toBe("0件");
    expect(status.tabIndex).toBe(0);

    newer();
    expect(status.textContent).toBe("");
    expect(status.tabIndex).toBe(-1);
    notify("開きました。");
    newer();
    expect(status.textContent).toBe("開きました。");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("does not replace a later result when an earlier asynchronous action finishes", () => {
  const status = { textContent: "" };
  vi.stubGlobal("document", { getElementById: (id: string) => (id === "status" ? status : null) });
  try {
    const older = notifyOnCompletion();
    const newer = notifyOnCompletion();
    older("先の操作が完了しました。");
    expect(status.textContent).toBe("");
    newer("次の操作が完了しました。");
    expect(status.textContent).toBe("次の操作が完了しました。");

    const copy = notifyOnCompletion();
    notify("ファイルの場所を表示しました。");
    copy("パスをコピーできませんでした。");
    expect(status.textContent).toBe("ファイルの場所を表示しました。");
  } finally {
    vi.unstubAllGlobals();
  }
});
