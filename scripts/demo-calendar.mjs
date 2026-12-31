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
// Press: each report covers one day and is written the next morning.
const root = path.join(dir, "../.."), journal = path.join(root, "_journal"), editions = [];
const dayKey = (days) => { const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const page = (file, kicker, headline) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `<!doctype html><meta charset="utf-8"><title>${kicker}</title><style>:root{color-scheme:light dark}body{max-width:620px;margin:0 auto;padding:48px 32px;font:17px/1.6 Georgia,serif;background:light-dark(#fbfaf7,#171716);color:light-dark(#22211f,#e6e3dc)}small{font:13px system-ui;opacity:.65}h1{font-size:36px;line-height:1.15;margin:8px 0 20px}hr{border:0;border-top:1px solid;opacity:.2;margin:28px 0}</style><small>${kicker}</small><h1>${headline}</h1><p>The offline queue now survives a restart, and every event replays once, in order.</p><hr><h2>Shipped</h2><p>Cold start is 180 ms faster on the slowest test phone.</p><h2>Next</h2><p>Push notifications wait for a decision on quiet hours.</p>`);
};
const edition = (list, project, title, file, tags, days, summary) => {
  page(file, title, summary);
  const at = ago(days, 6);
  list.push({ id: `art_${(0x1000 + items.length + editions.length).toString(16).padStart(8, "0")}`, project, title, kind: "report", source: "file", path: file, relPath: null, url: null, previewMode: "browser",
    exists: true, bytes: 100, tags, summary, pinned: false, cardId: null, taskId: null, author: "press", sessionId: null, createdAt: at, updatedAt: at });
};
const news = ["The offline queue survives a restart", "Cold start drops by 180 ms", "Two crash fixes reach the beta", "Quiet hours need a decision", "Release checklist is ready"];
news.forEach((headline, i) => {
  const day = dayKey(i + 1);
  edition(items, "beacon-app", `Daily Report ${day}`, path.join(root, "beacon-app/journal", `${day}.html`), ["press"], i, headline);
  edition(editions, "_journal", `Front Page ${day}`, path.join(journal, "front-page", `${day}.html`), ["press", "front-page"], i, `${headline}, and three more projects moved`);
});
const sunday = now.getDay() || 7, thursday = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() - sunday - 3)), week = `${thursday.getUTCFullYear()}-W${String(Math.ceil(((thursday - Date.UTC(thursday.getUTCFullYear(), 0, 1)) / 86400000 + 1) / 7)).padStart(2, "0")}`; // of last week's Thursday
edition(editions, "_journal", `Weekly Edition ${week}`, path.join(journal, "weekly", `${week}.html`), ["press", "weekly"], sunday - 1, "A week of quieter, faster apps");
fs.mkdirSync(path.join(journal, "artifacts"), { recursive: true });
fs.writeFileSync(path.join(journal, "artifacts/index.json"), JSON.stringify({ schemaVersion: 1, project: "_journal", updatedAt: ago(0, 0), artifacts: editions }, null, 2));
fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify({ schemaVersion: 1, project: "beacon-app", updatedAt: ago(0, 0), artifacts: items }, null, 2));
