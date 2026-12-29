// A synthetic month of artifacts for `demo.sh calendar`: writes <dir>/index.json and small files for it to point at.
import fs from "node:fs";
import path from "node:path";

const dir = process.argv[2];
if (!dir?.includes("/.projects/") || !dir.startsWith("/private/tmp/")) throw new Error("demo-calendar.mjs writes only into a demo's project under /private/tmp");
const now = new Date(), items = [];
const ago = (days, hour) => { const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days, hour, (hour * 7) % 60); return d.toISOString().replace(/\.\d+Z$/, "Z"); };
const add = (days, hour, title, rel, o = {}) => {
  const file = path.join(dir, rel), n = items.length + 1;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.existsSync(file)) fs.writeFileSync(file, `# ${title}\n\nSynthetic demo file.\n`);
  const { edited, undated, ...rest } = o, at = undated ? "" : ago(days, hour);
  items.push({ id: `art_${n.toString(16).padStart(8, "0")}`, project: "beacon-app", title, kind: "report", source: "file", path: file, relPath: rel, url: null, previewMode: rel.endsWith(".png") ? "image" : "markdown",
    exists: true, bytes: 100, tags: [], summary: null, pinned: false, cardId: null, taskId: null, author: null, sessionId: null, createdAt: at, updatedAt: edited ? ago(...edited) : at, ...rest });
};
const sync = { cardId: "crd_01DEMOSYNCQQ" }, perf = { cardId: "crd_01DEMOMETRIC" };
add(1, 15, "Offline sync: decision record", "sync/decision-record.md", { ...sync, pinned: true, summary: "What the offline queue promises, and why." });
add(1, 14, "Offline sync: queue contract", "sync/queue-contract.md", { ...sync, kind: "spec" });
add(1, 13, "Offline sync: flow diagram", "flow.png", { ...sync, kind: "media" });
add(1, 11, "Release readiness 4f9d2c1a-7b3e-4c55-9a10-2d6e8f0b1c22", "handoffs/release-readiness.md");
add(1, 10, `${ago(1, 10).slice(0, 10)}-crash-triage`, "reports/crash-triage.md");
add(1, 9, "Onboarding studio", "studio/index.html", { kind: "studio", previewMode: "browser" });
for (let i = 1; i <= 4; i++) add(2, 8 + i, `Scout 0${i} ${["Cold start", "Image cache", "Startup traces", "Binary size"][i - 1]}`, `swarm/scout-0${i}.md`, perf);
add(2, 16, "Cold start performance audit", "reports/perf-audit.md", { edited: [1, 16] });
add(3, 12, "Cache TTL fix", "cache-ttl.patch", { kind: "diff", previewMode: "text" });
add(5, 12, "Push notification spec", "specs/push.md", { kind: "spec", edited: [1, 12] });
for (const [d, n] of [[8, 3], [9, 1], [12, 5], [13, 2], [15, 1], [19, 4], [20, 2], [26, 1], [33, 2]]) for (let i = 0; i < n; i++) add(d, 9 + i, `Weekly notes ${d}.${i + 1}`, `notes/${d}-${i}.md`);
add(1, 12, "Sync queue handoff", "handoffs/sync-queue.md", { audience: "internal" });
add(2, 14, "Cold start worker report", "crew/cold-start.md", { audience: "internal" });
add(0, 0, "Imported sketch", "imported.md", { undated: true });
fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify({ schemaVersion: 1, project: "beacon-app", updatedAt: ago(0, 0), artifacts: items }, null, 2));
