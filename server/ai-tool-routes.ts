import type { Express } from "express";
import { z } from "zod";
import type { AIConfig } from "./ai-config.ts";
import { ExternalServices } from "./ai-external.ts";
import { NotesService } from "./notes.ts";
import type { LearningNote } from "../shared/types.ts";

// Note versions (the model's note edits keep the previous version) and the web and MCP tools the
// conversation may use.
export function aiToolRoutes(app: Express, config: AIConfig, external: ExternalServices) {
  app.get("/api/notes/:id/versions", (req, res) => {
    const current = new NotesService(config.store, config.notify).get(String(req.params.id));
    res.json([...config.store.all<LearningNote & { noteId: string }>("noteVersion").filter(n => n.noteId === current.id), current].sort((a, b) => (b.version || 1) - (a.version || 1)));
  });
  app.post("/api/notes/:id/revert", (req, res) => {
    const id = String(req.params.id), b = z.object({ version: z.number().int().positive(), expectedVersion: z.number().int().positive() }).parse(req.body);
    const previous = config.store.get<LearningNote>("noteVersion", `${id}:${b.version}`); if (!previous) throw Error("笔记历史版本不存在");
    res.json(new NotesService(config.store, config.notify).edit(id, { title: previous.title, text: previous.text, sources: previous.sources, version: b.expectedVersion }));
  });
  app.get("/api/ai/tools", (_req, res) => res.json({ web: external.web(), mcp: external.list() }));
  app.put("/api/ai/tools/web", async (req, res) => res.json(await external.saveWeb(req.body)));
  app.post("/api/ai/tools/web/check", async (_req, res) => res.json(await external.search("Brave Search API", AbortSignal.timeout(30000))));
  app.post("/api/ai/tools/mcp", async (req, res) => res.json(await external.save(undefined, req.body)));
  app.put("/api/ai/tools/mcp/:id", async (req, res) => res.json(await external.save(String(req.params.id), req.body)));
  app.post("/api/ai/tools/mcp/:id/discover", async (req, res) => res.json(await external.discover(String(req.params.id))));
  app.delete("/api/ai/tools/mcp/:id", (req, res) => { external.remove(String(req.params.id)); res.json({ ok: true }); });
}
