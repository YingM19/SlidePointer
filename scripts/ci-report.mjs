// CI helper: turns failing tests in test.log into GitHub annotations, which the public run page
// shows without signing in (job logs and summaries need a login).
import { readFileSync } from "node:fs";

const os = process.argv[2] || "ci";
const lines = readFileSync("test.log", "utf8").replace(/\r/g, "").split("\n");
const starts = lines.flatMap((line, i) => /^\s*✖/.test(line) && !/failing tests/.test(line) ? [i] : []);
for (const i of starts.slice(0, 10)) {
  const block = lines.slice(i, i + 14).join("\n").replace(/%/g, "%25").replace(/\n/g, "%0A");
  console.log(`::error title=Failing test (${os})::${block}`);
}
if (!starts.length) console.log(`::error title=Tests failed (${os})::${lines.slice(-30).join("%0A")}`);
