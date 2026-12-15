import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Bookmark } from "../shared/types.ts";
import type { Reader } from "./useReader.ts";
import type { BookmarkDraft, Bookmarks } from "./useBookmarks.ts";
import { Icon } from "./controls.tsx";
import { renderUrl } from "./api.ts";
import "./bookmarks.css";

// Shows a picture of the page while the pointer rests on its bookmark, beside the list.
export function HoverPreview({ documentId, page, children }: { documentId: string; page: number; children: ReactNode }) {
  const [box, setBox] = useState<{ top: number; left: number; side: "left" | "right" }>();
  const timer = useRef(0);
  const show = (el: HTMLElement) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      const rect = el.getBoundingClientRect(), width = 360;
      const side = rect.left > width + 24 ? "left" : "right";
      setBox({ top: Math.max(12, Math.min(window.innerHeight - 290, rect.top - 40)), left: side === "left" ? rect.left - width - 12 : rect.right + 12, side });
    }, 250);
  };
  const hide = () => { window.clearTimeout(timer.current); setBox(undefined); };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <div className="bookmark-hover" onMouseEnter={e => show(e.currentTarget)} onMouseLeave={hide}>
      {children}
      {box && <div className={`bookmark-hover-card ${box.side}`} style={{ top: box.top, left: box.left }} aria-hidden="true"><img src={renderUrl(documentId, page, 0)} alt="" /><span>第 {page} 页</span></div>}
    </div>
  );
}

function BookmarkForm({ draft, onChange, onSave, onCancel }: { draft: BookmarkDraft; onChange: (d: BookmarkDraft) => void; onSave: () => void; onCancel: () => void }) {
  const title = useRef<HTMLInputElement>(null);
  useEffect(() => { title.current?.focus(); }, [draft.id, draft.documentId, draft.page]);
  return (
    <form className="bookmark-form" onSubmit={e => { e.preventDefault(); if (draft.title.trim()) onSave(); }} onKeyDown={e => { if (e.key === "Escape") { e.stopPropagation(); onCancel(); } }}>
      <div className="bookmark-form-head"><Icon name="bookmark" size={14} />{draft.id ? "编辑书签" : "新书签"} · 第 {draft.page} 页</div>
      <input ref={title} aria-label="书签标题" placeholder="标题，如：信号灯的 P、V 操作" maxLength={120} value={draft.title} onChange={e => onChange({ ...draft, title: e.target.value })} />
      <textarea aria-label="书签备注" placeholder="备注（可选）：这页为什么重要、后面哪里会用到…" maxLength={4000} rows={4} value={draft.note} onChange={e => onChange({ ...draft, note: e.target.value })} />
      <div className="bookmark-form-actions"><button type="button" onClick={onCancel}>取消</button><button type="submit" className="primary" disabled={!draft.title.trim()}>保存</button></div>
    </form>
  );
}

// The 书签 tab of the reading side panel: bookmarks of the open document only.
export function BookmarksPane({ r, b, onNavigate }: { r: Reader; b: Bookmarks; onNavigate: () => void }) {
  const [expanded, setExpanded] = useState("");
  const items = b.list.filter(x => x.documentId === r.docId);
  const current = b.at(r.doc?.id, r.doc?.page);
  const run = (task: Promise<unknown>) => void task.catch(e => b.setError(e.message));
  return (
    <section className="bookmarks-pane" aria-label="书签">
      <div className="bookmarks-toolbar">
        <button className="bookmark-add" disabled={!r.doc} onClick={() => run(b.startCurrent())} title="为当前页加书签 (M)" aria-keyshortcuts="M">
          <Icon name="bookmark" size={15} />{current ? `编辑第 ${current.page} 页的书签` : `为第 ${r.doc?.page || "-"} 页加书签`}
        </button>
        <span className="bookmarks-count">{items.length} 个</span>
      </div>
      {b.error && <p className="bookmark-error" role="alert">{b.error}<button aria-label="关闭" onClick={() => b.setError("")}>×</button></p>}
      {b.draft && b.draft.documentId === r.docId && <BookmarkForm draft={b.draft} onChange={b.setDraft} onSave={() => run(b.save(b.draft!))} onCancel={() => b.setDraft(undefined)} />}
      <div className="bookmarks-list">
        {!items.length && !b.draft && <p className="empty-note">这份课件还没有书签。翻到有关键概念或公式的页，点上面的按钮或按 M 加一个。</p>}
        {items.map(item => (
          <BookmarkRow key={item.id} item={item} active={item.page === r.doc?.page} expanded={expanded === item.id}
            onToggle={() => setExpanded(e => (e === item.id ? "" : item.id))}
            onGo={() => { b.go(item); onNavigate(); }}
            onPeek={() => b.setPeek({ documentId: item.documentId, page: item.page })}
            onEdit={() => b.setDraft({ id: item.id, documentId: item.documentId, page: item.page, title: item.title, note: item.note })}
            onRemove={() => { if (window.confirm(`删除书签「${item.title}」？`)) run(b.remove(item.id)); }} />
        ))}
      </div>
    </section>
  );
}

export function BookmarkRow({ item, label, active, expanded, onToggle, onGo, onPeek, onEdit, onRemove }: { item: Bookmark; label?: string; active?: boolean; expanded: boolean; onToggle: () => void; onGo: () => void; onPeek?: () => void; onEdit?: () => void; onRemove?: () => void }) {
  const [first, ...rest] = item.note.split("\n");
  return (
    <article className={`bookmark-row${active ? " active" : ""}`}>
      <HoverPreview documentId={item.documentId} page={item.page}>
        <button className="bookmark-go" onClick={onGo} title="跳到这一页">
          <span className="bookmark-page">{label || `第 ${item.page} 页`}</span>
          <strong>{item.title}</strong>
          {first && <small>{first}</small>}
        </button>
      </HoverPreview>
      <div className="bookmark-actions">
        {onPeek && <button onClick={onPeek} title="在小窗中预览，可前后翻页">预览</button>}
        {rest.some(l => l.trim()) && <button onClick={onToggle} aria-expanded={expanded}>{expanded ? "收起" : "备注"}</button>}
        {onEdit && <button onClick={onEdit}>编辑</button>}
        {onRemove && <button onClick={onRemove}>删除</button>}
      </div>
      {expanded && <p className="bookmark-note">{item.note}</p>}
    </article>
  );
}

// A small floating reader: starts at the bookmarked page and pages through the same document while
// the main reader stays on the page being worked on.
export function BookmarkPeek({ r, b }: { r: Reader; b: Bookmarks }) {
  const peek = b.peek!;
  const doc = r.documents.find(d => d.id === peek.documentId);
  // Opens over the reading area, clear of the side panel that lists the bookmarks.
  const [pos, setPos] = useState(() => ({ x: Math.max(16, Math.min(window.innerWidth - 540, window.innerWidth - 980)), y: 110 }));
  const drag = useRef<{ dx: number; dy: number } | undefined>(undefined);
  useEffect(() => {
    const move = (e: PointerEvent) => { if (drag.current) setPos({ x: Math.max(0, Math.min(window.innerWidth - 120, e.clientX - drag.current.dx)), y: Math.max(0, Math.min(window.innerHeight - 60, e.clientY - drag.current.dy)) }); };
    const up = () => { drag.current = undefined; };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
    return () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
  }, []);
  if (!doc) return null;
  const step = (delta: number) => b.setPeek({ ...peek, page: Math.max(1, Math.min(doc.pages, peek.page + delta)) });
  const marked = b.at(doc.id, peek.page);
  return (
    <div className="bookmark-peek" role="dialog" aria-label="书签预览窗" style={{ left: pos.x, top: pos.y }}
      onKeyDown={e => { if (e.key === "Escape") b.setPeek(undefined); if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); e.stopPropagation(); step(e.key === "ArrowLeft" ? -1 : 1); } }}>
      <header onPointerDown={e => { if ((e.target as HTMLElement).closest("button")) return; drag.current = { dx: e.clientX - pos.x, dy: e.clientY - pos.y }; }}>
        <span className="bookmark-peek-title" title={doc.name}>{marked && <Icon name="bookmark" size={12} />}{marked?.title || doc.name}</span>
        <button onClick={() => step(-1)} disabled={peek.page <= 1} aria-label="上一页"><Icon name="left" size={14} /></button>
        <span className="bookmark-peek-page">{peek.page} / {doc.pages}</span>
        <button onClick={() => step(1)} disabled={peek.page >= doc.pages} aria-label="下一页"><Icon name="right" size={14} /></button>
        <button onClick={() => { b.go(peek); b.setPeek(undefined); }} title="在主阅读区打开这一页">跳到这页</button>
        <button onClick={() => b.setPeek(undefined)} aria-label="关闭预览窗"><Icon name="close" size={14} /></button>
      </header>
      <div className="bookmark-peek-body"><img key={`${doc.id}:${peek.page}`} src={renderUrl(doc.id, peek.page, 0)} alt={`第 ${peek.page} 页`} /></div>
    </div>
  );
}
