// Asks a running TorikBot to stop and waits for it (exit code 1: it is still running). The installer
// and the uninstaller run this (on Linux: torikbot --quit), so no files are in use and the bots leave the server properly.
const fs = require("node:fs"), path = require("node:path");
const { files, alive } = require("./backend");
const { dataFolder } = require("./edition.json");

async function main() {
  const at = files(process.env.TORIKBOT_HOME || path.join(process.env.LOCALAPPDATA || "", dataFolder));
  let r; try { r = JSON.parse(fs.readFileSync(at.running, "utf8")); } catch { return 0; }
  if (!alive(r.pid)) return 0;
  fs.writeFileSync(at.stop, "");
  for (let i = 0; i < 80; i++) {
    await new Promise(f => setTimeout(f, 500));
    if (!alive(r.pid)) return 0;
    // Nobody picked the request up: the number now belongs to another program.
    if (i === 10 && fs.existsSync(at.stop)) { fs.rmSync(at.stop, { force: true }); return 0; }
  }
  return 1;
}
main().then(code => process.exit(code), () => process.exit(1));
