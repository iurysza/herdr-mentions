// Every text size and corner Mentions writes is a step of fb/tokens.js, herdr-inbox's shared scale: `node mod/mentions/check-scale.cjs`.
// Reads the sources, as a size off the scale draws without an error. Adapted from herdr-inbox shared/check-scale.cjs, which
// checks the vendored fb/ files itself.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { TEXT, RADIUS, PAGE_TEXT, INNER } = new Function(`${fs.readFileSync(path.join(__dirname, "fb/tokens.js"), "utf8").replace(/^export /gm, "")}; return { TEXT, RADIUS, PAGE_TEXT, INNER };`)();
const text = new Set([...Object.values(TEXT), ...Object.values(PAGE_TEXT)]), radius = new Set([0, ...Object.values(RADIUS), ...INNER]);

/** The off-scale literals in a source, as `line: call`. Comments don't count. */
function offScale(src) {
  return src.split("\n").flatMap((line, i) => [...line.replace(/(^|\s)\/\/.*$/, "").matchAll(/\.(text_size|rounded(?:_[a-z]+)?)\(([\d.]+)\)/g)]
    .filter(([, call, n]) => !(call === "text_size" ? text : radius).has(Number(n))).map(([hit]) => `${i + 1}: ${hit}`));
}
assert.deepEqual(offScale("a.text_size(12).rounded(5)\n// b.rounded(7)\nc.text_size(12.5).rounded_l(6)"), ["1: .rounded(5)", "3: .text_size(12.5)"]);

const found = fs.readdirSync(__dirname).filter((f) => f.endsWith(".js") && f !== "check-kit.js")
  .flatMap((f) => offScale(fs.readFileSync(path.join(__dirname, f), "utf8")).map((hit) => `${f}:${hit}`));
assert.deepEqual(found, [], `off the scale; take a step of fb/tokens.js:\n${found.join("\n")}`);
console.log("ok: every text size and corner is on the shared scale");
