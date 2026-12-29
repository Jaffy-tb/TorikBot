// Removes private data from error reports before they leave this machine, and gives equal
// errors the same fingerprint so the website can group them. Pure functions, no I/O.
//
// Removed: bot, player and VPN names, the Minecraft server's address, coordinates, IP and
// email addresses, URLs, logins, tokens and folders outside TorikBot. The server's address is
// only ever sent in its own field, with its own yes (reporter.js).
const crypto = require("crypto");

const MAX_MESSAGE = 1000, MAX_STACK = 8000, MAX_FRAMES = 25;
const NUM = "-?\\d+(?:\\.\\d+)?";
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// known: { bots: [], players: iterable, hosts: [], vpns: [] }
function createCleaner(known = {}) {
  const words = new Map(), phrases = [];
  const add = (list, label) => {
    for (const raw of list || []) {
      const s = String(raw || "").trim();
      if (s.length < 2) continue;
      if (/^\w+$/.test(s)) { if (!words.has(s.toLowerCase())) words.set(s.toLowerCase(), label); }
      else phrases.push([s, label]);
    }
  };
  add(known.bots, "<bot>"); add(known.players, "<player>");
  const hosts = new Set();
  for (const h of known.hosts || []) {
    const host = String(h || "").trim().toLowerCase();
    if (!host) continue;
    hosts.add(host);
    const parts = host.split(".");
    if (parts.length > 2 && !/^[\d.]+$/.test(host)) hosts.add(parts.slice(-2).join("."));   // play.example.org -> example.org
  }
  add(hosts, "<server>");
  for (const v of known.vpns || []) if (v) phrases.push([String(v), "<vpn>"]);
  phrases.sort((a, b) => b[0].length - a[0].length);
  const phraseRes = phrases.map(([s, label]) => [new RegExp(`(?<![A-Za-z0-9])${escapeRe(s)}(?![A-Za-z0-9])`, "gi"), label]);

  function text(input) {
    let s = String(input ?? "");
    // Secrets first, while they are still in one piece.
    s = s.replace(/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g, "<email>")
      .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>)]+/gi, "<url>")
      .replace(/\beyJ[\w-]+\.[\w-]+(?:\.[\w-]+)?/g, "<token>")
      .replace(/\b(Bearer|Basic)\s+[\w.~+/=-]+/gi, "$1 <token>")
      .replace(/(["']?\b(?:[\w-]*(?:password|passwd|secret|token|api[_-]?key|cookie|authorization)|pwd|pass)\b["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;}]+)/gi, "$1<hidden>")
      .replace(/(\/(?:login|l|register|reg|changepassword)\s+)\S+(?:\s+\S+)?/gi, "$1<hidden>")
      .replace(/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi, "<id>")
      .replace(/\b(?=[\w+/-]*\d)(?=[\w+/-]*[A-Za-z])[A-Za-z0-9+/_-]{32,}={0,2}/g, "<token>")
      .replace(/§./g, "");
    for (const [re, label] of phraseRes) s = s.replace(re, label);
    s = s.replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, "<ip>")
      .replace(/(?<![\w:])(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}(?![\w:])|(?<![\w:])(?:[0-9a-f]{1,4}:)+:(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*)?(?![\w:])/gi, "<ip>")
      .replace(/\b((?:ENOTFOUND|EAI_AGAIN|ESERVFAIL)\s+)\S+/g, "$1<host>")
      .replace(HOST, m => hostLike(m) ? "<host>" : m);
    // Folders: keep the part inside TorikBot, hide the rest.
    s = folders(home(inside(s)));
    // Coordinates: "x: 1, y: 2, z: 3" (also JSON), "1, 2, 3", "(1 2 3)", "at 1, 3".
    s = s.replace(new RegExp(`["']?\\bx["']?\\s*[:=]\\s*${NUM}\\s*,?\\s*(?:["']?y["']?\\s*[:=]\\s*${NUM}\\s*,?\\s*)?["']?z["']?\\s*[:=]\\s*${NUM}`, "gi"), "<pos>")
      .replace(new RegExp(`(?<![\\w.])${NUM}\\s*,\\s*${NUM}\\s*,\\s*${NUM}(?![\\w])`, "g"), "<pos>")
      .replace(new RegExp(`(?<![\\w.])${NUM}\\s+${NUM}\\s+${NUM}(?![\\w.])`, "g"), "<pos>")
      .replace(new RegExp(`\\b(at|to|near|around|from)(\\s+\\(?)${NUM}\\s*,\\s*${NUM}(?![\\w])`, "gi"), "$1$2<pos>")
      .replace(/\bY(\s*(?:[<>]=?|[=:])?\s*)-?\d+(?:\.\d+)?(?!\w)/g, "Y$1<n>")      // "below Y 12": a height
      .replace(/(?<![\w.#])-?\d{6,}(?:\.\d+)?(?!\w)/g, "<n>");                    // distances to a far base, timestamps
    if (words.size) s = s.replace(/[A-Za-z0-9_.-]*[A-Za-z0-9_]/g, tok => {
      const hit = words.get(tok.toLowerCase());
      if (hit) return hit;
      return tok.replace(/\w+/g, w => words.get(w.toLowerCase()) || w);
    });
    return s;
  }

  // A stack: the message part is cleaned like any text; frames only lose their folders, so a
  // player called "Object" can't garble them.
  function stack(input) {
    const lines = String(input ?? "").split(/\n|\s\|\s+(?=at )/);
    const first = lines.findIndex(isFrame);
    if (first < 0) return null;
    const head = text(lines.slice(0, first).join("\n").trim());
    const frames = lines.slice(first).filter(isFrame).slice(0, MAX_FRAMES).map(l => "    " + frame(l.trim()));
    return ((head ? head.slice(0, MAX_MESSAGE) + "\n" : "") + frames.join("\n")).slice(0, MAX_STACK);
  }
  return { text: s => text(s).slice(0, MAX_MESSAGE), stack };
}

// Server names nobody told us about (a hub, a transfer). Code also has dots in it, so
// "bot.players.x is not a function", "socket.io" and file names stay.
const HOST = /(?<![\w./\\$<-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9](?::\d{2,5})?(?![\w(\[$<\\/-]|\.\w| (?:is|was|must|should) (?:not|a|an|be|undefined|null)\b|'\))/gi;
const FILE = /\.(?:[cm]?js|jsx|ts|json|db|db-wal|db-shm|sqlite|node|html|css|md|txt|log|ya?ml|zip|tgz|gz|jar|png|svg|sh|env|conf|ovpn|tmp|nbt|dat|bat|exe|dll|so|py|cfg|ini|toml|xml|csv|bak|old|map|lock)$/i;
const TLD = /\.(?:com|net|org|gg|io|me|cc|tv|xyz|network|online|host|hosting|server|site|website|space|store|shop|fun|club|games?|gaming|play|party|world|zone|live|life|link|icu|top|vip|pro|pw|lol|wtf|gay|one|today|cloud|tech|dev|app|info|biz|edu|gov|mil|arpa|local|lan|home|internal|us|uk|ca|au|nz|eu|de|fr|nl|be|ch|es|pt|it|pl|cz|sk|hu|ro|bg|gr|tr|ru|su|ua|by|kz|se|no|fi|dk|ee|lt|lv|ie|br|ar|cl|mx|co|jp|kr|cn|hk|tw|sg|my|th|vn|ph|id|in|za|il|ae|ir|ly|to|tk|ml|ga|cf|gq|gd|sh|ac|la|ws|fm|am|st|nu|im|li|lu|at|rs|hr|si|is)$/i;
function hostLike(m) {
  const name = m.replace(/:\d+$/, ""), port = name !== m;
  if (/^(?:socket|engine)\.io$/i.test(name) || FILE.test(name)) return false;
  if (/^(?:bot|ctx|err|error|e|this|window|process|module|console|JSON|Object|Array|Math|settings|entity|item|block|slot|task|config)\./.test(name) || /[a-z][A-Z]/.test(name)) return port;
  return port || TLD.test(name) || name.split(".").length > 2;
}
// Any other folder on this computer: only a file's name with an ending stays.
const lastPart = p => { const f = p.split(/[\\/]/).pop(); return FILE.test(f) ? "<path>/" + f : "<path>"; };
const folders = s => s.replace(/(?:(?<![\w])[A-Za-z]:[\\/]|(?<![\w\\])\\\\(?=\w))(?:[^\\/:*?"'<>|\n]+[\\/]+)*[^\\/:*?"'<>|\s,;)]*/g, lastPart)
  .replace(/(?<![\w<>.:/)-])\/(?!api\/)(?:[^\s\/:"'<>|,;()]+\/)+[^\s\/:"'<>|,;()]*/g, lastPart);

const isFrame = l => /^\s*at\s+\S/.test(l) && (/:\d+(?::\d+)?\)?\s*$/.test(l) || /\((?:<anonymous>|native|index \d+)\)\s*$/.test(l));

// "/app/core/src/x.js" and "C:\Users\Someone\TorikBot\core\src\x.js" both become "core/src/x.js".
function inside(s) {
  return s.replace(/(?:file:\/\/\/?)?(?:[A-Za-z]:)?(?:[\\/][^\\/:*?"<>|\n()]+)*?[\\/](core[\\/](?:src|test|public)|plugins|node_modules)[\\/]/g, (m, keep) => keep.replace(/\\/g, "/") + "/");
}
// The name of a user's folder can hold spaces when more of the path follows.
const home = s => s.replace(/(?:[A-Za-z]:)?[\\/](?:home|Users|root)[\\/](?:[^\\/:"'\n]+(?=[\\/])|[^\\/\s:"')]+)/g, "<home>");
function frame(line) {
  let s = inside(line).replace(/\\/g, "/");
  // Any other absolute path: only the file's name says something useful.
  s = s.replace(/(\(|\s)(?:file:\/\/)?(?:[A-Za-z]:)?\/(?:[^/()]+\/)*([^/()]+:\d+(?::\d+)?\)?)$/, "$1$2");
  return home(s).replace(/\b[a-z]+:\/\/[^\s)]+/gi, "<url>").slice(0, 300);
}

const template = s => String(s || "").replace(/<[a-z]+>/g, "<>").replace(/-?\d+(?:\.\d+)?/g, "#").replace(/\s+/g, " ").trim().toLowerCase();

// Equal errors get the same fingerprint across installs and small code changes: line numbers,
// names and amounts don't count. With TorikBot frames in the stack, the place decides, plus
// the message up to its first colon ("not enough in storage: missing 9 Diamond").
function fingerprint({ kind, component, message, stack }) {
  const own = String(stack || "").split("\n").filter(l => isFrame(l) && /(?:core\/src|plugins)\//.test(l) && !/node_modules\//.test(l))
    .slice(0, 3).map(l => l.trim().replace(/:\d+(?::\d+)?(?=\)?$)/, ""));
  let msg = template(message);
  if (own.length) { const cut = msg.replace(/^(?:\[[^\]]*\]\s*)*(?:\w*error: )?/, "").split(":")[0]; msg = cut.length >= 8 ? cut : msg.slice(0, 80); }
  return crypto.createHash("sha256").update([kind, component, msg, ...own].join("\n")).digest("hex");
}

module.exports = { createCleaner, fingerprint, isFrame, MAX_MESSAGE, MAX_STACK };
