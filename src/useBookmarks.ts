import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { Bookmark } from "../shared/types.ts";
import type { Reader } from "./useReader.ts";
import { api } from "./api.ts";

export interface BookmarkDraft { id?: string; documentId: string; page: number; title: string; note: string }
export interface PagePlace { documentId: string; page: number }

// Bookmarks of the current course (or standalone document), the bookmark being added or edited,
// the mini reading window, and the page to go back to after jumping to a bookmark.
export function useBookmarks(r: Reader) {
  const [list, setList] = useState<Bookmark[]>([]), [error, setError] = useState("");
  const [draft, setDraft] = useState<BookmarkDraft>();
  const [peek, setPeek] = useState<PagePlace>();
  const [returnTo, setReturnTo] = useState<PagePlace>();
  const scope = r.courseId || r.docId, activeScope = useRef(scope);
  activeScope.current = scope;
  const query = r.courseId ? `courseId=${r.courseId}` : `documentId=${r.docId}`;
  useEffect(() => {
    setDraft(undefined); setPeek(undefined); setReturnTo(undefined);
    if (!r.ready || !scope) { setList([]); return; }
    let disposed = false;
    api<Bookmark[]>(`/bookmarks?${query}`)
      .then(items => { if (!disposed) { setList(items); setError(""); } })
      .catch(e => !disposed && setError(e.message));
    return () => { disposed = true; };
  }, [r.ready, scope]);
  const order = (items: Bookmark[]) => {
    const docs = r.course?.documentIds || [];
    return [...items].sort((a, b) => a.documentId === b.documentId ? a.page - b.page : docs.indexOf(a.documentId) - docs.indexOf(b.documentId));
  };
  const at = (documentId: string | undefined, page: number | undefined) => list.find(b => b.documentId === documentId && b.page === page);
  // Opens the form for the current page: its existing bookmark, or a new one titled from the page text.
  const startCurrent = async () => {
    if (!r.doc) return;
    const existing = at(r.doc.id, r.doc.page);
    if (existing) { setDraft({ id: existing.id, documentId: existing.documentId, page: existing.page, title: existing.title, note: existing.note }); return; }
    const place = { documentId: r.doc.id, page: r.doc.page };
    setDraft({ ...place, title: "", note: "" });
    const suggestion = await api<{ title: string }>(`/bookmarks/suggestion?documentId=${place.documentId}&page=${place.page}`).catch(() => ({ title: "" }));
    setDraft(d => d && !d.id && d.documentId === place.documentId && d.page === place.page && !d.title ? { ...d, title: suggestion.title } : d);
  };
  const save = async (value: BookmarkDraft) => {
    const saved = value.id
      ? await api<Bookmark>(`/bookmarks/${value.id}`, { method: "PATCH", body: JSON.stringify({ title: value.title, note: value.note }) })
      : await api<Bookmark>("/bookmarks", { method: "POST", body: JSON.stringify({ courseId: r.courseId || undefined, documentId: value.documentId, page: value.page, title: value.title, note: value.note }) });
    if (activeScope.current === scope) setList(items => order([...items.filter(b => b.id !== saved.id), saved]));
    setDraft(undefined);
    return saved;
  };
  const remove = async (id: string) => {
    await api(`/bookmarks/${id}`, { method: "DELETE" });
    setList(items => items.filter(b => b.id !== id));
    setDraft(d => (d?.id === id ? undefined : d));
  };
  // Jumping remembers where the reader was, so "返回" can bring them back to the problem they were on.
  const go = (place: PagePlace) => {
    if (r.workspaceView === "reading" && r.doc && !(r.doc.id === place.documentId && r.doc.page === place.page)) setReturnTo({ documentId: r.doc.id, page: r.doc.page });
    r.navigateSource(place.page, place.documentId);
  };
  const goBack = () => {
    if (!returnTo) return;
    r.navigateSource(returnTo.page, returnTo.documentId);
    setReturnTo(undefined);
  };
  return { list, error, setError, draft, setDraft, startCurrent, save, remove, at, peek, setPeek, returnTo, setReturnTo, go, goBack };
}
export type Bookmarks = ReturnType<typeof useBookmarks>;

export const BookmarksContext = createContext<Bookmarks | undefined>(undefined);
export const useBookmarkContext = () => useContext(BookmarksContext);
