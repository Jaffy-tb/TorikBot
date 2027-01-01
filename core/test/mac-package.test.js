const test = require("node:test"), assert = require("node:assert/strict"), crypto = require("node:crypto"), fs = require("node:fs"), os = require("node:os"), path = require("node:path"), { execFileSync, spawnSync } = require("node:child_process");
const PACKAGING = path.join(__dirname, "../../packaging"), mac = require(path.join(PACKAGING, "mac/window/mac")), { check } = require(path.join(PACKAGING, "windows/window/updates"));
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "tb-mac-")), skip = process.platform === "win32" && "needs a Unix shell";
const edition = { app: "torikbot", name: "TorikBot" };

test("each kind of Mac takes only the update made for its chip", () => {
  const k = crypto.generateKeyPairSync("ed25519"), keys = [k.publicKey.export({ type: "spki", format: "der" }).toString("base64")];
  const described = which => { const body = Buffer.from(JSON.stringify({ app: `torikbot-mac-${which}`, version: "2.0.0", file: mac.fileName("TorikBot", which, "2.0.0"), size: 5, sha256: "0".repeat(64), notes: "" })); return { update: body.toString("base64"), signature: crypto.sign(null, body, k.privateKey).toString("base64") }; };
  const takes = (which, d) => { const s = mac.updates(edition, { which }); return check(d, { app: s.app(), name: "TorikBot", keys, file: s.file() }); };
  assert.equal(takes("apple", described("apple")).file, "TorikBot-Mac-Apple-2.0.0.zip"); assert.equal(takes("intel", described("intel")).version, "2.0.0");
  assert.throws(() => takes("apple", described("intel")), /another program/);
  assert.throws(() => check(described("apple"), { app: "torikbot", name: "TorikBot", keys }), /another program/);
});
test("sign-update.js knows every download by its name", { skip }, () => {
  const dir = temp(), k = crypto.generateKeyPairSync("ed25519"), key = path.join(dir, "key.pem"); fs.writeFileSync(key, k.privateKey.export({ type: "pkcs8", format: "pem" }));
  const copy = path.join(dir, "packaging"); fs.cpSync(PACKAGING, copy, { recursive: true });
  const e = path.join(copy, "windows/window/edition.json"); fs.writeFileSync(e, JSON.stringify({ ...JSON.parse(fs.readFileSync(e, "utf8")), updateKeys: [k.publicKey.export({ type: "spki", format: "der" }).toString("base64")] }));
  for (const [file, out, app] of [["TorikBot-Setup-9.1.0.exe", "TorikBot-9.1.0", "torikbot"], ["torikbot_9.1.0_amd64.deb", "TorikBot-9.1.0-linux", "torikbot-linux"], ["TorikBot-Mac-Apple-9.1.0.zip", "TorikBot-9.1.0-mac-apple", "torikbot-mac-apple"], ["TorikBot-Mac-Intel-9.1.0-beta.2.zip", "TorikBot-9.1.0-beta.2-mac-intel", "torikbot-mac-intel"]]) {
    fs.writeFileSync(path.join(dir, file), "x"); execFileSync(process.execPath, [path.join(copy, "windows/sign-update.js"), path.join(dir, file), "--key", key]);
    const u = JSON.parse(Buffer.from(JSON.parse(fs.readFileSync(path.join(dir, `${out}.update.json`), "utf8")).update, "base64")); assert.equal(u.app, app); assert.equal(u.file, file);
  }
  assert.equal(spawnSync(process.execPath, [path.join(copy, "windows/sign-update.js"), key, "--key", key]).status, 2);
});
// update.sh with stand-ins for the two Mac programs it calls.
function world({ damaged = false } = {}) {
  const root = temp(), bin = path.join(root, "bin"), apps = path.join(root, "Applications"), app = path.join(apps, "TorikBot.app"), reason = path.join(root, "why.txt"), zip = path.join(root, "new.zip");
  for (const d of [bin, app, path.join(root, "src/TorikBot.app")]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(app, "v"), "old"); fs.writeFileSync(path.join(root, "src/TorikBot.app/v"), "new");
  fs.writeFileSync(path.join(bin, "ditto"), `#!/bin/sh\ncp -R "${root}/src/." "$3"\n`, { mode: 0o755 }); fs.writeFileSync(path.join(bin, "codesign"), `#!/bin/sh\nexit ${damaged ? 1 : 0}\n`, { mode: 0o755 });
  const script = path.join(root, "update.sh"); fs.writeFileSync(script, fs.readFileSync(path.join(PACKAGING, "mac/window/update.sh"), "utf8").replaceAll("/usr/bin/", `${bin}/`)); fs.writeFileSync(zip, "z");
  return { app, apps, reason, run: (at = app) => spawnSync("/bin/sh", [script, zip, at, "TorikBot", reason]).status, now: () => fs.readFileSync(path.join(app, "v"), "utf8"), why: () => fs.readFileSync(reason, "utf8"), left: () => fs.readdirSync(apps) };
}
test("the update takes the old app's place and leaves nothing behind", { skip }, () => { const w = world(); assert.equal(w.run(), 0); assert.equal(w.now(), "new"); assert.deepEqual(w.left(), ["TorikBot.app"]); });
test("a damaged update, or an app macOS runs from a hidden copy, changes nothing and says why", { skip }, () => {
  const w = world({ damaged: true }); assert.equal(w.run(), 1); assert.equal(w.now(), "old"); assert.match(w.why(), /damaged/); assert.deepEqual(w.left(), ["TorikBot.app"]);
  assert.equal(w.run("/private/var/folders/x/AppTranslocation/y/d/TorikBot.app"), 1); assert.match(w.why(), /Applications folder/);
});
test("the app and update.sh agree on where the app is", () => {
  const [sh, args] = mac.updates(edition, { exe: "/Applications/TorikBot.app/Contents/MacOS/TorikBot", which: "apple" }).start("/h/window/update/u.zip"); assert.equal(sh, "/bin/sh");
  if (process.platform !== "win32") assert.deepEqual(args.slice(1), ["/h/window/update/u.zip", "/Applications/TorikBot.app", "TorikBot", "/h/window/update-problem.txt"]);
});
