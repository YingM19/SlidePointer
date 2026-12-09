import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, readFileSync } from "node:fs";
import { copyFile, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { zipSync, strToU8 } from "fflate";
import * as CFB from "cfb";
import { Store } from "../server/store.ts";
import {
  ImportManager,
  findKeynote,
  keynoteClose,
  keynoteError,
  keynoteExport,
  fileFormat,
  type convertOffice,
} from "../server/imports.ts";
import type { Document, ImportJob } from "../shared/types.ts";
const fixture = Buffer.from(
  zipSync({
    "[Content_Types].xml": strToU8(
      "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml",
    ),
    "ppt/presentation.xml": strToU8("<p:presentation/>"),
  }),
);
const caps = async () => ({
  powerpoint: true,
  keynote: false,
  libreoffice: true,
  libreofficePath: "test-only",
});
async function settled(manager: ImportManager, id: string) {
  for (let i = 0; i < 300; i++) {
    const j = manager.get(id);
    if (!["queued", "processing"].includes(j.state)) return j;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw Error("test task did not settle");
}
async function started(manager: ImportManager, id: string) {
  for (let i = 0; i < 100; i++) {
    if (manager.get(id).state === "processing") return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw Error("not started");
}
function setup(
  convert: typeof convertOffice,
  capabilities = caps,
  timeout = 180000,
) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "lecture-import-"));
  const store = new Store(dir);
  const docs: Document[] = [];
  const manager = new ImportManager(
    store,
    (d) => docs.push(d),
    convert,
    capabilities,
    timeout,
  );
  return {
    dir,
    store,
    manager,
    docs,
    clean: () => {
      manager.close();
      store.close();
      assert.ok(
        path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep),
      );
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("格式识别拒绝伪装、损坏和加密文件，支持真实 PPTX 容器", () => {
  assert.equal(fileFormat(fixture, "中文 空格.pptx"), "pptx");
  assert.throws(() => fileFormat(Buffer.from("hello"), "fake.pdf"), /请选择/);
  assert.throws(
    () => fileFormat(Buffer.from("PK\u0003\u0004broken"), "bad.pptx"),
    /损坏/,
  );
  assert.throws(() => fileFormat(fixture, "bad.ppt"), /不符/);
  const encrypted = CFB.utils.cfb_new();
  CFB.utils.cfb_add(encrypted, "EncryptedPackage", Buffer.from("secret"));
  assert.throws(
    () =>
      fileFormat(
        Buffer.from(CFB.write(encrypted, { type: "buffer" })),
        "locked.pptx",
      ),
    /加密/,
  );
  const binary = CFB.utils.cfb_new();
  const current = Buffer.alloc(20);
  current.writeUInt32LE(0xf3d1c4df, 12);
  CFB.utils.cfb_add(binary, "Current User", current);
  CFB.utils.cfb_add(binary, "PowerPoint Document", Buffer.from("protected"));
  assert.throws(
    () =>
      fileFormat(
        Buffer.from(CFB.write(binary, { type: "buffer" })),
        "加密.ppt",
      ),
    /加密/,
  );
});
test("PPTX 格式检查允许大型媒体，仍限制实际解压的 XML", () => {
  const large = new Uint8Array(100 * 1024 * 1024 + 1);
  const xml = {
    "[Content_Types].xml": strToU8("application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"),
    "ppt/presentation.xml": strToU8("<p:presentation/>"),
  };
  const media = Buffer.from(zipSync({ ...xml, "ppt/media/video.mp4": large }, { level: 1 }));
  assert.equal(fileFormat(media, "large-media.pptx"), "pptx");
  const oversizedXml = Buffer.from(zipSync({ ...xml, "ppt/presentation.xml": large }, { level: 1 }));
  assert.throws(() => fileFormat(oversizedXml, "oversized-xml.pptx"), /解压体积过大/);
});
test("取消后立即重试不会被旧任务覆盖，检测引擎期间取消也保持取消状态", async () => {
  let calls = 0;
  const t = setup(async (_i, o, _engine, signal) => {
    calls++;
    if (calls === 1)
      await new Promise<void>((_resolve, reject) =>
        signal.addEventListener(
          "abort",
          () => setTimeout(() => reject(signal.reason), 25),
          { once: true },
        ),
      );
    await copyFile("samples/纯扫描 图形.pdf", o);
    return 1;
  });
  try {
    const j = await t.manager.create(fixture, "A.pptx");
    for (let i = 0; i < 50 && calls === 0; i++)
      await new Promise((r) => setTimeout(r, 5));
    t.manager.cancel(j.id);
    t.manager.retry(j.id);
    const result = await settled(t.manager, j.id);
    assert.equal(result.state, "completed", result.error);
    assert.equal(calls, 2);
  } finally {
    t.clean();
  }
  let executed = false;
  const delayed = setup(
    async () => {
      executed = true;
      return 1;
    },
    async () => {
      await new Promise((r) => setTimeout(r, 50));
      return caps();
    },
  );
  try {
    const j = await delayed.manager.create(fixture, "B.pptx");
    await started(delayed.manager, j.id);
    delayed.manager.cancel(j.id);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(delayed.manager.get(j.id).state, "cancelled");
    assert.equal(executed, false);
  } finally {
    delayed.clean();
  }
});
test("并发重复导入只转换一次，保存来源与原件，旧 PDF 仍可直接导入", async () => {
  let calls = 0;
  const t = setup(async (_i, o) => {
    calls++;
    await copyFile("samples/微积分入门.pdf", o);
    return 5;
  });
  try {
    const [a, b] = await Promise.all([
      t.manager.create(fixture, "课程 1.pptx"),
      t.manager.create(fixture, "课程 1.pptx"),
    ]);
    assert.equal(a.id, b.id);
    const result = await settled(t.manager, a.id);
    assert.equal(result.state, "completed", result.error);
    assert.equal(calls, 1);
    const doc = t.store.document(result.documentId!)!;
    assert.equal(doc.sourceFormat, "pptx");
    assert.equal(doc.importEngine, "powerpoint");
    assert.equal(doc.fitMode, "page");
    assert.equal(doc.pages, 5);
    assert.deepEqual(
      await readFile(path.join(t.dir, "originals", doc.id + ".pptx")),
      fixture,
    );
    const duplicate = await t.manager.create(fixture, "renamed.pptx");
    assert.equal(duplicate.documentId, doc.id);
    assert.equal(calls, 1);
    const pdf = await t.manager.create(
      readFileSync("samples/纯扫描 图形.pdf"),
      "扫描件.pdf",
    );
    assert.equal((await settled(t.manager, pdf.id)).state, "completed");
    assert.equal(calls, 1);
  } finally {
    t.clean();
  }
});
test("运行中及排队的任务可以取消，取消后不会提交文档", async () => {
  let entered = 0;
  const t = setup(async (_i, _o, _engine, signal) => {
    entered++;
    await new Promise<void>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), {
        once: true,
      });
    });
    return 1;
  });
  try {
    const a = await t.manager.create(fixture, "A.pptx");
    await started(t.manager, a.id);
    const b = await t.manager.create(
      Buffer.concat([fixture, Buffer.from("different")]),
      "B.pptx",
    );
    t.manager.cancel(b.id);
    t.manager.cancel(a.id);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(t.manager.get(a.id).state, "cancelled");
    assert.equal(t.manager.get(b.id).state, "cancelled");
    assert.equal(entered, 1);
    assert.equal(t.docs.length, 0);
  } finally {
    t.clean();
  }
});
test("超时、引擎缺失、保护错误明确失败；兼容引擎只在手动重试后运行", async () => {
  const engines: string[] = [];
  const t = setup(async (_i, o, engine) => {
    engines.push(engine);
    if (engine === "powerpoint") throw Error("PROTECTED: protected document");
    await copyFile("samples/纯扫描 图形.pdf", o);
    return 1;
  });
  try {
    const a = await t.manager.create(fixture, "A.pptx");
    let result = await settled(t.manager, a.id);
    assert.equal(result.state, "failed");
    assert.match(result.error!, /受保护/);
    assert.deepEqual(engines, ["powerpoint"]);
    t.manager.retry(a.id, "libreoffice");
    result = await settled(t.manager, a.id);
    assert.equal(result.state, "completed", result.error);
    assert.deepEqual(engines, ["powerpoint", "libreoffice"]);
  } finally {
    t.clean();
  }
  const missing = setup(
    async () => {
      throw Error("should not call");
    },
    async () => ({
      powerpoint: false,
      keynote: false,
      libreoffice: false,
      libreofficePath: "",
    }),
  );
  try {
    const j = await missing.manager.create(fixture, "A.pptx");
    assert.match((await settled(missing.manager, j.id)).error!, /未找到/);
  } finally {
    missing.clean();
  }
  const timed = setup(
    async (_i, _o, _e, signal) => {
      await new Promise<void>((_r, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        }),
      );
      return 1;
    },
    caps,
    30,
  );
  try {
    const j = await timed.manager.create(fixture, "A.pptx");
    assert.match((await settled(timed.manager, j.id)).error!, /超时/);
    assert.equal(timed.docs.length, 0);
  } finally {
    timed.clean();
  }
});
test("引擎自动选择、页数不符拒绝提交、重启中断不会自动重试", async () => {
  const t = setup(
    async (_i, o, engine) => {
      assert.equal(engine, "libreoffice");
      await copyFile("samples/纯扫描 图形.pdf", o);
      return 2;
    },
    async () => ({
      powerpoint: false,
      keynote: false,
      libreoffice: true,
      libreofficePath: "test",
    }),
  );
  try {
    const j = await t.manager.create(fixture, "A.pptx");
    assert.match((await settled(t.manager, j.id)).error!, /页数/);
    assert.equal(t.docs.length, 0);
    t.store.put<ImportJob>("import", {
      ...t.manager.get(j.id),
      state: "processing",
    });
    const restored = new ImportManager(t.store, () => {
      throw Error("must not auto replay");
    });
    assert.equal(restored.get(j.id).state, "failed");
    assert.match(restored.get(j.id).error!, /中断/);
    restored.close();
  } finally {
    t.clean();
  }
});
test("macOS 上 Keynote 优先于 LibreOffice，记录到文档的转换引擎", async () => {
  const engines: string[] = [];
  const t = setup(
    async (_i, o, engine) => {
      engines.push(engine);
      await copyFile("samples/纯扫描 图形.pdf", o);
      return undefined;
    },
    async () => ({
      powerpoint: false,
      keynote: true,
      libreoffice: true,
      libreofficePath: "test",
    }),
  );
  try {
    const j = await t.manager.create(fixture, "A.pptx");
    assert.equal((await settled(t.manager, j.id)).state, "completed");
    assert.deepEqual(engines, ["keynote"]);
    assert.equal(t.docs[0].importEngine, "keynote");
  } finally {
    t.clean();
  }
});
test("Keynote 脚本从参数取路径、包含跳过的幻灯片，并说明自动化权限", () => {
  const script = keynoteExport.join("\n");
  // Paths are passed as argv so quotes or spaces in them cannot change the script.
  assert.match(script, /POSIX file \(item 1 of argv\)\) as alias/);
  // The alias is made outside `tell` so Keynote's sandbox may read the file.
  assert.ok(script.indexOf("as alias") < script.indexOf('tell application "Keynote"'));
  assert.match(script, /set theDoc to open inputFile/);
  assert.match(script, /if theDoc is missing value then/);
  assert.match(script, /with timeout of \d+ seconds/);
  assert.match(script, /POSIX file \(item 2 of argv\)/);
  assert.match(script, /skipped slides:true/);
  assert.match(script, /close theDoc saving no/);
  assert.match(script, /if not wasRunning then quit/);
  assert.match(keynoteClose.join("\n"), /name starts with \(item 1 of argv\)/);
  assert.match(
    keynoteError("execution error: Not authorized to send Apple events to Keynote. (-1743)"),
    /自动化/,
  );
  assert.match(keynoteError("execution error: Keynote 未能打开该文件 (-2700)"), /兼容引擎/);
  assert.match(keynoteError("execution error: AppleEvent timed out. (-1712)"), /提示框/);
  assert.equal(keynoteError("其他错误"), "其他错误");
});
test("按 bundle id 查找 Keynote，不依赖固定的应用名", async () => {
  // mdfind prints POSIX paths; forward slashes keep the trash filter meaningful when this runs on Windows CI.
  const dir = mkdtempSync(path.join(os.tmpdir(), "keynote-")).replace(/\\/g, "/");
  try {
    const app = `${dir}/Keynote Creator Studio.app`;
    mkdirSync(app);
    const trashed = `${dir}/.Trash/Keynote.app`;
    mkdirSync(trashed, { recursive: true });
    const calls: string[][] = [];
    const found = await findKeynote(async (exe, args) => {
      calls.push([exe, ...args]);
      return `${trashed}\n${dir}/missing.app\n${app}\n`;
    });
    assert.equal(found, app);
    assert.deepEqual(calls, [["/usr/bin/mdfind", "kMDItemCFBundleIdentifier == 'com.apple.Keynote'"]]);
    // Spotlight off or failing: only the known install paths are checked.
    const fallback = await findKeynote(async () => {
      throw Error("mdfind failed");
    });
    assert.equal(typeof fallback, "string");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
