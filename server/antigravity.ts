import { spawn, execFile, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AIConnection, ConnectionStatus } from "../shared/ai.ts";
import type { AIModel } from "../shared/types.ts";
import type { ProviderRequest, ProviderResult } from "./ai-provider.ts";
import type { RuntimeEvent } from "./ai-runtime.ts";
import { claudeContent, type ClaudeToolEvent } from "./claude-code.ts";
import { readerToolNames } from "./reader-tools.ts";

// Antigravity's CLI (agy) is driven over the Agent Client Protocol: it takes images, keeps
// conversations on disk, resumes and forks them, and sends every permission request back to us.
export type AgyCommand = { command: string; args: string[] };
const PREFIX = "agy:";
export const isAgySession = (threadId: string) => threadId.startsWith(PREFIX);
const sessionOf = (threadId: string) => threadId.slice(PREFIX.length);

let workspace = path.join(os.tmpdir(), "slidepointer-agy");
// An empty working directory keeps project files and repositories out of every request.
export function setAgyWorkspace(dir: string) { workspace = dir; }

export function resolveAgyCommand(input: string): AgyCommand {
  const file = input.trim().replace(/^"(.*)"$/, "$1");
  if (!file || !existsSync(file) || !statSync(file).isFile()) throw Error("找不到 Antigravity CLI（agy）。请先安装 Antigravity 并在终端运行 agy 登录，或在连接设置中填写 agy.exe 路径。");
  if (/\.[cm]?js$/i.test(file)) return { command: process.execPath, args: [file] };
  return { command: file, args: [] };
}
export function discoverAgyCommand(options: { executable?: string; env?: NodeJS.ProcessEnv } = {}): AgyCommand {
  const env = options.env || process.env;
  const configured = options.executable?.trim() || env.LECTURE_AGY_PATH?.trim();
  if (configured) return resolveAgyCommand(configured);
  const name = process.platform === "win32" ? "agy.exe" : "agy";
  const folders = (Object.entries(env).find(([k]) => k.toUpperCase() === "PATH")?.[1] || "").split(path.delimiter);
  if (process.platform === "win32" && env.LOCALAPPDATA) folders.push(path.join(env.LOCALAPPDATA, "agy", "bin"));
  for (const folder of new Set(folders.map(f => f.trim().replace(/^"(.*)"$/, "$1")).filter(Boolean))) {
    const file = path.join(folder, name);
    if (existsSync(file)) return { command: file, args: [] };
  }
  throw Error("找不到 Antigravity CLI（agy）。请先安装 Antigravity 并在终端运行 agy 登录。");
}
// A Gemini API key in the environment would switch agy to per-token billing; only the account login is used.
export function agyEnv(env: NodeJS.ProcessEnv = process.env) {
  const clean: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) if (!/^(GEMINI_API_KEY|GOOGLE_API_KEY|GOOGLE_GENAI_|GOOGLE_APPLICATION_CREDENTIALS)/i.test(k)) clean[k] = v;
  return clean;
}

const efforts = ["low", "medium", "high", "xhigh", "max"];
// `agy models` lists one ID per effort (gemini-4-neon-low, …); the app shows one model with its efforts.
export function agyModels(listing: string): AIModel[] {
  const groups = new Map<string, { name: string; efforts: string[] }>();
  for (const line of listing.split(/\r?\n/)) {
    const [id, name] = line.split("\t").map(s => s?.trim());
    if (!id || !name || /orchestrator/i.test(id)) continue;
    const match = new RegExp(`^(.*)-(${efforts.join("|")})$`).exec(id);
    const base = match?.[1] || id, title = name.replace(/\s*\((Low|Medium|High|XHigh|Max)\)$/i, "");
    const group = groups.get(base) || { name: title, efforts: [] };
    if (match) group.efforts.push(match[2]);
    groups.set(base, group);
  }
  return [...groups].map(([model, g], i) => {
    const sorted = efforts.filter(e => g.efforts.includes(e));
    return { model, displayName: g.name, isDefault: i === 0, inputModalities: ["text", "image"], defaultReasoningEffort: sorted.includes("medium") ? "medium" : sorted[0] || "", supportedReasoningEfforts: sorted.map(reasoningEffort => ({ reasoningEffort, description: "" })), capabilities: { vision: true, tools: false, reasoning: sorted.length > 0 } };
  });
}
export function agyModelId(model: string, effort?: string) { return effort && efforts.includes(effort) ? `${model}-${effort}` : model; }

function run(command: AgyCommand, args: string[], env?: NodeJS.ProcessEnv) {
  mkdirSync(workspace, { recursive: true });
  return new Promise<string>((resolve, reject) => execFile(command.command, [...command.args, ...args], { cwd: workspace, env: agyEnv(env), windowsHide: true, timeout: 30000, maxBuffer: 4_000_000 }, (error, stdout) => error && !stdout ? reject(error) : resolve(stdout)));
}
export async function listAgyModels(connection: AIConnection, env?: NodeJS.ProcessEnv) {
  const models = agyModels(await run(discoverAgyCommand({ executable: connection.agyPath, env }), ["models"], env));
  if (!models.length) throw Error("Antigravity 没有返回可用模型，请在终端运行 agy 确认登录");
  return models;
}
export async function agyStatus(connection: AIConnection, env?: NodeJS.ProcessEnv): Promise<ConnectionStatus> {
  const command = discoverAgyCommand({ executable: connection.agyPath, env });
  const version = (await run(command, ["--version"], env).catch(() => "")).trim();
  let data: any;
  try { data = JSON.parse(await run(command, ["usage", "--json"], env)); } catch { data = undefined; }
  const groups: any[] = data?.command?.data?.groups || [];
  if (data?.status !== "SUCCESS" || !groups.length) return { id: connection.id, authenticated: false, version: version || undefined, error: "请在终端运行 agy，按提示用 Google 账号登录后重新检查" };
  const limits = groups.flatMap(g => (g.buckets || []).map((b: any) => ({ name: `${g.name} · ${b.window === "weekly" ? "每周" : "5 小时"}`, usedPercent: Math.round((1 - Number(b.remaining_fraction ?? 1)) * 100), resetsAt: b.reset_time && !String(b.reset_time).startsWith("1970") ? Math.floor(Date.parse(b.reset_time) / 1000) : undefined })));
  return { id: connection.id, authenticated: true, version: version || undefined, plan: "Google AI", limits };
}

function killTree(pid: number | undefined, fallback: () => void) {
  if (process.platform === "win32" && pid) {
    const killer = spawn("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    killer.on("error", fallback);
  } else fallback();
}
function failure(text: string) {
  if (/not authenticated|login|sign in|unauthori[sz]ed|401/i.test(text)) return "Antigravity 未登录或登录已过期，请在终端运行 agy 完成登录后重试";
  if (/quota|rate.?limit|resource.?exhausted|429/i.test(text)) return "Antigravity 订阅额度已用完或请求被限流，请稍后再试";
  if (/context|too long|too many tokens/i.test(text)) return "输入超出模型上下文限制，请缩小资料范围后重试";
  if (/model/i.test(text) && /not (found|available|supported)|invalid/i.test(text)) return "当前订阅无法使用所选模型，请换一个模型";
  return "Antigravity 未能完成回答，请检查连接状态后重试";
}

export class MissingAgySession extends Error {}
type Usage = NonNullable<ProviderResult["usage"]>;

// What one request may use: Antigravity's own web search, and the app's read-only course tools
// lent as an MCP server. Files, edits and commands stay off.
export type AgyTools = { web?: boolean; reader?: { command: string; args: string[]; env: Record<string, string> } };
const READER = "lecture_reader";
export function agyMcpServers(tools: AgyTools = {}) {
  return tools.reader ? [{ name: READER, command: tools.reader.command, args: tools.reader.args, env: Object.entries(tools.reader.env).map(([name, value]) => ({ name, value })) }] : [];
}
// agy writes each MCP tool's schema to a JSON file here and reads it before the first call.
export const agySchemaDir = (server: string, home = os.homedir()) => path.join(home, ".gemini", "antigravity-cli", "mcp", server);
function within(file: string, dir: string) {
  const relative = path.relative(path.resolve(dir), path.resolve(file.replace(/^\/(?=[A-Za-z]:)/, "")));
  return !!relative && !relative.startsWith("..") && !path.isAbsolute(relative);
}
// In folders agy trusts, its file reads and edits run without asking, so every tool call is
// checked as it starts: anything not allowed here stops the request.
export function agyToolAllowed(call: any, tools: AgyTools = {}, home?: string) {
  if (call?.name === "search_web" && call.kind === "search") return !!tools.web;
  if (!tools.reader) return false;
  if (call?.name === "call_mcp_tool") return call.args?.ServerName === READER && readerToolNames.includes(call.args?.ToolName);
  const files: string[] = (call?.locations || []).map((l: any) => l?.path).filter((p: unknown) => typeof p === "string");
  return call?.kind === "read" && files.length > 0 && files.every(f => within(f, agySchemaDir(READER, home)));
}
// The tool a call reports to the app; agy's own schema lookups are not shown.
function agyToolEvent(call: any): { server: string; name: string; input: Record<string, unknown> } | undefined {
  if (call?.name === "search_web") return { server: "antigravity", name: "search_web", input: call.args || {} };
  if (call?.name === "call_mcp_tool") return { server: READER, name: String(call.args?.ToolName), input: call.args?.Arguments || {} };
}
const agyResultText = (update: any) => (update?.content || []).map((c: any) => c?.content?.type === "text" ? c.content.text : "").join("\n");

// One `agy acp` process. Tool calls outside `tools` are refused or stop the request.
export class AgyClient {
  private child?: ChildProcessWithoutNullStreams;
  private ready?: Promise<void>;
  private next = 0;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private listeners = new Map<string, (update: any) => void>();
  private loaded = new Set<string>();
  private stderr = "";
  constructor(private connection: AIConnection, private env?: NodeJS.ProcessEnv, private tools: AgyTools = {}) {}
  private start() {
    return this.ready ||= (async () => {
      const command = discoverAgyCommand({ executable: this.connection.agyPath, env: this.env });
      mkdirSync(workspace, { recursive: true });
      const child = spawn(command.command, [...command.args, "acp"], { cwd: workspace, env: agyEnv(this.env), windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
      this.child = child;
      let buffer = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        buffer += chunk;
        let i: number;
        while ((i = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, i).trim(); buffer = buffer.slice(i + 1);
          if (!line) continue;
          let m: any; try { m = JSON.parse(line); } catch { continue; }
          this.message(m);
        }
      });
      child.stderr.on("data", d => { if (this.stderr.length < 20000) this.stderr += d; });
      const gone = (error: Error) => { for (const p of this.pending.values()) p.reject(error); this.pending.clear(); this.child = undefined; this.ready = undefined; this.loaded.clear(); };
      child.on("error", e => gone(Error((e as NodeJS.ErrnoException).code === "ENOENT" ? "找不到 Antigravity CLI，请检查安装或连接设置中的路径" : "无法启动 Antigravity CLI")));
      child.on("close", () => gone(Error(failure(this.stderr) + "（Antigravity 进程已退出）")));
      child.stdin.on("error", () => {});
      await this.request("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
    })();
  }
  private message(m: any) {
    if (m.id !== undefined && !m.method) {
      const p = this.pending.get(m.id); if (!p) return;
      this.pending.delete(m.id);
      if (m.error) p.reject(Object.assign(Error(String(m.error.message || "Antigravity 请求失败")), { data: m.error })); else p.resolve(m.result);
      return;
    }
    if (m.method === "session/update") { this.listeners.get(m.params?.sessionId)?.(m.params?.update); return; }
    // Only the allowed tools are approved; file edits, other reads and commands are refused.
    if (m.method === "session/request_permission") {
      const allow = agyToolAllowed(m.params?.toolCall, this.tools) && m.params?.options?.some((o: any) => o?.optionId === "allow");
      this.send({ jsonrpc: "2.0", id: m.id, result: { outcome: allow ? { outcome: "selected", optionId: "allow" } : { outcome: "cancelled" } } });
      return;
    }
    if (m.id !== undefined) this.send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Not supported by this client" } });
  }
  private send(m: unknown) { this.child?.stdin.write(JSON.stringify(m) + "\n"); }
  private request<T = any>(method: string, params: unknown) {
    return new Promise<T>((resolve, reject) => {
      if (!this.child) return reject(Error("Antigravity 进程未启动"));
      const id = ++this.next; this.pending.set(id, { resolve, reject });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }
  async create(system: string) {
    await this.start();
    const r = await this.request<{ sessionId: string }>("session/new", { cwd: workspace, mcpServers: agyMcpServers(this.tools), _meta: { antigravity: { systemPrompt: { append: system } } } });
    this.loaded.add(r.sessionId);
    return PREFIX + r.sessionId;
  }
  async fork(threadId: string) {
    await this.start();
    const r = await this.request<{ sessionId: string }>("session/fork", { sessionId: sessionOf(threadId), cwd: workspace, mcpServers: agyMcpServers(this.tools) }).catch(e => { throw /read session|not found/i.test(e.message) ? new MissingAgySession("上级会话已不在 Antigravity 中") : e; });
    this.loaded.add(r.sessionId);
    return PREFIX + r.sessionId;
  }
  private async open(id: string) {
    if (this.loaded.has(id)) return;
    await this.request("session/resume", { sessionId: id, cwd: workspace, mcpServers: agyMcpServers(this.tools) }).catch(e => { throw /read session|not found/i.test(e.message) ? new MissingAgySession("Antigravity 会话不存在") : e; });
    this.loaded.add(id);
  }
  async prompt(threadId: string, run: { model: string; effort?: string; content: any[]; signal: AbortSignal; onText?: (text: string) => void; onTool?: (event: ClaudeToolEvent) => void; timeoutMs?: number }) {
    await this.start();
    const id = sessionOf(threadId);
    await this.open(id);
    await this.request("session/set_model", { sessionId: id, modelId: agyModelId(run.model, run.effort) });
    let text = "", halted = "";
    const reported = new Set<string>();
    const limit = AbortSignal.timeout(run.timeoutMs ?? 600000);
    const stop = (reason: string) => { if (halted) return; halted = reason; void this.request("session/cancel", { sessionId: id }).catch(() => {}); void this.close(); };
    const onAbort = () => stop(run.signal.aborted ? "已停止" : "模型响应超时，请缩小任务后重试");
    run.signal.addEventListener("abort", onAbort, { once: true }); limit.addEventListener("abort", onAbort, { once: true });
    this.listeners.set(id, update => {
      if (update?.sessionUpdate === "agent_message_chunk" && update.content?.type === "text") { text += update.content.text || ""; run.onText?.(text); }
      if (update?.sessionUpdate === "tool_call") {
        if (!agyToolAllowed(update, this.tools)) return stop("Antigravity 试图使用本轮未允许的工具（读写文件或运行命令），已停止。");
        const event = agyToolEvent(update);
        if (event && update.toolCallId) { reported.add(update.toolCallId); run.onTool?.({ type: "call", id: update.toolCallId, ...event }); }
      }
      if (update?.sessionUpdate === "tool_call_update" && reported.has(update.toolCallId) && (update.status === "completed" || update.status === "failed")) {
        reported.delete(update.toolCallId);
        run.onTool?.({ type: "result", id: update.toolCallId, isError: update.status === "failed", text: agyResultText(update) });
      }
    });
    try {
      if (run.signal.aborted) throw Error("已停止");
      const result = await this.request<{ stopReason: string; usage?: any }>("session/prompt", { sessionId: id, prompt: run.content });
      if (halted) throw Error(halted);
      if (result.stopReason !== "end_turn") throw Error(result.stopReason === "max_tokens" ? "模型输出未完成（达到输出上限），请缩小任务后重试" : "Antigravity 未完整结束本轮回答，请重试");
      const u = result.usage || {}, input = (u.inputTokens || 0) + (u.cachedReadTokens || 0), output = (u.outputTokens || 0) + (u.thoughtTokens || 0);
      return { text, usage: { input, output, total: input + output } as Usage };
    } catch (e) {
      if (halted) throw Error(halted);
      if (e instanceof MissingAgySession) throw e;
      throw Error(failure(`${(e as Error).message}\n${this.stderr}`));
    } finally {
      this.listeners.delete(id);
      run.signal.removeEventListener("abort", onAbort); limit.removeEventListener("abort", onAbort);
    }
  }
  // Resolves once the process is gone, so its conversations can be cleaned up afterwards.
  close() {
    const child = this.child; this.child = undefined; this.ready = undefined; this.loaded.clear();
    if (!child || child.exitCode !== null) return Promise.resolve();
    return new Promise<void>(resolve => {
      const done = () => { clearTimeout(timer); resolve(); };
      const timer = setTimeout(done, 5000);
      child.once("close", done);
      killTree(child.pid, () => child.kill());
    });
  }
}

// Saved conversations hold page images; one-off requests and deleted owners are removed with agy itself.
export function deleteAgySessions(threadIds: string[], connection?: Pick<AIConnection, "agyPath">, env?: NodeJS.ProcessEnv) {
  const ids = threadIds.filter(isAgySession).map(sessionOf).filter(id => /^[0-9a-f-]{36}$/i.test(id));
  if (!ids.length) return Promise.resolve();
  return run(discoverAgyCommand({ executable: connection?.agyPath, env }), ["conversations", "clean", "--yes", ...ids], env).then(out => { if (!/Deleted \d+/.test(out)) throw Error("Antigravity 会话未能删除"); });
}

// Request blocks as the CLI expects them: Anthropic-style image sources become ACP image blocks.
export function agyContent(req: Pick<ProviderRequest, "messages" | "images">) {
  return claudeContent(req).map((b: any) => b.type === "image" ? { type: "image", mimeType: b.source.media_type, data: b.source.data } : b);
}
export async function invokeAntigravity(connection: AIConnection, req: ProviderRequest, env?: NodeJS.ProcessEnv): Promise<ProviderResult> {
  if (req.tools?.length) throw Error("Antigravity 连接不能经 API 适配器传入工具");
  const client = new AgyClient(connection, env);
  let thread = "";
  try {
    thread = await client.create(req.system);
    const r = await client.prompt(thread, { model: req.model, effort: req.effort, content: agyContent(req), signal: req.signal, onText: req.onText });
    return { text: r.text, toolCalls: [], usage: r.usage };
  } finally { void client.close().then(() => thread ? deleteAgySessions([thread], connection, env) : undefined).catch(() => {}); }
}

// A reading or chat thread kept by Antigravity: each request sends only its own pages and question.
export class AgySessionWorker {
  private client: AgyClient;
  private model = "";
  private created: string[] = [];
  constructor(private connection: AIConnection, private options: { system: string; effort?: string; ephemeral?: boolean; env?: NodeJS.ProcessEnv; tools?: AgyTools }) { this.client = new AgyClient(connection, options.env, options.tools); }
  async thread(model: string, threadId?: string) {
    this.model = model;
    if (threadId && isAgySession(threadId)) return threadId;
    const id = await this.client.create(this.options.system); this.created.push(id); return id;
  }
  async fork(model: string, threadId: string) { this.model = model; return this.client.fork(threadId); }
  async run(threadId: string, text: string, images: string[], onEvent: RuntimeEvent, signal = new AbortController().signal, options: { effort?: string; model?: string; onTool?: (event: ClaudeToolEvent) => void } = {}) {
    const content = [{ type: "text", text }, ...images.map(f => ({ type: "image", mimeType: "image/png", data: readFileSync(f).toString("base64") }))];
    const r = await this.client.prompt(threadId, { model: options.model || this.model, effort: options.effort ?? this.options.effort, content, signal, onText: value => onEvent({ text: value }), onTool: options.onTool });
    onEvent({ tokenUsage: r.usage });
    return { status: "completed", text: r.text, turnId: "" };
  }
  // Interrupted requests are not read back from Antigravity; the reading runtime sends them again.
  async rpc(method: string, params: { threadId: string }) {
    if (method !== "thread/read") throw Error(`Antigravity 会话不支持 ${method}`);
    return { thread: { id: params.threadId, turns: [] } };
  }
  async shutdown() {
    await this.client.close();
    if (this.options.ephemeral && this.created.length) void deleteAgySessions(this.created, this.connection, this.options.env).catch(() => {});
  }
}
