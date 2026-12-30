// The per-bot options of Combat & safety: one table that gives the defaults, checks what the
// page sends and names each option in error messages.
const NAMES = Symbol("names"), IDS = Symbol("ids");

const yes = value => ({ kind: "switch", value });
const whole = (value, min, max, label) => ({ kind: "number", value, min, max, label, whole: true });
const number = (value, min, max, label) => ({ kind: "number", value, min, max, label });
const oneOf = (value, options, label) => ({ kind: "choice", value, options, label });
const command = (value, label, empty = "refuse") => ({ kind: "command", value, label, empty });
const list = (value, style, most) => ({ kind: "list", value, style, most });

const FIELDS = {
  // Hide when someone traces the connection
  traceHide: yes(true),
  traceHideText: { kind: "text", value: "", most: 200 },   // empty = never hides
  traceHideCommand: command("/spawn", "The hide command"),
  traceHideMinutes: number(5, 1, 60, "Hide for (minutes)"),
  traceReturnCommand: command("/home", "The command to go back home", "allow"),
  traceAwayCommand: command("/rtp", "The command away from home", "allow"),
  // Run away when hurt at home
  fleeLow: yes(true),
  fleeHealth: whole(10, 1, 19, "Run away below health"),
  fleeReturnHealth: whole(18, 2, 20, "Come back at health"),
  fleeCommand: command("/rtp", "The command to run away"),
  fleeMobs: list(["warden"], NAMES, 50),
  fleeMobDistance: whole(12, 3, 32, "Leave at once distance"),
  fleeWatch: yes(true),
  // Save itself from drowning, suffocating, burning and mobs, with or without a job
  rescue: yes(true),
  rescueFight: yes(true),
  // After a death
  recoverItems: yes(true),
  useKits: yes(true),
  regear: yes(true),
  storageArmor: yes(true),
  // Safe at home
  homeSafe: yes(true),
  homeRadius: whole(250, 8, 5000, "Home distance"),
  homeAll: yes(false),
  homeSpot: { kind: "spot", value: null },
  // Player escape
  escapePlayers: yes(false),
  escapeCommand: { ...command("/rtp", "The escape command", "keep"), example: "/rtp" },
  escapeRadius: whole(64, 4, 256, "Escape distance"),
  escapeCooldown: whole(20, 3, 600, "Escape cooldown"),
  // Kill Aura
  killAura: yes(false),
  auraRange: number(4.5, 1, 6, "Kill aura range"),
  auraWallsRange: number(3, 0, 6, "Range through walls"),
  auraHostile: yes(true),
  auraNeutral: yes(true),
  auraAnimals: yes(true),
  auraPlayers: yes(false),
  auraIgnoreNamed: yes(true),
  auraIgnoreBabies: yes(true),
  auraAutoSwitch: yes(true),
  auraIgnore: list([], IDS, 64),
  auraNeverNames: list([], NAMES, 50),
  auraHitBack: yes(false),   // a neutral mob that hurt the bot, also when it leaves neutral mobs alone
  auraDefend: yes(true),
  defendRadius: whole(8, 3, 24, "Defend distance"),
  // Armor, totems, falls, flight
  autoArmor: yes(false),
  autoTotem: yes(false),
  totemMode: oneOf("strict", ["strict", "smart"], "Totem mode"),
  totemHealth: whole(10, 1, 20, "Totem health"),
  noFall: yes(false),
  noFallMode: oneOf("packet", ["packet", "bucket", "both"], "NoFall mode"),
  noFallMinDistance: number(3, 2, 20, "NoFall fall distance"),
  flight: yes(false),
  flightSpeed: number(10, 1, 40, "Flight speed"),
  flightAntiKick: yes(true),
  // Kept for old saves only: eating belongs to the Auto eat plugin
  autoEat: yes(false),
  eatHunger: whole(16, 1, 19, "Eat at hunger"),
  eatHealth: whole(10, 1, 19, "Eat at health"),
  eatMode: oneOf("any", ["any", "both", "hunger"], "Eat mode"),
  eatBlacklist: list(["enchanted_golden_apple", "chorus_fruit", "rotten_flesh", "spider_eye", "poisonous_potato", "pufferfish", "suspicious_stew"], IDS, 64)
};
const DEFAULTS = Object.freeze(Object.fromEntries(Object.entries(FIELDS).map(([k, f]) => [k, f.value])));

// What a bot that gathers or builds has instead, as long as nobody chose something else for it. It fights
// only what is after it, and near home all of this but NoFall rests.
const GATHERING = Object.freeze({ noFall: true, killAura: true, auraNeutral: false, auraAnimals: false, auraHitBack: true, autoArmor: true, autoTotem: true, homeAll: true });

const refuse = message => { throw Object.assign(new Error(message), { status: 400 }); };
const blank = v => v === null || v === undefined || (typeof v === "string" && !v.trim());

function readCommand(field, v, old) {
  const text = String(v ?? "").trim().slice(0, 100);
  if (!text && field.empty === "allow") return "";
  if (!text && field.empty === "keep") return old;
  if (!text.startsWith("/")) refuse(`${field.label} must start with / (like ${field.example || "/spawn"})`);
  return text;
}
function readList(field, v) {
  const words = (Array.isArray(v) ? v : String(v ?? "").split(/[,\n]/)).map(x => String(x ?? "").trim()).filter(Boolean);
  const tidy = field.style === IDS ? words.map(w => w.toLowerCase().replace(/^minecraft:/, "").replace(/\s+/g, "_")) : words;
  return [...new Set(tidy.filter(Boolean))].slice(0, field.most);
}
// {x,y,z}, "10 64 -20" or nothing. Whole blocks.
function readSpot(v) {
  if (blank(v)) return null;
  const parts = typeof v === "object" ? [v.x, v.y, v.z] : String(v).trim().split(/[\s,]+/);
  if (typeof v === "object" && parts.every(blank)) return null;
  const n = parts.map(p => blank(p) ? NaN : Number(p));
  if (n.length !== 3 || !n.every(Number.isFinite)) refuse("Home spot must be three numbers: x y z");
  return { x: Math.floor(n[0]), y: Math.floor(n[1]), z: Math.floor(n[2]) };
}
function readValue(field, v, old) {
  switch (field.kind) {
    case "switch": return !!v;
    case "choice": return field.options.includes(v) ? v : refuse(`${field.label} must be one of: ${field.options.join(", ")}`);
    case "command": return readCommand(field, v, old);
    case "list": return readList(field, v);
    case "text": return String(v ?? "").replace(/§./g, "").replace(/\s+/g, " ").trim().slice(0, field.most);
    case "spot": return readSpot(v);
    default: {
      if (blank(v)) return old;
      const n = field.whole ? Math.round(Number(v)) : Number(v);
      if (!(n >= field.min && n <= field.max)) refuse(`${field.label} must be a number from ${field.min} to ${field.max}`);
      return n;
    }
  }
}
// `current` with the sent fields changed. Throws (400) when one of them is wrong.
function apply(sent, current = DEFAULTS) {
  const next = { ...DEFAULTS, ...current };
  for (const [name, field] of Object.entries(FIELDS)) if (sent && Object.hasOwn(sent, name) && sent[name] !== undefined) next[name] = readValue(field, sent[name], next[name]);
  if (next.fleeReturnHealth <= next.fleeHealth) refuse("Come back at health must be higher than the health it runs away at");
  return next;
}
module.exports = { FIELDS, DEFAULTS, GATHERING, apply };
