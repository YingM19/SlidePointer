import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { Store } from "./store.ts";
import { isMac, isWindows } from "./platform.ts";

// Runs a helper with the given stdin and returns stdout; secrets never appear in command arguments.
export type SecretRunner = (command: string, args: string[], input: string) => Promise<string>;
const runHelper: SecretRunner = (command, args, input) => new Promise((resolve, reject) => {
  const p = spawn(command, args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  let output = "";
  const timer = setTimeout(() => { p.kill(); reject(Error("凭据保险库响应超时")); }, 15000);
  p.stdout.on("data", b => { output += b.toString(); });
  p.stderr.resume();
  p.once("error", () => { clearTimeout(timer); reject(Error("无法启动系统凭据保险库")); });
  p.once("close", code => { clearTimeout(timer); code === 0 ? resolve(output) : reject(Error("无法读取当前用户的加密凭据")); });
  p.stdin.end(input);
});

// Windows: DPAPI for the current user; the encrypted blob stays in the database.
// macOS: the login keychain holds the secret; the database only records that one exists.
export class SecretVault {
  private service: string;
  constructor(private store: Store, private run: SecretRunner = runHelper, private platform: "windows" | "mac" | "other" = isWindows ? "windows" : isMac ? "mac" : "other") {
    // One keychain entry per data directory, so separate data folders never share keys.
    this.service = `SlidePointer ${createHash("sha256").update(store.dir).digest("hex").slice(0, 12)}`;
  }
  private dpapi(value: string, decrypt: boolean) {
    const script = `Add-Type -AssemblyName System.Security; [Console]::InputEncoding=[Text.UTF8Encoding]::new($false); [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $v=[Console]::In.ReadToEnd(); $b=${decrypt ? "[Convert]::FromBase64String($v)" : "[Text.Encoding]::UTF8.GetBytes($v)"}; $r=[Security.Cryptography.ProtectedData]::${decrypt ? "Unprotect" : "Protect"}($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write(${decrypt ? "[Text.Encoding]::UTF8.GetString($r)" : "[Convert]::ToBase64String($r)"})`;
    return this.run("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], value);
  }
  private unsupported() { return Error("凭据存储需要 Windows DPAPI 或 macOS 钥匙串；本机未启用其他明文存储方式。"); }
  has(id: string) { return !!this.store.get("aiSecret", id); }
  async set(id: string, value: string) {
    if (!value) { await this.forget(id); return; }
    if (this.platform === "windows") { this.store.put("aiSecret", { id, encrypted: await this.dpapi(value, false) }); return; }
    if (this.platform !== "mac") throw this.unsupported();
    // `security -i` reads its command from stdin; the secret goes in as hex, so no quoting is involved.
    await this.run("/usr/bin/security", ["-i"], `add-generic-password -U -s "${this.service}" -a "${id}" -X ${Buffer.from(value, "utf8").toString("hex")}\n`);
    this.store.put("aiSecret", { id, keychain: true });
  }
  async get(id: string) {
    const record = this.store.get<{ encrypted?: string; keychain?: boolean }>("aiSecret", id);
    if (!record) return "";
    if (record.keychain) {
      if (this.platform !== "mac") throw Error("这个密钥保存在 macOS 钥匙串中，请在原来的 Mac 上使用，或重新填写密钥。");
      return (await this.run("/usr/bin/security", ["find-generic-password", "-s", this.service, "-a", id, "-w"], "")).replace(/\r?\n$/, "");
    }
    if (this.platform !== "windows") throw Error("这个密钥由 Windows 加密，无法在本机解开，请重新填写密钥。");
    return this.dpapi(record.encrypted!, true);
  }
  // The record goes at once; the keychain entry follows (an orphaned entry is harmless and is overwritten on reuse).
  private async forget(id: string) {
    const record = this.store.get<{ keychain?: boolean }>("aiSecret", id);
    this.store.remove("aiSecret", id);
    if (record?.keychain && this.platform === "mac") await this.run("/usr/bin/security", ["delete-generic-password", "-s", this.service, "-a", id], "").catch(() => {});
  }
  remove(id: string) { void this.forget(id); }
}
