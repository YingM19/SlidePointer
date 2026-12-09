import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { AgySessionWorker, agyContent, agySchemaDir, agyToolAllowed, agyEnv, agyModelId, agyModels, agyStatus, invokeAntigravity, setAgyWorkspace } from "../server/antigravity.ts";
import type { AIConnection } from "../shared/ai.ts";

// A stand-in for agy: answers ACP over stdio and the few plain subcommands, recording what it got.
const fakeAgy = `
import { appendFileSync } from "node:fs";
const mode = process.env.FAKE_MODE || "ok", record = process.env.FAKE_RECORD;
const log = entry => appendFileSync(record, JSON.stringify(entry) + "\\n");
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("1.5.25"); process.exit(0); }
if (args[0] === "models") { console.log("Fetching available models..."); console.log("gemini-4-neon-high\\tGemini 4 Neon (High)\\ngemini-4-neon-low\\tGemini 4 Neon (Low)\\ngemini-pro-orchestrator\\tOrchestrator (Carbon)\\nclaude-sonnet-5-5-medium\\tClaude Sonnet 5.5 (Medium)"); process.exit(0); }
if (args[0] === "usage") { console.log(JSON.stringify(mode === "loggedout" ? { status: "ERROR" } : { status: "SUCCESS", command: { data: { groups: [{ name: "Gemini Models", buckets: [{ window: "weekly", remaining_fraction: 0.75, reset_time: "2026-12-14T15:30:02Z" }, { window: "5h", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" }] }] } } })); process.exit(0); }
if (args[0] === "conversations") { log({ clean: args.slice(2) }); console.log("Deleted " + (args.length - 3) + " conversation(s)"); process.exit(0); }
if (args[0] !== "acp") process.exit(2);
log({ env: Object.keys(process.env).filter(k => /GEMINI|GOOGLE/.test(k)), cwd: process.cwd() });
const known = new Set(["existing"]); let next = 0, buffer = "";
const out = m => process.stdout.write(JSON.stringify(m) + "\\n");
const update = (sessionId, u) => out({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: u } });
process.stdin.on("data", d => { buffer += d; let i; while ((i = buffer.indexOf("\\n")) >= 0) { const line = buffer.slice(0, i); buffer = buffer.slice(i + 1); if (line.trim()) handle(JSON.parse(line)); } });
function handle(m) {
  if (!m.method) { log({ reply: m }); return; }
  log({ method: m.method, params: m.params });
  const reply = result => out({ jsonrpc: "2.0", id: m.id, result });
  if (m.method === "initialize") return reply({ protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } } });
  if (m.method === "session/new") { const id = "1111111" + (++next) + "-0000-4000-8000-000000000000"; known.add(id); return reply({ sessionId: id }); }
  if (m.method === "session/fork") { if (!known.has(m.params.sessionId)) return out({ jsonrpc: "2.0", id: m.id, error: { code: -32603, message: "Failed to read session " + m.params.sessionId } }); const id = "2222222" + (++next) + "-0000-4000-8000-000000000000"; known.add(id); return reply({ sessionId: id }); }
  if (m.method === "session/resume") return known.has(m.params.sessionId) ? reply({}) : out({ jsonrpc: "2.0", id: m.id, error: { code: -32603, message: "Failed to read session " + m.params.sessionId + "; retry, or load it with session/load" } });
  if (m.method === "session/set_model" || m.method === "session/cancel") return reply({});
  if (m.method === "session/prompt") {
    const s = m.params.sessionId;
    if (mode === "tool") { update(s, { sessionUpdate: "tool_call", toolCallId: "t1", name: "write_file", kind: "edit", locations: [{ path: process.cwd() + "/x.txt" }] }); return; }
    if (mode === "tools") {
      const mcp = { toolCallId: "m1", name: "call_mcp_tool", kind: "execute", args: { ServerName: "lecture_reader", ToolName: "search_course", Arguments: { query: "曼彻斯特" } } };
      update(s, { sessionUpdate: "tool_call", toolCallId: "w1", name: "search_web", kind: "search", args: { query: "RFC 793" } });
      update(s, { sessionUpdate: "tool_call_update", toolCallId: "w1", name: "search_web", kind: "search", status: "completed", content: [{ type: "content", content: { type: "text", text: "results" } }] });
      update(s, { sessionUpdate: "tool_call", ...mcp, status: "in_progress" });
      out({ jsonrpc: "2.0", id: 98, method: "session/request_permission", params: { sessionId: s, toolCall: { ...mcp, status: "pending" }, options: [{ optionId: "allow", kind: "allow_once" }, { optionId: "deny", kind: "reject_once" }] } });
      const sources = [{ id: "src-24", documentId: "doc-a", page: 24, text: "曼彻斯特编码" }, { id: "src-x", documentId: "other", page: 1, text: "x" }];
      update(s, { sessionUpdate: "tool_call_update", ...mcp, status: "completed", content: [{ type: "content", content: { type: "text", text: JSON.stringify({ sources }) } }] });
    }
    if (mode === "permission") out({ jsonrpc: "2.0", id: 99, method: "session/request_permission", params: { sessionId: s, options: [{ optionId: "allow" }] } });
    update(s, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "secret" } });
    update(s, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "你好" } });
    update(s, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "，世界" } });
    return setTimeout(() => reply({ stopReason: "end_turn", usage: { inputTokens: 10, cachedReadTokens: 30, outputTokens: 5, thoughtTokens: 2 } }), 20);
  }
  out({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "unknown" } });
}
`;
const dir = mkdtempSync(path.join(tmpdir(), "agy-test-"));
const cli = path.join(dir, "fake-agy.mjs"), record = path.join(dir, "record.jsonl");
writeFileSync(cli, fakeAgy);
setAgyWorkspace(path.join(dir, "workspace"));
test.after(async () => { for (let i = 0; i < 40; i++) { try { rmSync(dir, { recursive: true, force: true }); return; } catch { await new Promise(r => setTimeout(r, 250)); } } });

const connection: AIConnection = { id: "g1", name: "Antigravity", protocol: "antigravity", baseUrl: "", enabled: true, models: [], agyPath: cli, createdAt: "", updatedAt: "" };
const env = (mode = "ok") => ({ PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, FAKE_MODE: mode, FAKE_RECORD: record, GEMINI_API_KEY: "should-not-pass", GOOGLE_API_KEY: "nor-this" });
const entries = () => existsSync(record) ? readFileSync(record, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)) : [];
const reset = () => writeFileSync(record, "");
const request = (extra = {}) => ({ model: "gemini-4-neon", effort: "low", system: "你是课件助手", messages: [{ role: "user" as const, text: "解释这一页" }], images: ["data:image/png;base64,iVBORw0KGgo="], signal: new AbortController().signal, ...extra });

test("model listing groups efforts per model and skips orchestrators", () => {
  const models = agyModels("Fetching...\ngemini-4-neon-high\tGemini 4 Neon (High)\ngemini-4-neon-low\tGemini 4 Neon (Low)\ngemini-pro-orchestrator\tOrchestrator (Carbon)\nclaude-sonnet-5-5-medium\tClaude Sonnet 5.5 (Medium)");
  assert.deepEqual(models.map(m => [m.model, m.displayName, m.supportedReasoningEfforts.map(e => e.reasoningEffort), m.defaultReasoningEffort]), [["gemini-4-neon", "Gemini 4 Neon", ["low", "high"], "low"], ["claude-sonnet-5-5", "Claude Sonnet 5.5", ["medium"], "medium"]]);
  assert.ok(models.every(m => m.capabilities?.vision === true && m.capabilities.tools === false));
  assert.equal(agyModelId("gemini-4-neon", "high"), "gemini-4-neon-high");
  assert.equal(agyModelId("some-model"), "some-model");
});

test("status reads login and quota from agy usage; a failed usage means not logged in", async () => {
  const status = await agyStatus(connection, env());
  assert.equal(status.authenticated, true); assert.equal(status.version, "1.5.25");
  assert.deepEqual(status.limits?.map(l => [l.name, l.usedPercent, !!l.resetsAt]), [["Gemini Models · 每周", 25, true], ["Gemini Models · 5 小时", 0, false]]);
  assert.equal((await agyStatus(connection, env("loggedout"))).authenticated, false);
});

test("one-off requests: system prompt appended, images as ACP blocks, effort in the model id, no API key, session cleaned", async () => {
  reset();
  const seen: string[] = [];
  const r = await invokeAntigravity(connection, request({ onText: (t: string) => seen.push(t) }), env());
  assert.equal(r.text, "你好，世界"); assert.deepEqual(seen, ["你好", "你好，世界"]);
  assert.deepEqual(r.usage, { input: 40, output: 7, total: 47 });
  const log = entries();
  assert.deepEqual(log[0].env, [], "Gemini and Google API keys are removed");
  assert.equal(realpathSync(log[0].cwd), realpathSync(path.join(dir, "workspace")), "macOS 的 /var 实际是 /private/var，按真实路径比较");
  assert.equal(log.find(e => e.method === "session/new").params._meta.antigravity.systemPrompt.append, "你是课件助手");
  assert.equal(log.find(e => e.method === "session/set_model").params.modelId, "gemini-4-neon-low");
  assert.deepEqual(log.find(e => e.method === "session/prompt").params.prompt, [{ type: "text", text: "解释这一页" }, { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" }]);
  for (let i = 0; i < 40 && !entries().some(e => e.clean); i++) await new Promise(r => setTimeout(r, 50));
  assert.deepEqual(entries().find(e => e.clean)?.clean, ["--yes", "11111111-0000-4000-8000-000000000000"]);
  assert.deepEqual(agyEnv({ GEMINI_API_KEY: "x", PATH: "p" }), { PATH: "p" });
  assert.deepEqual(agyContent({ messages: [{ role: "user", text: "a" }] }), [{ type: "text", text: "a" }]);
});

test("reading sessions continue an existing conversation, fork one, and say clearly when it is gone", async () => {
  reset();
  const worker = new AgySessionWorker(connection, { system: "阅读助手", effort: "high", env: env() });
  try {
    const thread = await worker.thread("gemini-4-neon", "agy:existing");
    assert.equal(thread, "agy:existing");
    const r = await worker.run(thread, "第一批", [], () => {});
    assert.equal(r.text, "你好，世界");
    assert.ok(entries().some(e => e.method === "session/resume" && e.params.sessionId === "existing"));
    assert.equal(entries().find(e => e.method === "session/set_model").params.modelId, "gemini-4-neon-high");
    const child = await worker.fork("gemini-4-neon", thread);
    assert.match(child, /^agy:2222222/);
    await assert.rejects(worker.run("agy:00000000-0000-4000-8000-000000000000", "x", [], () => {}), /会话不存在/);
    await assert.rejects(worker.fork("gemini-4-neon", "agy:00000000-0000-4000-8000-000000000000"), /上级会话已不在/);
  } finally { await worker.shutdown(); }
});

test("only web search, the course tools and their schema files are allowed", () => {
  const home = path.join(dir, "home"), tools = { web: true, reader: { command: "node", args: [], env: {} } };
  const schema = path.join(agySchemaDir("lecture_reader", home), "search_course.json");
  assert.equal(agyToolAllowed({ name: "search_web", kind: "search" }, tools, home), true);
  assert.equal(agyToolAllowed({ name: "search_web", kind: "search" }, { reader: tools.reader }, home), false, "web search needs 联网");
  assert.equal(agyToolAllowed({ name: "call_mcp_tool", kind: "execute", args: { ServerName: "lecture_reader", ToolName: "read_pages" } }, tools, home), true);
  assert.equal(agyToolAllowed({ name: "call_mcp_tool", kind: "execute", args: { ServerName: "other", ToolName: "read_pages" } }, tools, home), false);
  assert.equal(agyToolAllowed({ name: "call_mcp_tool", kind: "execute", args: { ServerName: "lecture_reader", ToolName: "update_note" } }, tools, home), false);
  // agy reports paths both as C:\x and /C:/x.
  assert.equal(agyToolAllowed({ name: "read_file", kind: "read", locations: [{ path: schema }] }, tools, home), true);
  if (process.platform === "win32") assert.equal(agyToolAllowed({ name: "read_file", kind: "read", locations: [{ path: "/" + schema.replace(/\\/g, "/") }] }, tools, home), true);
  assert.equal(agyToolAllowed({ name: "read_file", kind: "read", locations: [{ path: path.join(schema, "..", "..", "other", "x.json") }] }, tools, home), false);
  assert.equal(agyToolAllowed({ name: "read_file", kind: "read", locations: [{ path: path.join(dir, "secret.txt") }] }, tools, home), false);
  assert.equal(agyToolAllowed({ name: "read_file", kind: "read", locations: [] }, tools, home), false);
  assert.equal(agyToolAllowed({ name: "write_file", kind: "edit", locations: [{ path: schema }] }, tools, home), false);
  assert.equal(agyToolAllowed({ name: "run_command", kind: "execute" }, tools, home), false);
  assert.equal(agyToolAllowed({ name: "read_file", kind: "read", locations: [{ path: schema }] }, { web: true }, home), false, "schema reads only with course tools");
});

test("allowed tools run with their MCP server, are approved, and are reported with their results", async () => {
  reset();
  const tools = { web: true, reader: { command: "node", args: ["reader.ts"], env: { LECTURE_TOOL_REQUEST: "r1" } } };
  const worker = new AgySessionWorker(connection, { system: "阅读助手", env: env("tools"), tools });
  const events: any[] = [];
  try {
    const thread = await worker.thread("gemini-4-neon", "agy:existing");
    const r = await worker.run(thread, "问题", [], () => {}, undefined, { onTool: e => events.push(e) });
    assert.equal(r.text, "你好，世界");
  } finally { await worker.shutdown(); }
  assert.deepEqual(entries().find(e => e.method === "session/resume").params.mcpServers, [{ name: "lecture_reader", command: "node", args: ["reader.ts"], env: [{ name: "LECTURE_TOOL_REQUEST", value: "r1" }] }]);
  assert.deepEqual(entries().find(e => e.reply?.id === 98)?.reply.result, { outcome: { outcome: "selected", optionId: "allow" } });
  assert.deepEqual(events.map(e => [e.type, e.name || "", e.isError ?? ""]), [["call", "search_web", ""], ["result", "", false], ["call", "search_course", ""], ["result", "", false]]);
  assert.deepEqual(events[2].input, { query: "曼彻斯特" });
  assert.match(events[3].text, /src-24/);
});

test("built-in tools stop the request and permission requests are refused", async () => {
  await assert.rejects(invokeAntigravity(connection, request(), env("tool")), /未允许的工具/);
  reset();
  await invokeAntigravity(connection, request(), env("permission"));
  assert.deepEqual(entries().find(e => e.reply?.id === 99)?.reply.result, { outcome: { outcome: "cancelled" } });
});
