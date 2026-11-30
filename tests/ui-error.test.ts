import { expect, it } from "vite-plus/test";
import { errorMessage } from "../src/web/dom";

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
