#!/usr/bin/env node
// Quick tips for the website and GitHub. The texts are in tips.json; titles and what a plugin does come from plugins.json.
//   node packaging/store/quick-tips.js [--check] [--words <file>] [--without <part,part>]
// Checks tips.json and writes QUICK-TIPS.md in the top folder. --check writes nothing and only says whether that file is
// up to date. The website gets tips.json as it is. Run it for every release: it stops when a plugin has no entry, a text
// is too long, or something in "quotes" can't be found in the program any more. --words is build.js's file of words
// that must not be in it. --without takes the texts about a part of the program that a release leaves out (see PARTS)
// out of tips.json as well.
const fs = require("fs"), path = require("path");
const ROOT = path.resolve(__dirname, "../.."), OUT = path.join(ROOT, "QUICK-TIPS.md");
// Texts that can go without touching the rest: a tip under "general" by its title, a plugin's tip by how it starts, and
// a plugin's steps with what they say instead.
const PARTS = {
  flying: { general: ["Let bots fly out of trouble"] },
  "shop-buying": { tips: { crafting: "It can buy what no bot can get", building: "Bots on a build can buy what is missing" }, use: { shop: ["There is nothing to set up. Other plugins use it by themselves."] } }
};
const json = f => JSON.parse(fs.readFileSync(path.join(__dirname, f), "utf8"));
const isPlugin = n => fs.existsSync(path.join(ROOT, "plugins", n, "index.js"));
const titleOf = n => JSON.parse(fs.readFileSync(path.join(ROOT, "plugins", n, "package.json"), "utf8")).torikbot?.title || n;

// Everything a person can read in the dashboard, without the HTML.
function screenText(names) {
  const js = path.join(ROOT, "core/public/js"), files = [path.join(ROOT, "core/public/index.html"), ...fs.readdirSync(js).map(f => path.join(js, f)), ...names.map(n => path.join(ROOT, "plugins", n, "public/ui.js")).filter(f => fs.existsSync(f))];
  return `${files.map(f => fs.readFileSync(f, "utf8")).join("\n").replace(/&amp;/g, "&").replace(/\\'/g, "'").replace(/<[^<>]*>/g, "").replace(/\s+/g, " ")}\n${names.map(titleOf).join("\n")}`.toLowerCase();
}
// What is wrong with the texts, as a list of sentences. The limits are the website's.
function problems(tips, { names, screen, words = [] }) {
  const wrong = [], add = t => wrong.push(t), text = (where, t, max) => {
    if (typeof t !== "string" || !t.trim()) return add(`${where}: empty`);
    if (t.length > max) add(`${where}: ${t.length} characters, at most ${max}`);
    if (/<[a-z/!]|\*\*|__|\]\(|^#|^\s*[-*] /i.test(t)) add(`${where}: plain text only, no HTML or Markdown`);
    const quoted = [...t.matchAll(/"([^"]+)"/g)].map(m => m[1]), opened = /^Open (.+ → .+)\.$/.exec(t)?.[1];
    for (const q of [...quoted, opened].filter(Boolean)) for (const part of q.split(" → ")) if (!screen.includes(part.toLowerCase())) add(`${where}: "${part}" isn't in the program`);
  };
  if (tips.kind !== "torikbot-tips") add("kind has to be torikbot-tips");
  if (tips.general.length < 3 || tips.general.length > 12) add("general: 3 to 12 tips");
  for (const [i, t] of tips.general.entries()) {
    text(`general ${i + 1}, title`, t.title, 60); text(`general ${i + 1}`, t.text, 300);
    if (t.plugin !== undefined && !names.includes(t.plugin)) add(`general ${i + 1}: there is no plugin ${t.plugin}`);
  }
  for (const n of names) { const n2 = tips.plugins.filter(p => p.name === n).length; if (n2 !== 1) add(`${n}: ${n2 ? "more than one entry" : "no entry"}`); }
  for (const p of tips.plugins) {
    if (!names.includes(p.name)) add(`${p.name}: there is no such plugin`);
    if (p.use.length < 1 || p.use.length > 6) add(`${p.name}: 1 to 6 steps`);
    if (p.tips.length > 4) add(`${p.name}: at most 4 tips`);
    p.use.forEach((t, i) => text(`${p.name}, step ${i + 1}`, t, 300)); p.tips.forEach((t, i) => text(`${p.name}, tip ${i + 1}`, t, 300));
  }
  const all = JSON.stringify(tips).toLowerCase(), hits = words.filter(w => new RegExp(`(?<![a-z0-9])${w.replace(/[^a-z0-9 ]/g, "\\$&")}(?![a-z0-9])`).test(all));
  if (hits.length) add(`${hits.length} of the words that must not be in it are in it`);
  return wrong;
}
function leaveOut(tips, part) {
  const cut = PARTS[part];
  if (!cut) throw Error(`--without knows ${Object.keys(PARTS).join(" and ")}, not ${part}`);
  tips.general = tips.general.filter(t => !cut.general?.includes(t.title));
  for (const p of tips.plugins) {
    if (cut.tips?.[p.name]) p.tips = p.tips.filter(t => !t.startsWith(cut.tips[p.name]));
    if (cut.use?.[p.name]) p.use = cut.use[p.name];
  }
  return tips;
}
function markdown(tips, store, title) {
  const slug = s => s.toLowerCase().replace(/[^a-z0-9 -]/g, "").replace(/ /g, "-"), link = n => `[${title(n)}](#${slug(title(n))})`;
  const inGroup = g => tips.plugins.filter(p => store.plugins[p.name].group === g), groups = store.groups.filter(g => inGroup(g).length);
  return [
    "<!-- Made by packaging/store/quick-tips.js. Change packaging/store/tips.json or plugins.json instead. -->",
    "# Quick tips", "What each TorikBot plugin does and how to use it, and some handy things that are easy to miss. Words in \"quotes\" are what you see in TorikBot.",
    `- [Good to know](#good-to-know)\n${groups.map(g => `- ${g}: ${inGroup(g).map(p => link(p.name)).join(", ")}`).join("\n")}`,
    "## Good to know", tips.general.map(t => `- **${t.title}${/[?!.]$/.test(t.title) ? "" : "."}** ${t.text}`).join("\n"),
    ...groups.flatMap(g => inGroup(g).flatMap(p => [`## ${title(p.name)}`, `${store.plugins[p.name].summary} ${store.plugins[p.name].about}`,
      p.use.map((t, i) => `${i + 1}. ${t}`).join("\n"), ...(p.tips.length ? [p.tips.map(t => t.startsWith("Careful: ") ? `- **Careful:** ${t.slice(9)}` : `- Tip: ${t}`).join("\n")] : [])]))
  ].join("\n\n") + "\n";
}
function make({ words } = {}) {
  const tips = json("tips.json"), store = json("plugins.json"), names = Object.keys(store.plugins).filter(isPlugin);
  const wrong = problems(tips, { names, screen: screenText(names), words });
  if (wrong.length) throw Error(wrong.join("\n"));
  return markdown(tips, store, titleOf);
}
module.exports = { make, problems, leaveOut, PARTS, OUT };

if (require.main === module) {
  const args = process.argv.slice(2), i = args.indexOf("--words"), w = args.indexOf("--without");
  try {
    const words = i < 0 ? [] : fs.readFileSync(args[i + 1], "utf8").split(/\r?\n/).map(l => l.trim().toLowerCase()).filter(l => l && !l.startsWith("#"));
    if (i >= 0 && !words.length) throw Error("The words file has no words in it");
    if (w >= 0) {
      const tips = json("tips.json"), file = path.join(__dirname, "tips.json");
      if (args.includes("--check")) throw Error("--without changes files, --check doesn't: use one of them");
      for (const part of String(args[w + 1]).split(",")) leaveOut(tips, part.trim());
      fs.writeFileSync(file, JSON.stringify(tips, null, 2) + "\n");
    }
    const md = make({ words });
    if (!args.includes("--check")) fs.writeFileSync(OUT, md);
    else if (!fs.existsSync(OUT) || fs.readFileSync(OUT, "utf8") !== md) throw Error("QUICK-TIPS.md is out of date. Run node packaging/store/quick-tips.js");
    console.log("Quick tips are fine");
  } catch (e) { console.error(e.message); process.exit(1); }
}
