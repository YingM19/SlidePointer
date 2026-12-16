import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.ts";
import { BookmarkService, suggestTitle } from "../server/bookmarks.ts";
import type { Document } from "../shared/types.ts";

function fixture() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "bookmarks-"));
  const store = new Store(dir);
  const first = { id: "a".repeat(64), name: "第2章.pdf", pages: 30 } as Document;
  const second = { id: "b".repeat(64), name: "第4章.pdf", pages: 90 } as Document;
  const other = { id: "c".repeat(64), name: "独立.pdf", pages: 5 } as Document;
  for (const d of [first, second, other]) store.put("document", d);
  const course = store.put("course", { id: crypto.randomUUID(), name: "操作系统", documentIds: [first.id, second.id] });
  return { store, first, second, other, course, bookmarks: new BookmarkService(store), close: () => { store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test("书签按课程列出，按课件顺序和页码排序；独立课件的书签不混进课程", () => {
  const f = fixture();
  try {
    f.bookmarks.create({ courseId: f.course.id, documentId: f.second.id, page: 60, title: "同步描述", note: "cp 与 iop\n两个信号灯" });
    f.bookmarks.create({ courseId: f.course.id, documentId: f.first.id, page: 12, title: "中断" });
    f.bookmarks.create({ courseId: f.course.id, documentId: f.second.id, page: 9, title: "进程状态" });
    f.bookmarks.create({ documentId: f.other.id, page: 2, title: "独立课件的书签" });
    assert.deepEqual(f.bookmarks.list({ courseId: f.course.id }).map(b => b.title), ["中断", "进程状态", "同步描述"]);
    assert.deepEqual(f.bookmarks.list({ courseId: f.course.id, documentId: f.second.id }).map(b => b.page), [9, 60]);
    assert.deepEqual(f.bookmarks.list({ documentId: f.other.id }).map(b => b.title), ["独立课件的书签"]);
    assert.equal(f.bookmarks.list({ courseId: f.course.id }).find(b => b.page === 60)?.note, "cp 与 iop\n两个信号灯");
  } finally { f.close(); }
});

test("书签可以修改和删除；页码越界、课件不在课程里时拒绝；课件删除后不再列出", () => {
  const f = fixture();
  try {
    const bookmark = f.bookmarks.create({ courseId: f.course.id, documentId: f.first.id, page: 3, title: "旧标题" });
    const edited = f.bookmarks.edit(bookmark.id, { title: "新标题", note: "补充" });
    assert.equal(edited.title, "新标题");
    assert.equal(edited.note, "补充");
    assert.throws(() => f.bookmarks.create({ courseId: f.course.id, documentId: f.first.id, page: 31, title: "越界" }), /页码超出/);
    assert.throws(() => f.bookmarks.create({ courseId: f.course.id, documentId: f.other.id, page: 1, title: "别的课件" }), /不属于/);
    f.store.remove("document", f.first.id);
    assert.equal(f.bookmarks.list({ courseId: f.course.id }).length, 0);
    f.bookmarks.remove(bookmark.id);
    assert.throws(() => f.bookmarks.edit(bookmark.id, { title: "x" }), /书签不存在/);
  } finally { f.close(); }
});

test("书签默认标题跳过页码和每页重复的页眉，取本页第一行正文", () => {
  const header = "进程及进程管理 —— 进程之间的相互制约关系";
  const pages = [1, 2, 3, 4, 5].map(page => ({ page, text: `${50 + page}\n${header}\n第${page}页的标题\n正文` }));
  pages[3].text = "54\n2   共享缓冲区的计算进程与打印进程的同步\n计算进程 cp\n" + header;
  assert.equal(suggestTitle(pages, 4), "2 共享缓冲区的计算进程与打印进程的同步");
  assert.equal(suggestTitle(pages, 2), "第2页的标题");
  assert.equal(suggestTitle([{ page: 1, text: "12\n  \n" }], 1), "");
});
