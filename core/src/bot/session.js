// rc.108: the physics tick asks for the column under the bot, not a whole block (tick-check.js);
// that has to be in place before Mineflayer loads its physics plugin, so it comes first.
require("./tick-check").install();
const endReason = require("./end-reason"), losses = require("./losses");
const mineflayer = require("mineflayer");
// rc.83: physics asked minecraft-data for the version's data 20 times a second per bot.
require("./mcdata-memo").install();
require("./fast-splitter").install();   // rc.94: packet splitting without a thrown Error per read
// rc.86: chunk sections remember which block states are fluids (fluid-memo.js).
require("./fluid-memo").install();
// rc.107: chunk light read from packets as bytes (light-buffers.js) and a column's light unpacked
// when something first uses it (lazy-light.js).
require("./light-buffers").install();
require("./lazy-light").install();
// rc.84: route planning paced and shared between bots, blocks read once per search slice.
require("./path-budget").install();
const { pathfinder, Movements, goals } = require("mineflayer-pathfinder");
const settings = require("../config/settings");
const { log } = require("../utils/logger");
const { EventEmitter } = require("events");

const vpn = require("./vpn");
const routeFetch = require("./route-fetch");
const proxies = () => require("./proxies");   // loaded on first use: it needs the database
const serverAddress = require("./server-address");
const { lazyTablist } = require("./lazy-tablist");
const meter = require("../system/load/meter");
const CHAT_HISTORY_LIMIT = 250;

// One Minecraft account = one session. account: { id, name, username, auth, vpn }.
// Server address and version are shared by every bot (Settings → General; MC_VERSION in .env).
function createSession(account) {
const events = new EventEmitter();
let bot = null;
let last = null;   // the newest connection, also after stop() let go of it
let enabled = false;
let stops = 0;            // how often it was told to stop
let reconnectTimer = null;
let again = null;         // the proxy to come back through: the server ended the connection, not the proxy
let lastWay = null;      // the VPN or proxy of the connection that just ended
const chatHistory = [];
let lastChatFingerprint = null;
let lastChatAt = 0;
let state = { id: account.id, name: account.name, status: "offline", enabled: false, username: account.username, vpn: account.vpn || null, vpnActive: null, authCode: null, position: null, health: null, food: null, dimension: null, error: null };
const label = `[${account.name}] `;
// The saved login password never reaches the log or the chat history.
const redact = given => { const text = require("../system/secret-places").hide(given); const { redactor } = require("./auto-login"); return redactor(account.loginPassword)(redactor(account.loginPasswordNext)(text)); };
const redactDetails = d => { if (!d || !(account.loginPassword || account.loginPasswordNext)) return d; try { return JSON.parse(redact(JSON.stringify(d))); } catch { return d; } };
const slog = (level, message, details) => log(level, redact(label + message), redactDetails(details));

function snapshot() {
  state.enabled = enabled;
  if (bot && bot.entity?.position) {
    state.position = { x: bot.entity.position.x, y: bot.entity.position.y, z: bot.entity.position.z };
    const p = bot.entity.position;
    const below = bot.blockAt(p.offset(0,-0.1,0));
    state.movement = {serverCorrection: bot.storageCorrection || null, velocityY: bot.entity.velocity?.y, onGround: bot.entity.onGround, physicsEnabled: bot.physicsEnabled, floor: below?.name || null, moving: bot.pathfinder?.isMoving?.(), minY: settings.storageMinY, version: bot.version};
    Object.assign(state.movement,{packets:bot.storagePackets,lastTest:bot.storageLastTest, floorShapes:below?.shapes, floorBoundingBox:below?.boundingBox, velocity:bot.entity.velocity, flying:bot.entity.flying ?? null, gameMode:bot.game?.gameMode, manualTest:require('./movement-test').busy(bot), dependencies:Object.fromEntries(['mineflayer','mineflayer-pathfinder','minecraft-protocol','prismarine-physics'].map(n=>{try{return [n,require(n+'/package.json').version]}catch{return [n,'unknown']}}))});
    state.health = bot.health;
    state.food = bot.food;
    state.dimension = bot.game?.dimension || null;
    // rc.125: a bot in a secret place (stash holder) shows everything but where it is, here and to whoever gets this state.
    if (bot.torikSecret?.()) { state.position = null; state.dimension = null; Object.assign(state.movement, { serverCorrection: null, lastTest: null, packets: null }); }
  }
  return { ...state };
}
function emitState() { events.emit("state", snapshot()); }

function recordChat(text, kind = "server", sender = null, position = null) {
  const message = redact(String(text ?? "").trim());
  if (!message) return null;
  // Mineflayer exposes both parsed chat and formatted message events on some versions.
  // Suppress exact duplicates arriving in the same short event burst.
  const fingerprint = `${kind}|${sender || ""}|${message}`;
  const now = Date.now();
  if (fingerprint === lastChatFingerprint && now - lastChatAt < 250) return null;
  lastChatFingerprint = fingerprint;
  lastChatAt = now;
  const entry = {
    id: `${now}-${Math.random().toString(36).slice(2, 8)}`,
    timestamp: new Date(now).toISOString(),
    text: message,
    kind,
    sender: sender || null,
    position: position == null ? null : String(position)
  };
  chatHistory.push(entry);
  if (chatHistory.length > CHAT_HISTORY_LIMIT) chatHistory.splice(0, chatHistory.length - CHAT_HISTORY_LIMIT);
  events.emit("chat", entry);
  return entry;
}

function sendChat(messageText) {
  const message = String(messageText ?? "");
  if (!message.trim()) throw new Error("Enter a Minecraft chat message or command.");
  if (/[\r\n\u0000-\u001f\u007f]/.test(message)) throw new Error("Minecraft chat messages must be a single line without control characters.");
  if (Array.from(message).length > 256) throw new Error("Minecraft chat messages are limited to 256 characters.");
  if (!bot || !bot._client || bot._client.ended) throw new Error("Bot is not connected to the Minecraft server.");
  // rc.98: refused with the reason (chat-guard.js), so the page says why nothing was sent.
  require("./chat-guard").assertAllowed(message, slog, bot);
  bot.torikManualChat = true;   // typed by a person: Combat & safety holds back only the jobs' commands
  try { bot.chat(message); } finally { bot.torikManualChat = false; }
  const entry = recordChat(message, "outgoing", bot.username, "outgoing");
  slog("info", "Minecraft chat sent from web console", { length: Array.from(message).length, command: message.startsWith("/") });
  return entry;
}

function getChatHistory() { return chatHistory.slice(); }
function clearChatHistory() { chatHistory.splice(0, chatHistory.length); events.emit("chat-cleared"); }

// rc.65: a connection never belongs to the task that happened to start it (a reconnect after a
// session reset inside a task), so the new bot's events don't run as that task.
// rc.148: all work that follows from it counts as this bot's (system/load/meter.js).
let knownOn = null;   // rc.173: the server that last let this bot log in: its account exists there, whatever a prompt says
function connect() { return require("../tasks/context").detach(() => meter.forBot(account.id, connectNow)); }
function connectNow() {
  if (!enabled || bot) return;
  // rc.174: stop() lets go of a connection at once, but its "end" comes only when the server has closed it, up to
  // half a minute later on a bad line. After a changed proxy the new connection was there first, and plugins that
  // still had a bot at work kept working on the old one. So the old one ends for everybody before a new one starts.
  last?.__torikEndHub?.finish("A new connection replaces this one"); last = null;
  if (!account.username) {
    state.status = "needs_configuration";
    state.error = "Set the Minecraft username for this bot on the Bots page.";
    emitState();
    return;
  }
  const target = serverAddress.get();
  if (!target.host) {
    state.status = "needs_configuration";
    state.error = "No Minecraft server is set. Enter its address in Settings → General.";
    emitState();
    return;
  }
  // The bot's way to the server: directly, or through a VPN or a SOCKS5 proxy (both have the same functions).
  const via = (String(account.vpn || "").startsWith("proxy:") && proxies().lane(account.vpn)) || vpn;
  // "auto": any available one, spread over the bots, skipping ones that just failed.
  const auto = !!account.vpn && account.vpn === via.AUTO;
  // rc.161: it kept losing its connection there (losses.js). Asked only now, when it is known who else lost theirs.
  const often = auto && lastWay ? losses.tooOften(account.id, lastWay) : 0;
  if (often) { via.markFailed(account.id, lastWay); again = null; slog("warn", `${via.KIND} ${lastWay} lost this bot's connection ${often} times in a few minutes; trying another ${via.KIND}`); }
  lastWay = null;
  const route = auto ? (again && via.stillGood?.(again)) || via.pick(account.id) : account.vpn ? via.find(account.vpn) : null;
  again = null;
  const waiting = auto && !route ? via.waiting(account.id) : null;
  if (waiting) {
    // Bots per VPN or proxy: each has its preferred number of bots and overflow is off. Or no proxy works.
    Object.assign(state, waiting);
    emitState();
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(connect, 30000);
    reconnectTimer.unref?.();
    return;
  }
  if (account.vpn && !route) {
    state.status = "needs_configuration";
    state.error = via.missing(account.vpn);
    emitState();
    return;
  }
  state.vpnActive = route ? route.name : null;
  via.use(account.id, state.vpnActive);
  if (auto) slog("info", `Connecting through ${via.KIND} ${route.name} (any available)`);
  state.status = "connecting"; state.error = null; state.authCode = null; emitState();
  const options = {
    host: target.host, port: target.port, username: account.username,
    auth: account.auth || "microsoft", profilesFolder: settings.authFolder, version: settings.version === "auto" ? false : settings.version,
    hideErrors: false,
    // rc.106: the tab list is parsed only when something reads it (lazy-tablist.js), not on every update.
    plugins: { tablist: lazyTablist },
    // Microsoft device sign-in: show the code on the dashboard instead of only in the container log.
    onMsaCode: data => { state.authCode = { code: data.user_code, url: data.verification_uri, expiresAt: Date.now() + (data.expires_in || 900) * 1000 }; state.status = "awaiting_sign_in"; slog("warn", `Microsoft sign-in needed: open ${data.verification_uri} and enter ${data.user_code}`); emitState(); }
  };
  // Through a VPN or proxy: the game connection, and the status request before it that finds the version.
  if (route) options.connect = via.connector(route, target.host, target.port);
  bot = mineflayer.createBot(options);
  bot.setMaxListeners(40);   // core alone waits for "inject_allowed" in 11 places; Node calls more than 10 a leak
  // Before anything adds listeners: a plugin's listeners on this bot count as the plugin's work.
  meter.listen(bot, { bot: account.id, skip: ["end"] });
  meter.listen(bot._client, { bot: account.id });
  bot.on("physicsTick", () => meter.claim(meter.PARTS.walking));
  // What the server offers for download (the storage plugin's item icons) comes the same way, never from this computer's own address.
  const open = route && via.open(route);   // null: a free proxy, which carries the game and nothing else
  bot.torikFetch = !route ? globalThis.fetch : open && routeFetch.through(open);
  const session = last = bot;
  // Every "end" cleanup (core and plugins) runs from one listener: no MaxListeners warning.
  require("./end-hub").install(bot, slog);
  require("./bed-guard").install(bot, slog);   // no clicks on beds in the End and the Nether
  // Bot speed (Settings → General): pacing, setback and ghost-block signals for this bot.
  require("./speed").install(bot, account.id);
  // rc.82: bot.time follows the server's clock (26.1 sends the day clock only when it changes,
  // and Mineflayer's own count fell behind whenever physics ticks were dropped).
  require("./game-time").install(bot, slog);
  // rc.83: blockAt skips Mineflayer's painting lookup (never filled on 26.1) for every block.
  require("./fast-blocks").install(bot);
  // rc.105: each bot's own physics tick reads light blocks instead of whole ones (lite-physics.js).
  require("./lite-physics").install(bot);
  // rc.94: one socket write per bot per moment instead of one per packet (write-batch.js).
  require("./write-batch").install(bot);
  // rc.126: statistics requests and their answers are counted from the start (shared/answers.js).
  require("../shared/answers").install(bot);
  // rc.98: no message a bot sends may carry coordinates, whichever plugin, page or route it comes from (chat-guard.js).
  require("./chat-guard").install(bot, { log: slog });
  // rc.88: entities the server no longer sends are dropped every 30 s (entity-sweep.js).
  require("./entity-sweep").install(bot, slog);
  // Every chest it opens and closes (title + contents) for plugins that keep live counts.
  require("../shared/containers").install(bot, account.id);
  // Digging with an enchanted tool or helmet (Mineflayer's own dig time crashes on 26.1 items).
  bot.once("inject_allowed", () => require("../shared/enchants").fix(session));
  // Enchantment numbers -> names for custom items (red matter gear's built-in enchantments).
  { const ci = require("../shared/custom-items"); const set = () => { try { ci.setRegistry(bot.registry); } catch {} }; set(); bot.once("login", set); bot.once("spawn", set); }
  // Plugins hook into every new connection (see bots.js onConnect).
  events.emit("connected", bot);
  bot.loadPlugin(pathfinder);
  // rc.104: the pathfinder keeps its route when a block beside it only opens up, or when it digs a block the route planned to dig (route-resets.js).
  require("./route-resets").install(bot);
  // Walking that holds on a real server, for every plugin (walking.js). Before unstick, which counts the walks that fail for good.
  try { require("./walking").install(bot, { log: slog }); } catch (e) { slog("warn", `The better walking wasn't installed: ${e.message}`); }
  // A deadly fall is broken with water, a ladder or a turn to the side (catch.js). After walking.js: in the air its keys count.
  try { require("./catch").install(bot, { id: account.id, log: slog }); } catch (e) { slog("warn", `Catching falls wasn't set up: ${e.message}`); }
  // A bot stuck where it can't walk off sends itself home (unstick.js).
  try { require("./unstick").install(bot, { log: slog, goals }); } catch (e) { slog("warn", `Stuck check not installed: ${e.message}`); }
  // Flying, where the server allows it and Settings says so (flight/). After everything else that wraps the pathfinder.
  try { require("./flight").install(bot, { log: slog, tell: notice, ready: () => bot === session && spawned && authenticated }); } catch (e) { slog("warn", `Flying not set up: ${e.message}`); }
  // Long trips with an elytra and rockets, when Settings says so (elytra/). After flight/: whoever moves the bot waits until it has landed.
  try { require("./elytra").install(bot, { log: slog, ready: () => bot === session && spawned && authenticated }); } catch (e) { slog("warn", `Elytra flights not set up: ${e.message}`); }
  // While the server has the bot in an empty waiting world, its jobs wait (waiting-world.js). After everything that wraps the pathfinder.
  let place = { whenHere: fn => fn() };
  try { place = require("./waiting-world").install(bot, { id: account.id, names: [account.name, account.username], log: slog }); } catch (e) { slog("warn", `The check for waiting worlds wasn't installed: ${e.message}`); }
  // An idle bot looks at its feet while an enderman is around (enderman-eyes.js).
  require("./enderman-eyes").install(bot, account.id);
  require("./movement-test").install(bot);
  // Offline-mode servers with an authentication step: "online" (and so tasks) waits
  // for BOTH the world spawn and the server's login confirmation, whichever comes last.
  // Both flags belong to this connection only; a reconnect starts from scratch.
  let spawned = false, authenticated = false, loggedIn = false, stuckTimer = null, nextDelay = 15000;
  // rc.158: the server's words, and the first error, of this connection, and why it ended (end-reason.js).
  let kick = null, firstError = null, errorAt = 0, asked = null, askedAt = 0;
  const here = `${target.host}:${target.port} ${account.username}`;
  const whyEnded = more => {
    let latest = null; try { latest = mineflayer.latestSupportedVersion; } catch {}
    return endReason.describe({ kick, error: firstError, auth: account.auth || "microsoft", username: account.username, route: !!route, asked: Date.now() - askedAt < 300000 ? asked : null, known: knownOn === here, hasPassword: !!account.loginPassword, loggedIn, spawned, latest, ...more });
  };
  // rc.69: a connection that never logs in and never ends (Microsoft auth failed before any
  // socket opened: "Failed to obtain profile data", 2026-12-19, one bot sat on "connecting" for
  // 20 min) gets dropped and a new one started.
  const connectWatch = setTimeout(() => {
    if (bot !== session || loggedIn || state.status === "awaiting_sign_in") return;
    slog("warn", `No login within 120s (${state.error || "no answer"}); starting a new connection`);
    try { session.end("No login within 120s"); } catch { try { session._client?.end?.(); } catch {} }
    const force = setTimeout(() => {
      if (bot !== session) return; // the end handler already ran and reconnects
      via.use(account.id, null); state.vpnActive = null; state.status = "offline"; bot = null; emitState();
      if (enabled) { clearTimeout(reconnectTimer); reconnectTimer = setTimeout(connect, 15000); reconnectTimer.unref?.(); }
    }, 5000);
    force.unref?.();
  }, 120000);
  connectWatch.unref?.();
  // rc.157: and for the blocks around the bot, in a real world.
  const goOnline = () => place.whenHere(online);
  const online = () => {
    if (bot !== session || !spawned || !authenticated || state.status === "navigation_error") return;
    state.status = "online"; state.error = null; emitState();
  };
  // relog: a new account just registered (or the server refused it); this connection
  // ends on purpose, so it is not a VPN failure.
  let relog = false;
  const autoLogin = require("./auto-login");
  const login = autoLogin.install(bot, account, slog, {
    onAuthenticated: () => { authenticated = true; knownOn = here; asked = null; if (account.loginPasswordNext) events.emit("password-changed", false); if (account.needsRegister) { account.needsRegister = false; events.emit("registered"); } goOnline(); },
    onAlreadyRegistered: () => { account.needsRegister = false; events.emit("registered"); },
    onRegistered: () => {
      if (bot !== session) return;
      account.needsRegister = false; events.emit("registered");
      notice("New account registered. Reconnecting to log in.", "info");
      relog = true; nextDelay = 5000;
      setTimeout(() => { if (bot === session) { try { session.end("Registered; reconnecting to log in"); } catch { try { session._client?.end?.(); } catch {} } } }, 1500).unref?.();
    },
    onFailed: (kind, text) => {
      if (bot !== session) return;
      if (kind === "limit") { refuseAccount(session, text); return; }
      // The server never confirmed a password change (bots.js ownPassword): the new one is the right one then.
      if (kind !== "register" && account.loginPasswordNext) {
        events.emit("password-changed", true); relog = true; nextDelay = 5000;
        try { session.end("Logging in with the new password"); } catch { try { session._client?.end?.(); } catch {} }
        return;
      }
      state.error = kind === "register" ? "The server refused the registration (see the bot's chat). Change the password on the Bots page, then log in again." : "The server says the login password is wrong. Fix it on the Bots page.";
      emitState();
    },
    onTimeout: () => { if (bot === session) { state.error = "No login confirmation from the server yet. Tasks stay paused; check the bot's chat."; emitState(); } }
  });
  authenticated = !login; // no saved password: nothing to wait for
  bot.on("forcedMove", () => { if(bot===session&&bot?.entity) { const {x,y,z}=bot.entity.position; bot.storageCorrection={x,y,z,at:Date.now()}; } });
  bot.once("login", () => {
    if(bot!==session)return; loggedIn = true; state.status = "logged_in"; state.authCode = null; slog("info", "Minecraft login successful" + (route ? ` (through ${via.KIND} ${route.name})` : "")); emitState();
    // Stuck on "logged in" (no world spawn): drop the connection and, on "any available
    // VPN" or proxy, come back through a different one.
    const wait = via.stuckSeconds();
    stuckTimer = setTimeout(() => {
      if (bot !== session || spawned) return;
      if (auto && route) via.markFailed(account.id, route.name);
      const msg = `Stuck on "logged in" for ${wait}s${route ? ` through ${via.KIND} ${route.name}` : ""}; ${auto && route ? `switching to another ${via.KIND}` : "reconnecting"}`;
      slog("warn", msg); notice(msg, "info");
      nextDelay = 3000;
      try { session.end(msg); } catch { try { session._client?.end?.(msg); } catch {} }
    }, wait * 1000);
    stuckTimer.unref?.();
  });
  bot.on("spawn", () => {
    if (bot !== session) return;
    try {
      const movements = new Movements(bot);
      movements.canDig = false;
      movements.allow1by1towers = false;
      movements.scafoldingBlocks = [];
      movements.allowParkour = false;
      movements.maxDropDown = 1;
      // The STORAGE_MIN_Y safety floor is for the storage bot only. On every other bot it made
      // each step below it cost 100, so in a base below that height the
      // pathfinder found no path at all, even across open floor (trading bot, 2026-12-13).
      let isStorage = true, checkedAt = 0;
      const storageBot = () => {
        if (Date.now() - checkedAt > 2000) { checkedAt = Date.now(); try { isStorage = require("./bots").storageBotId() === account.id; } catch { isStorage = true; } }
        return isStorage;
      };
      // Blocks in unloaded chunks come back from the pathfinder with no position (the owner, 2026-12-14:
      // "Cannot read properties of undefined (reading 'y')"), so skip those.
      movements.exclusionAreasStep.push(block => block?.position && block.position.y < settings.storageMinY && storageBot() ? 100 : 0);
      bot.pathfinder.setMovements(movements);
      bot.physicsEnabled = true;
      spawned = true; clearTimeout(stuckTimer);
      if (!authenticated) state.status = "authenticating";
      slog("info", authenticated ? "Bot spawned; walking navigation initialized" : "Bot spawned; waiting for the server to confirm the login before starting tasks");
    } catch (err) {
      state.status = "navigation_error";
      state.error = err.message;
      slog("error", "Pathfinder initialization failed", { error: err.message });
    }
    emitState();
    goOnline();
  });
  // Health and food change many times a second in a fight; the 1-second state timer and this
  // coalesced push are enough (rc.64).
  let healthTimer = null;
  bot.on("health", () => { if (healthTimer) return; healthTimer = setTimeout(() => { healthTimer = null; emitState(); }, 250); healthTimer.unref?.(); });
  // The parsed chat event provides the actual Minecraft username for player messages.
  bot.on("chat", (username, message) => recordChat(message, "player", username, "chat"));
  // messagestr supplies server/system messages. Player chat is handled above to
  // avoid rendering the same chat line twice with a UUID instead of a username.
  bot.on("messagestr", (message, position) => {
    const pos = position == null ? "system" : String(position);
    // Once logged in, such words are chat or tips, no prompt for this bot.
    if (pos !== "chat" && !(login && authenticated)) { const wants = endReason.asked(message, knownOn === here ? "login" : asked); if (wants && (wants !== asked || endReason.asked(message))) { asked = wants; askedAt = Date.now(); } }
    if (pos !== "chat") recordChat(message, "server", null, pos);
  });
  const stateTimer = setInterval(emitState, 1000);
  stateTimer.unref?.();
  let ghostKick = false;
  bot.on("kicked", reason => {
    // rc.74: "You are already connected to this proxy!" right after a drop means the server
    // still holds the old session; that isn't the VPN's fault, and retrying every 5 s through
    // VPN after VPN (13 kicks in a minute, 2026-12-23) only marks good VPNs as failed.
    if (bot === session && /already connected/i.test(plainReason(reason) || "")) ghostKick = true;
    if(bot!==session)return; state.error = kick = plainReason(reason); slog("warn", `Bot kicked: ${kick}`);   // rc.72: was "[object Object]" for chat-component reasons
    // "Too many accounts on this IP" (registering or logging in): show it and stop.
    if (autoLogin.ACCOUNT_LIMIT.test(plainReason(reason))) { refuseAccount(session, plainReason(reason)); return; }
    // Through a proxy: a server that bans the bot or doesn't take proxies has said no. Stop there, don't try the next one.
    if (route && via.KIND === "Proxy") {
      if (!ghostKick && REFUSED.test(state.error)) { refuseAccount(session, state.error, "The server refused this bot"); return; }
      again = route.name;
    }
    // Kicked for moving or clicking too fast: fast mode slows this bot right down.
    if (require("./speed").mode() === "fast" && require("./speed").kicked(account.id, plainReason(reason))) notice("Kicked for what looks like an anticheat check; Fast speed slowed this bot down and stays careful for 30 minutes.", "alert");
    emitState();
  });
  // The first error of a connection is the cause; what comes after it only follows from it.
  bot.on("error", err => { if(bot!==session)return; const earlier = firstError; if (!earlier) { firstError = String(err?.message || err); errorAt = Date.now(); } if (!kick) state.error = whyEnded(); slog(earlier ? "warn" : "error", "Minecraft bot error", { error: err.message }); emitState(); });
  bot.once("end", reason => {
    clearInterval(stateTimer); clearTimeout(stuckTimer);
    // A newer connection already owns the VPN slot: leave it alone.
    if (bot === session || bot === null) { via.use(account.id, null); state.vpnActive = null; }
    if (bot !== session) return;
    const was = state.status;
    state.status = "offline";
    // rc.158: what the server or an error said before the end stays on the card, with what to do about it.
    if (spawned && firstError && Date.now() - errorAt > 60000) { if (state.error === whyEnded()) state.error = null; firstError = null; }   // long ago: not the cause
    state.error = whyEnded({ said: state.error, reason });
    if (spawned) { lastWay = route?.name || null; losses.lost(account.id, lastWay, !relog && losses.dropped({ kick, reason })); }
    // Never reached the world through this VPN (couldn't connect, kicked during login):
    // on "any available VPN", try another one soon.
    if (ghostKick && !spawned) { nextDelay = 30000; slog("warn", "The server still has this bot's last session; trying again in 30 s"); }
    else if (auto && route && !spawned && !relog && !again && nextDelay !== 3000 && was !== "awaiting_sign_in") { via.markFailed(account.id, route.name); nextDelay = 5000; slog("warn", `${via.KIND} ${route.name} did not get this bot into the server; trying another ${via.KIND}`); }
    slog("warn", `Minecraft connection ended: ${state.error}`, { reason: String(reason || ""), willReconnect: enabled });
    bot = null; emitState();
    if (enabled) {
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(connect, nextDelay);
      reconnectTimer.unref?.();
    }
  });
}
// Kick reasons arrive as chat JSON; get the readable text.
function plainReason(reason) {
  let r = reason;
  try { if (typeof r === "string" && r.trim().startsWith("{")) r = JSON.parse(r); } catch {}
  const flat = v => v == null ? "" : typeof v === "string" ? v : Array.isArray(v) ? v.map(flat).join("") : typeof v === "object" ? (flat(v.text) + flat(v.translate) + flat(v.extra) + flat(v.with) + (v.value != null ? flat(v.value) : "")) : String(v);
  const text = flat(r).replace(/§./g, "").trim();
  return text || (typeof reason === "string" ? reason : JSON.stringify(reason)) || "no reason given";
}
// The server's account-per-IP limit (too many accounts registered or logged in from
// this IP). Stop for good: no reconnect and no other VPN. The Log in switch turns off
// and the server's own words are shown on the bot's card and console.
const REFUSED = /\bbann?(ed)?\b|\bblacklist|\b(vpns?|prox(y|ies))\b.{0,60}\b(not allowed|aren't allowed|blocked|detected|disable|forbidden|prohibited)|\b(not allowed|blocked|detected|disable|turn off|using)\b.{0,40}\b(vpns?|prox(y|ies))\b/i;
function refuseAccount(current, text, what = "Server account limit") {
  const said = String(text || "").replace(/§./g, "").trim().slice(0, 300);
  const msg = `${what}${account.needsRegister ? " (the new account was not registered)" : ""}: "${said}". The bot stopped and will not retry; switch Log in back on to try again.`;
  state.error = msg; state.refused = said || "too many accounts";
  slog("warn", msg);
  notice(msg, "alert");
  events.emit("register-refused");
  enabled = false; clearTimeout(reconnectTimer); reconnectTimer = null;
  if (current === bot) bot = null;
  try { current.quit?.("Registration refused"); } catch { try { current.end?.("Registration refused"); } catch {} }
  state.status = "offline"; state.position = null;
  emitState();
}
function start() {
  if (enabled && bot) return snapshot();
  enabled = true; again = null;
  state.error = null; state.refused = null;
  slog("info", "Bot start requested");
  connect();
  emitState();
  return snapshot();
}
function stop() {
  enabled = false; stops++;
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
  const current = bot;
  bot = null;
  if (current) {
    try { current.pathfinder?.setGoal(null); current.clearControlStates(); } catch {}
    if (typeof current.quit === "function") current.quit("Stopped from TorikBot"); else current.end("Stopped from TorikBot");
  }
  state.status = "offline";
  state.position = null;
  slog("info", "Bot stopped from web control panel");
  emitState();
  return snapshot();
}
// Abandon an ambiguous window by ending the session, not by dropping or
// deleting its cursor locally. A fresh login must reconcile the durable hold.
function resetSession(current, reason) {
  if (!current || current !== bot) return false;
  bot = null;
  state.status = "offline"; state.position = null; state.error = reason;
  clearTimeout(reconnectTimer);
  try { current.pathfinder?.setGoal(null); current.clearControlStates(); } catch {}
  try { if (typeof current.end === 'function') current.end(reason); else current.quit(reason); } catch (e) { try { current._client?.end?.(reason); } catch {} slog('warn','Session close failed',{error:e.message}); }
  if (enabled) { reconnectTimer=setTimeout(connect,15000); reconnectTimer.unref?.(); }
  slog('warn','Minecraft session reset to stop an unresolved operation',{reason,willReconnect:enabled}); emitState(); return true;
}
function getBot() { return bot; }
function getState() { return snapshot(); }
function disconnect() { stop(); }
// Account details changed on the Bots page; applies on the next connection.
function update(next) { Object.assign(account, next); state.name = account.name; state.username = account.username; state.vpn = account.vpn || null; emitState(); }
// A line in this bot's dashboard console from TorikBot itself (e.g. a plugin alert).
function notice(text, kind = "alert") { return recordChat(text, kind, null, "torikbot"); }
return { id: account.id, account, notice, resetSession, connect, start, stop, stops: () => stops, getBot, getState, getChatHistory, clearChatHistory, sendChat, disconnect, update, events };
}
module.exports = { createSession, goals };
