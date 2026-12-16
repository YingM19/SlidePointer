import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import http from "node:http";
import https from "node:https";
import { z } from "zod";
import { AIConfig } from "./ai-config.ts";

export function publicAddress(address: string) {
  const ip = address.toLowerCase();
  if (isIP(ip) === 4) {
    const [a, b, c] = ip.split(".").map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || b === 0 || b === 88 && c === 99)) || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19)) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113));
  }
  // Public unicast only; excludes loopback, mapped IPv4, local and multicast.
  return isIP(ip) === 6 && /^[23]/.test(ip) && !ip.startsWith("2001:db8:") && !ip.startsWith("2001:0:") && !ip.startsWith("2002:");
}
export async function readPublicPage(url: string, signal: AbortSignal, redirects = 0): Promise<{ url: string; title: string; text: string }> {
  const u = new URL(url);
  if (!["https:", "http:"].includes(u.protocol) || u.username || u.password || (u.port && !["80", "443"].includes(u.port))) throw Error("只支持公开 HTTP(S) 网页");
  const hostname = u.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(hostname) ? [{ address: hostname, family: isIP(hostname) }] : await lookup(hostname, { all: true });
  if (!addresses.length || addresses.some(a => !publicAddress(a.address))) throw Error("网页工具不能访问本机、私有网络或特殊地址");
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(20000)]);
  const response = await new Promise<{ status: number; location?: string; type: string; body: string }>((resolve, reject) => {
    const request = (u.protocol === "https:" ? https : http).request(u, {
      method: "GET", signal: timeout, headers: { "User-Agent": "SlidePointer/1.0", Accept: "text/html,text/plain,application/json", "Accept-Encoding": "identity" },
      lookup: ((_host: string, opts: any, cb: any) => opts?.all ? cb(null, addresses) : cb(null, addresses[0].address, addresses[0].family)) as any,
    }, res => {
      const buffers: Buffer[] = []; let size = 0;
      res.on("data", (b: Buffer) => { size += b.length; if (size > 1_500_000) { res.destroy(); reject(Error("网页内容过大，请选择更具体的页面")); } else buffers.push(b); });
      res.on("error", () => reject(Error("网页读取中断")));
      res.on("end", () => resolve({ status: res.statusCode || 0, location: res.headers.location, type: res.headers["content-type"] || "", body: Buffer.concat(buffers).toString("utf8") }));
    });
    request.on("error", () => reject(Error(signal.aborted ? "已停止" : "网页连接失败或超时"))); request.end();
  });
  if ([301, 302, 303, 307, 308].includes(response.status) && response.location) {
    if (redirects >= 3) throw Error("网页重定向次数过多");
    return readPublicPage(new URL(response.location, u).href, signal, redirects + 1);
  }
  if (response.status < 200 || response.status >= 300) throw Error(`网页返回 HTTP ${response.status}`);
  if (!/text\/|application\/(json|xhtml)/i.test(response.type)) throw Error("网页工具只读取文本或 HTML，请将 PDF 导入课件后阅读");
  const decode = (s: string) => s.replace(/&(?:nbsp|amp|lt|gt|quot|#39);/g, m => ({ "&nbsp;": " ", "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" })[m] || m);
  const title = decode(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(response.body)?.[1] || u.hostname).slice(0, 300);
  const text = decode(response.body.replace(/<(script|style|noscript|nav|footer)\b[^>]*>[\s\S]*?<\/\1>/gi, "").replace(/<\/(p|div|h[1-6]|li)>/gi, "\n").replace(/<[^>]+>/g, " ")).replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n\n").trim().slice(0, 22000);
  return { url: u.href, title, text };
}
export class ExternalServices {
  constructor(readonly config: AIConfig) {}
  web() { return { enabled: this.config.store.get<{ enabled: boolean }>("aiWeb", "web")?.enabled || false, hasKey: this.config.vault.has("web-brave"), service: "Brave Search" }; }
  async saveWeb(input: unknown) {
    const value = z.object({ enabled: z.boolean(), apiKey: z.string().max(8192).optional() }).parse(input);
    if (value.apiKey !== undefined) await this.config.vault.set("web-brave", value.apiKey.trim());
    this.config.store.put("aiWeb", { id: "web", enabled: value.enabled }); this.config.notify(); return this.web();
  }
  async search(query: string, signal: AbortSignal) {
    if (!this.web().enabled || !this.web().hasKey) throw Error("请先在工具扩展中配置 Brave Search");
    const url = new URL("https://api.search.brave.com/res/v1/web/search"); url.searchParams.set("q", query); url.searchParams.set("count", "6");
    let response: Response;
    try { response = await fetch(url, { headers: { "X-Subscription-Token": await this.config.vault.get("web-brave"), Accept: "application/json" }, signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]), redirect: "error" }); }
    catch { throw Error("Brave Search 连接失败或超时"); }
    if (!response.ok) { await response.body?.cancel(); throw Error(`Brave Search 返回 HTTP ${response.status}，请检查密钥或额度`); }
    const data = await response.json() as any;
    return { service: "Brave Search", query, results: (data.web?.results || []).slice(0, 6).map((r: any) => ({ title: String(r.title).slice(0, 300), url: String(r.url), excerpt: String(r.description || "").replace(/<[^>]*>/g, "").slice(0, 2000) })) };
  }
}
