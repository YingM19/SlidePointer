import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { EventEmitter } from "node:events";
import { Store } from "../server/store.ts";
import { CourseService } from "../server/courses.ts";
import { powerRoutes } from "../server/power-routes.ts";
import { draftNote, parseNoteDraft, type NoteGenerator } from "../server/note-draft.ts";
import type { ImportManager } from "../server/imports.ts";
import type { AISettings, Document, LearningNote } from "../shared/types.ts";

const answer = "## 银行家算法\n\n**问：** 什么是安全状态？\n**答：** 存在安全序列，先试分配再检查\n\n**一句话总结：** 分配前避开死锁。";

function fixture() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "note-draft-"));
  const store = new Store(dir);
  const doc = { id: "a".repeat(64), name: "第5章.pdf", pages: 3 } as Document;
  store.put("document", doc);
  store.page(doc.id, 1, "第一页正文");
  store.page(doc.id, 2, "银行家算法正文");
  const calls: Parameters<NoteGenerator>[0][] = [];
  const generate: NoteGenerator = async input => { calls.push(input); return { text: answer }; };
  const note = (extra: Partial<LearningNote> = {}): LearningNote => ({ id: crypto.randomUUID(), documentId: doc.id, title: "", text: "", sources: [], createdAt: new Date().toISOString(), ...extra });
  return { dir, store, doc, calls, generate, note, close: () => { store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test("解析笔记初稿：第一行标题成为笔记标题，代码块外壳被去掉", () => {
  assert.deepEqual(parseNoteDraft(answer), { title: "银行家算法", text: answer.split("\n").slice(1).join("\n").trim().replace("？\n**答", "？  \n**答") });
  assert.equal(parseNoteDraft("```markdown\n## **死锁**\n- 要点\n```").title, "死锁");
  assert.deepEqual(parseNoteDraft("- 只有要点"), { title: "", text: "- 只有要点" });
  assert.equal(parseNoteDraft("## 题\n**问：** 甲？\n**答：** 乙\n**易错：** 丙").text, "**问：** 甲？  \n**答：** 乙  \n**易错：** 丙", "答和易错在预览中各占一行");
  assert.equal(parseNoteDraft("### 5.1 概述（第 1–3 页）\n**问：** …").title, "", "三级小标题不当作笔记标题");
});

test("没有锚点的笔记按当前页起草，选区笔记只记选区并以整页为上下文", async () => {
  const f = fixture();
  try {
    const plain = await draftNote(f.store, f.note(), { documentId: f.doc.id, page: 2 }, f.generate, {}, new AbortController().signal);
    assert.equal(plain.title, "银行家算法");
    assert.equal(f.calls[0].page, 2);
    assert.match(f.calls[0].prompt, /只针对这一页/);
    assert.match(f.calls[0].prompt, /银行家算法正文/);
    assert.match(f.calls[0].prompt, /\*\*问：\*\*[\s\S]*\*\*答：\*\*/);
    assert.doesNotMatch(f.calls[0].prompt, /\*\*要点\*\*/);
    assert.match(plain.text, /^> 范围：第5章\.pdf · 第 2 页\n\n\*\*问：\*\*/);
    const anchor = { id: "s", kind: "text" as const, documentId: f.doc.id, page: 1, rotation: 0, text: "选中的一句话" };
    await draftNote(f.store, f.note({ anchor }), { documentId: f.doc.id, page: 2 }, f.generate, {}, new AbortController().signal);
    assert.equal(f.calls[1].page, 1, "锚点页优先于当前页");
    assert.match(f.calls[1].prompt, /只针对选中的这段内容/);
    assert.match(f.calls[1].prompt, /第一页正文[\s\S]*选中的一句话/);
    assert.match((await draftNote(f.store, f.note({ anchor }), {}, f.generate, {}, new AbortController().signal)).text, /^> 范围：第5章\.pdf · 第 1 页 · 选区/);
    await draftNote(f.store, f.note({ anchor: { ...anchor, kind: "rectangle", text: "" } }), {}, f.generate, {}, new AbortController().signal);
    assert.match(f.calls[3].prompt, /只针对框选的这张图表/);
  } finally { f.close(); }
});

test("起草失败或范围不对时报错，不返回空笔记", async () => {
  const f = fixture();
  try {
    const signal = new AbortController().signal;
    await assert.rejects(draftNote(f.store, f.note(), {}, f.generate, {}, signal), /请先打开/);
    await assert.rejects(draftNote(f.store, f.note(), { documentId: f.doc.id, page: 9 }, f.generate, {}, signal), /页码超出/);
    await assert.rejects(draftNote(f.store, f.note({ documentId: "b".repeat(64) }), { documentId: f.doc.id, page: 1 }, f.generate, {}, signal), /不属于/);
    await assert.rejects(draftNote(f.store, f.note(), { documentId: f.doc.id, page: 1 }, async () => ({ text: "## 只有标题" }), {}, signal), /没有返回笔记内容/);
    await assert.rejects(draftNote(f.store, f.note(), { documentId: f.doc.id, page: 1, scope: "section" }, f.generate, {}, signal), /还没有做过章节整理/);
  } finally { f.close(); }
});

test("按小节起草用整理时的小节划分，整份课件优先用逐页阅读记录，均不附页面图像", async () => {
  const f = fixture();
  try {
    const signal = new AbortController().signal;
    f.store.put("knowledgeSession", { id: "old", documentId: f.doc.id, createdAt: "2026-01-01T00:00:00.000Z" });
    f.store.put("knowledgeBatchPlan", { id: "old", batches: [], sections: [{ title: "旧划分", start: 1, end: 3 }] });
    f.store.put("knowledgeSession", { id: "new", documentId: f.doc.id, createdAt: "2026-02-01T00:00:00.000Z" });
    f.store.put("knowledgeBatchPlan", { id: "new", batches: [], sections: [{ title: "5.1 概述", start: 1, end: 1 }, { title: "5.6 银行家算法", start: 2, end: 3 }] });
    const note = f.note({ anchor: { id: "s", kind: "text", documentId: f.doc.id, page: 2, rotation: 0, text: "" } });
    const section = await draftNote(f.store, note, { scope: "section" }, f.generate, {}, signal);
    assert.match(f.calls[0].prompt, /覆盖小节「5\.6 银行家算法」/);
    assert.match(f.calls[0].prompt, /【第2页】银行家算法正文/);
    assert.doesNotMatch(f.calls[0].prompt, /第一页正文/);
    assert.equal(f.calls[0].page, undefined);
    assert.match(f.calls[0].prompt, /### 主题名（第 a–b 页）[\s\S]*落在第 2–3 页之内/);
    assert.match(section.text, /^> 范围：第5章\.pdf · 5\.6 银行家算法（第 2–3 页）\n/);
    f.store.put("knowledge", { id: "k", courseId: "c", documentIds: [f.doc.id], state: "completed", updatedAt: "2026-02-02T00:00:00.000Z", pages: [1, 2, 3].map(page => ({ documentId: f.doc.id, page, state: "completed", summary: `第${page}页的阅读要点` })) });
    const whole = await draftNote(f.store, note, { scope: "document" }, f.generate, {}, signal);
    assert.match(f.calls[1].prompt, /覆盖整份课件/);
    assert.match(f.calls[1].prompt, /逐页阅读这份课件时记下的要点[\s\S]*【第3页】第3页的阅读要点/);
    assert.match(f.calls[1].prompt, /照抄小节名和页码[\s\S]*- 5\.1 概述（第 1–1 页）\n- 5\.6 银行家算法（第 2–3 页）/);
    assert.match(whole.text, /^> 范围：第5章\.pdf · 整份课件（共 3 页）/);
    await draftNote(f.store, note, { scope: "section", style: "summary" }, f.generate, {}, signal);
    assert.match(f.calls[2].prompt, /知识汇总笔记/);
    assert.match(f.calls[2].prompt, /\*\*概念：\*\* 必写[\s\S]*三类都是可选的[\s\S]*\*\*对比：\*\*/);
    assert.match(f.calls[2].prompt, /每个小主题下写汇总内容/);
    assert.doesNotMatch(f.calls[2].prompt, /\*\*问：\*\*/);
    await draftNote(f.store, note, { scope: "page", style: "summary" }, f.generate, {}, signal);
    assert.match(f.calls[3].prompt, /不加小标题，直接写汇总内容/);
  } finally { f.close(); }
});

test("起草接口只返回初稿，不修改笔记，也不带问答助手的提示词", async () => {
  const f = fixture();
  const courses = new CourseService(f.store, {} as ImportManager, () => {});
  const app = express();
  powerRoutes(app, { store: f.store, courses, generateNote: f.generate, resolveSettings: async (s: AISettings) => ({ ...s, model: "fixture", assistantSnapshot: { prompt: "先直接回答" } as never }) } as unknown as Parameters<typeof powerRoutes>[1]);
  const invoke = async (routePath: string, body: object, params: object) => {
    const layer: any = app.router.stack.find((item: any) => item.route?.path === routePath && item.route.methods.post);
    assert.ok(layer, `Missing route: ${routePath}`);
    let value: any;
    const response = new EventEmitter() as any;
    response.json = (result: unknown) => { value = result; };
    response.writableEnded = false;
    await layer.route.stack[0].handle({ body, params, query: {} }, response, () => {});
    return value;
  };
  try {
    const note = f.store.put("note", f.note({ title: "我的标题", text: "我写的内容", version: 1 }));
    const draft = await invoke("/api/notes/:id/draft", { documentId: f.doc.id, page: 2 }, { id: note.id });
    assert.equal(draft.title, "银行家算法");
    assert.equal(f.calls[0].settings.assistantSnapshot, undefined);
    assert.equal(f.calls[0].settings.model, "fixture");
    const saved = f.store.get<LearningNote>("note", note.id)!;
    assert.equal(saved.text, "我写的内容");
    assert.equal(saved.version, 1);
  } finally { courses.close(); f.close(); }
});
