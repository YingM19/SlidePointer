import test from "node:test";
import assert from "node:assert/strict";
import { macFolderPath, processGroup } from "../server/platform.ts";

test("macOS 选择的文件夹去掉末尾斜杠，根目录保持不变", () => {
  assert.equal(macFolderPath("/Users/me/课件/\n"), "/Users/me/课件");
  assert.equal(macFolderPath("/\n"), "/");
});

test("非 Windows 上子进程在独立进程组中运行，才能整组结束", () => {
  assert.deepEqual(processGroup, process.platform === "win32" ? {} : { detached: true });
});
