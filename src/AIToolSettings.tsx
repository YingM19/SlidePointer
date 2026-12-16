import { useEffect, useState } from "react";
import type { Reader } from "./useReader.ts";
import { api } from "./api.ts";

export function AIToolSettings({ r }: { r: Reader }) {
  const [web, setWeb] = useState<{ enabled: boolean; hasKey: boolean; service: string }>({ enabled: false, hasKey: false, service: "Brave Search" }), [key, setKey] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState(""), [message, setMessage] = useState("");
  const load = async () => { const data = await api<{ web: typeof web }>("/ai/tools"); setWeb(data.web); };
  useEffect(() => { void load().catch(e => setError(e.message)); }, []);
  const perform = async (fn: () => Promise<void>) => { setBusy(true); setError(""); setMessage(""); try { await fn(); await load(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } };
  return <div className="ai-center-section ai-tools-settings"><h3>公开网络资料</h3><p className="muted">Codex 可使用订阅提供的内置搜索。API 模型通过 Brave Search 检索；每次任务仍需开启联网。</p><label className="ai-toggle"><input type="checkbox" checked={web.enabled} onChange={e => setWeb({ ...web, enabled: e.target.checked })} />启用 Brave Search</label><label className="ai-field">搜索 API 密钥<input type="password" autoComplete="new-password" value={key} onChange={e => setKey(e.target.value)} placeholder={web.hasKey ? "已保存，留空保持不变" : "填写 Brave Search API 密钥"} /></label><div className="ai-actions"><button disabled={busy} onClick={() => void perform(async () => { await api("/ai/tools/web", { method: "PUT", body: JSON.stringify({ enabled: web.enabled, apiKey: key || undefined }) }); setKey(""); setMessage("搜索服务已保存"); })}>保存搜索服务</button><button disabled={busy || !web.hasKey} onClick={() => void perform(async () => { await api("/ai/tools/web/check", { method: "POST" }); setMessage("Brave Search 已返回实际搜索结果"); })}>测试搜索</button>{web.hasKey && <button onClick={() => void perform(async () => { await api("/ai/tools/web", { method: "PUT", body: JSON.stringify({ enabled: false, apiKey: "" }) }); setMessage("搜索密钥已清除"); })}>清除密钥</button>}</div>
    {error && <p className="turn-error" role="alert">{error}</p>}{message && <p className="ai-success" role="status">{message}</p>}
  </div>;
}
