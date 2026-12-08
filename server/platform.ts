import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";

// Everything that differs between Windows and macOS lives here; the rest of the server is platform-neutral.
export const isWindows = process.platform === "win32";
export const isMac = process.platform === "darwin";

// On macOS and Linux a child started in its own process group can be stopped together with
// everything it spawned (CLI helpers, LibreOffice workers). Windows uses taskkill /T instead.
export const processGroup = isWindows ? {} : { detached: true };
export function killTree(child: Pick<ChildProcess, "pid" | "kill">) {
  const pid = child.pid;
  if (!pid) { child.kill(); return; }
  if (isWindows) {
    const killer = spawn("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    killer.on("error", () => child.kill());
    return;
  }
  try { process.kill(-pid, "SIGTERM"); } catch { child.kill(); }
}

// Native folder dialog; resolves "" when the user cancels.
export function pickFolder(): Promise<string> {
  if (!isWindows && !isMac) return Promise.reject(Error("目录选择器仅支持 Windows 与 macOS 桌面版"));
  const [command, args] = isWindows
    ? ["powershell.exe", ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-File", fileURLToPath(new URL("./folder-picker.ps1", import.meta.url))]]
    : ["/usr/bin/osascript", ["-e", 'POSIX path of (choose folder with prompt "SlidePointer - 选择课程文件夹")']];
  return new Promise((resolve, reject) => {
    const child = spawn(command, args as string[], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.on("data", b => (out += b.toString("utf8")));
    child.stderr.on("data", b => (err += b.toString("utf8")));
    child.on("error", reject);
    child.on("close", code => {
      // osascript reports a cancelled dialog as error -128.
      if (code !== 0) return /-128|User canceled/i.test(err) ? resolve("") : reject(Error("无法打开目录选择器"));
      resolve(macFolderPath(out));
    });
  });
}
// osascript ends a folder path with "/"; the app stores folders without it (except the root).
export function macFolderPath(out: string) { const p = out.trim(); return p.length > 1 ? p.replace(/\/+$/, "") : p; }
