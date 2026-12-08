import { spawn, type ChildProcess } from "node:child_process";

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
