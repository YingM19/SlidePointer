import { randomUUID } from "node:crypto";
import type { Express } from "express";
import { z } from "zod";
import type { Store } from "./store.ts";
import type { Bookmark, Course } from "../shared/types.ts";

const documentId = z.string().regex(/^[a-f0-9]{64}$/);
const title = z.string().trim().min(1, "书签标题不能为空").max(120);
const note = z.string().max(4000);

// A default bookmark title: the first line of the page's text that is not a page number and not a
// running header repeated on many pages of the document (such as "进程及进程管理 —— 进程同步机构").
export function suggestTitle(pages: { page: number; text: string }[], page: number) {
  const normalize = (line: string) => line.replace(/\s+/g, " ").trim();
  const counts = new Map<string, number>();
  for (const p of pages) for (const line of new Set(p.text.split("\n").map(normalize))) if (line) counts.set(line, (counts.get(line) || 0) + 1);
  const repeated = Math.max(3, Math.ceil(pages.length * 0.2));
  const line = (pages.find(p => p.page === page)?.text || "")
    .split("\n")
    .map(normalize)
    .find(l => l.length >= 2 && !/^[\d\s./\-–—]+$/.test(l) && (counts.get(l) || 0) < repeated);
  return (line || "").slice(0, 40);
}

// Bookmarks of a course (all its documents) or of one standalone document, in reading order.
export class BookmarkService {
  constructor(private store: Store) {}
  list(query: { courseId?: string; documentId?: string }) {
    const course = query.courseId ? this.course(query.courseId) : undefined;
    return this.store
      .all<Bookmark>("bookmark")
      .filter(b => this.store.document(b.documentId) &&
        (course ? b.courseId === course.id && course.documentIds.includes(b.documentId) : !b.courseId) &&
        (!query.documentId || b.documentId === query.documentId))
      .sort((a, b) => a.documentId === b.documentId ? a.page - b.page || a.createdAt.localeCompare(b.createdAt) : (course ? course.documentIds.indexOf(a.documentId) - course.documentIds.indexOf(b.documentId) : a.documentId.localeCompare(b.documentId)));
  }
  create(input: { courseId?: string; documentId: string; page: number; title: string; note?: string }) {
    const document = this.store.document(input.documentId);
    if (!document) throw Error("课件不存在");
    if (input.page < 1 || input.page > document.pages) throw Error("页码超出课件范围");
    if (input.courseId && !this.course(input.courseId).documentIds.includes(input.documentId)) throw Error("课件不属于这门课程");
    const now = new Date().toISOString();
    return this.store.put<Bookmark>("bookmark", { id: randomUUID(), courseId: input.courseId, documentId: input.documentId, page: input.page, title: input.title, note: input.note || "", createdAt: now, updatedAt: now });
  }
  edit(id: string, patch: { title?: string; note?: string }) {
    const bookmark = this.get(id);
    return this.store.put<Bookmark>("bookmark", { ...bookmark, ...patch, updatedAt: new Date().toISOString() });
  }
  remove(id: string) {
    this.get(id);
    this.store.remove("bookmark", id);
    return { ok: true };
  }
  private get(id: string) {
    const bookmark = this.store.get<Bookmark>("bookmark", id);
    if (!bookmark) throw Error("书签不存在");
    return bookmark;
  }
  private course(id: string) {
    const course = this.store.get<Course>("course", id);
    if (!course) throw Error("课程不存在");
    return course;
  }
}

export function bookmarkRoutes(app: Express, store: Store) {
  const bookmarks = new BookmarkService(store);
  app.get("/api/bookmarks", (req, res) => {
    const query = z.object({ courseId: z.string().uuid().optional(), documentId: documentId.optional() }).parse(req.query);
    res.json(bookmarks.list(query));
  });
  app.get("/api/bookmarks/suggestion", (req, res) => {
    const query = z.object({ documentId, page: z.coerce.number().int().positive() }).parse(req.query);
    res.json({ title: suggestTitle(store.pages(query.documentId), query.page) });
  });
  app.post("/api/bookmarks", (req, res) => {
    res.json(bookmarks.create(z.object({ courseId: z.string().uuid().optional(), documentId, page: z.number().int().positive(), title, note: note.optional() }).strict().parse(req.body)));
  });
  app.patch("/api/bookmarks/:id", (req, res) => {
    res.json(bookmarks.edit(String(req.params.id), z.object({ title: title.optional(), note: note.optional() }).strict().parse(req.body)));
  });
  app.delete("/api/bookmarks/:id", (req, res) => res.json(bookmarks.remove(String(req.params.id))));
}
