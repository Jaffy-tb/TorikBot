// Auto-login for offline-mode ("cracked") servers with an authentication step.
//
// Per connection:
//   1. Once the bot reaches play (login packet), the server may open a menu; the
//      bot clicks the button whose label contains loginButton (default "login").
//   2. Then, or after a short wait if no menu appears, it sends the login message
//      (default "/login {password}") with bot.chat(), EXACTLY ONCE.
//   3. It waits for the server's authentication-success message. The session only
//      reports "online" (so tasks start) once that message AND the world spawn have
//      both happened, in either order (see session.js).
// Timers are cleared when the connection ends; a reconnect creates a fresh login.
// The password comes from the bot's saved settings (Bots page) and is never logged.
//
// New accounts (account.needsRegister, made by "Generate new cracked account") send
// the register message instead (default "/register {password} {password}"). When the
// server confirms it, hooks.onRegistered() fires and the session reconnects to log in
// normally. If the server asks for /login instead, the account already exists: the
// bot logs in on this connection and the account is marked registered.
const DEFAULT_COMMAND = "/login {password}";
const DEFAULT_REGISTER_COMMAND = "/register {password} {password}";
const NO_MENU_WAIT_MS = 3000;     // send without a menu if none has opened by then
const CLICK_DELAY_MS = 600;
const AFTER_CLICK_MS = 1000;
const CONFIRM_TIMEOUT_MS = 60000;
const SUCCESS = /(success(fully)?|now)\s+logged\s*in|logged\s+in\s+success|login\s+success|successful(ly)?\s+login|welcome back|authenticated|you are now logged/i;
const WRONG = /(wrong|incorrect|invalid)\s+password|password\s+(is\s+)?(wrong|incorrect)/i;
const REGISTERED = /(successfully|now|been)\s+registered|register(ed)?\s+success|registration\s+(was\s+|is\s+)?(success|complete)|thanks?\s+(you\s+)?for\s+registering|account\s+(was\s+|has\s+been\s+)?(created|registered)/i;
const ALREADY = /already\s+(been\s+)?registered|already\s+have\s+an\s+account|(user(name)?|account|name)\s+(is\s+)?(already\s+)?(taken|exists|in\s+use)/i;
const REGISTER_FAILED = /password\b.{0,40}\b(too\s+(short|long|weak|simple)|unsafe|not\s+(allowed|safe)|must\s+(be|contain|have))|registration\s+(is\s+)?(disabled|closed)|passwords?\s+(do\s+not|don'?t)\s+match/i;
// The server's limit on accounts per IP. The bot stops here: it does not retry, and
// does not try another VPN to get around the limit.
const ACCOUNT_LIMIT = /(max(imum)?|too\s+many|limit\s+of|reached\s+the)\s+(number\s+of\s+)?(accounts|registrations|registered|players|connections|logins|alts)|(accounts?|registrations?|players|connections|alts)\s+(already\s+)?(logged\s+in\s+|connected\s+|registered\s+|online\s+)?(per|for|from|on|with)\s+(this|your|the\s+same|an?|one)\s+(ip|address|connection|vpn)|(ip|address)\s+(has\s+)?(already\s+)?(registered|reached|exceeded).{0,30}(accounts|limit)/i;
// No login plugin at all: the server doesn't know the command, and the bot is in the game already.
const NO_LOGIN = /unknown (or incomplete )?command|command (not found|does not exist)|commands\.help\.failed|command\.unknown/i;
const NO_LOGIN_MS = 5000;
const LOGIN_PROMPT = /\/(login|l)\b/i;

// Everything visible about an item, as plain text, for matching the button label.
function itemText(item) {
  if (!item) return "";
  const parts = [item.displayName, item.name];
  try { parts.push(typeof item.customName === "string" ? item.customName : JSON.stringify(item.customName)); } catch {}
  try { parts.push(JSON.stringify(item.customLore ?? "")); } catch {}
  return parts.filter(Boolean).join(" ").replace(/§./g, "");
}

// Hide the password anywhere it might appear in text (log lines, chat history).
function redactor(password) {
  if (!password || password.length < 3) return s => s;
  return s => typeof s === "string" ? s.split(password).join("[password]") : s;
}

// Returns null when the bot has no saved password (nothing to do: authenticated immediately).
// hooks.onAuthenticated() fires once, when the server confirms the login.
function install(bot, account, log, hooks = {}) {
  const password = account.loginPassword;
  if (!password) return null;
  let registering = !!account.needsRegister;
  let template = registering ? (account.registerCommand || DEFAULT_REGISTER_COMMAND) : (account.loginCommand || DEFAULT_COMMAND);
  let shown = template.split("{password}").join("[password]");
  const buttonWords = (account.loginButton || "login").toLowerCase();
  const matchesButton = text => { const t = text.toLowerCase(); return t.includes(buttonWords) || (registering && t.includes("register")); };
  // The account turned out to exist already: log in instead (before or after sending).
  function switchToLogin(why) {
    registering = false;
    template = account.loginCommand || DEFAULT_COMMAND;
    shown = template.split("{password}").join("[password]");
    log("info", `Auto-register: ${why}; logging in instead`);
    hooks.onAlreadyRegistered?.();
  }
  const timers = new Set();
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); t.unref?.(); timers.add(t); return t; };
  const state = { playing: false, clicked: false, sent: false, authenticated: false, failed: false, registered: false, ended: false };

  function clearTimers() { for (const t of timers) clearTimeout(t); timers.clear(); }
  function sendOnce(why) {
    if (state.sent || state.ended || state.authenticated) return;
    state.sent = true; state.sentAt = Date.now();
    clearTimers();
    // bot.chat, not the console's sendChat: keeps the password out of chat history and logs.
    try { bot.chat(template.split("{password}").join(password)); log("info", `Auto-${registering ? "register" : "login"}: sent "${shown}"${why}`); }
    catch (e) { log("warn", `Auto-login: could not send the login message: ${e.message}`); }
    later(() => { if (!state.authenticated && !state.failed) { log("warn", `Auto-${registering ? "register" : "login"}: no confirmation from the server after 60 seconds. Tasks stay paused; check the bot's chat.`); hooks.onTimeout?.(); } }, CONFIRM_TIMEOUT_MS);
  }
  function authenticated(text) {
    if (state.authenticated) return;
    state.authenticated = true;
    clearTimers();
    log("info", "Auto-login: server confirmed the login");
    hooks.onAuthenticated?.(text);
  }

  // Reached play: wait briefly for a login menu, otherwise just send.
  bot.once("login", () => { state.playing = true; later(() => { if (!state.clicked) sendOnce(" (no login menu appeared)"); }, NO_MENU_WAIT_MS); });
  bot.on("windowOpen", win => {
    if (!state.playing || state.clicked || state.sent || state.ended) return;
    const end = win.inventoryStart ?? win.slots.length;
    const slot = win.slots.slice(0, end).findIndex(item => item && matchesButton(itemText(item)));
    if (slot < 0) return;
    state.clicked = true;
    clearTimers();
    later(async () => {
      if (state.ended || bot.currentWindow !== win) return sendOnce("");
      try { await bot.clickWindow(slot, 0, 0); log("info", `Auto-login: clicked "${itemText(win.slots[slot]).trim() || account.loginButton || "login"}" in the server menu`); }
      catch (e) { log("warn", `Auto-login: could not click the login button: ${e.message}`); }
      later(() => sendOnce(""), AFTER_CLICK_MS);
    }, CLICK_DELAY_MS);
  });
  bot.on("messagestr", text => {
    if (state.authenticated || state.ended) return;
    if (state.sent && !state.failed && !state.registered && Date.now() - state.sentAt < NO_LOGIN_MS && NO_LOGIN.test(text)) { log("info", "Auto-login: this server has no login command, so there is nothing to log in to"); authenticated(text); return; }
    if (registering) {
      if (state.registered || state.failed) return;
      if (ACCOUNT_LIMIT.test(text)) { state.failed = true; clearTimers(); log("warn", `Auto-register: the server refused the new account (account limit): "${text.trim().slice(0, 160)}". The bot stops; it will not retry.`); hooks.onFailed?.("limit", text); return; }
      if (REGISTER_FAILED.test(text)) { state.failed = true; clearTimers(); log("warn", `Auto-register: the server refused the registration: "${text.trim().slice(0, 160)}". Change the password on the Bots page.`); hooks.onFailed?.("register"); return; }
      if (state.sent && (REGISTERED.test(text) || SUCCESS.test(text))) { state.registered = true; clearTimers(); log("info", "Auto-register: server confirmed the new account; reconnecting to log in"); hooks.onRegistered?.(text); return; }
      if (ALREADY.test(text)) {
        if (!state.sent) { switchToLogin("the server says this account is already registered"); return; }
        // Already sent /register: the account exists. Log in on the next connection.
        state.registered = true; clearTimers(); log("info", "Auto-register: the account is already registered; reconnecting to log in"); hooks.onRegistered?.(text); return;
      }
      // Join prompt that asks for /login (and not /register): the account exists.
      if (!state.sent && LOGIN_PROMPT.test(text) && !/register/i.test(text)) { switchToLogin("the server asks this account to log in"); return; }
      return;
    }
    if (WRONG.test(text)) { state.failed = true; clearTimers(); log("warn", "Auto-login: the server says the password is wrong. Check it on the Bots page."); hooks.onFailed?.(); return; }
    if (SUCCESS.test(text)) authenticated(text);
  });
  bot.once("end", () => { state.ended = true; clearTimers(); });
  return state;
}

// Changes the password on the server ("/changepassword old new", as most login plugins take it) and
// says what came of it: "changed", "refused" (with the server's words) or "unsure" (it said nothing clear).
const CHANGED = /password.{0,40}\b(changed|updated)|\b(changed|updated)\b.{0,40}password/i;
const NOT_CHANGED = /unknown (or incomplete )?command|usage:|\/change\w*\s*[<\[]|wrong|incorrect|invalid|too (short|long)|not allowed|don'?t have permission|must (be|contain|have)/i;
function changePassword(bot, from, to, waitMs = 10000) {
  return new Promise(resolve => {
    const done = (result, text = "") => { clearTimeout(timer); bot.removeListener("messagestr", hear); bot.removeListener("end", gone); resolve({ result, text: text.replace(/§./g, "").trim().slice(0, 200) }); };
    const hear = text => { if (NOT_CHANGED.test(text)) done("refused", text); else if (CHANGED.test(text)) done("changed", text); };
    const gone = () => done("unsure"), timer = setTimeout(gone, waitMs);
    bot.on("messagestr", hear); bot.once("end", gone);
    try { bot.chat(`/changepassword ${from} ${to}`); } catch (e) { done("refused", e.message); }
  });
}

module.exports = { changePassword, ACCOUNT_LIMIT, ALREADY, install, itemText, redactor, DEFAULT_COMMAND, DEFAULT_REGISTER_COMMAND };
