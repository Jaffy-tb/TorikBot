"use strict";
const { ALREADY } = require("./auto-login");
// rc.158: why a connection ended, in words that help (a user of 1.2.1 only ever saw "socketClosed").
// Minecraft's own library says no more than "socketClosed" at the end of any connection; the server's words
// (a kick) or the error came just before it. describe() puts what is known first and then what to do.
// rc.159: many servers for cracked accounts ask for /register or /login in their chat, and kick whoever doesn't.
// rc.173: "register" only when the server asks for that alone. One prompt for everybody ("/login or /register"), or words
// that the account exists, mean a login; after such words in a connection a later /register no longer counts.
const REGISTER = /\/(register|reg)\b/i, LOGIN = /\/(login|l)\b/i;
const asked = (text, before = null) => {
  const t = String(text ?? "");
  if (before === "login" || LOGIN.test(t) || ALREADY.test(t)) return "login";
  return REGISTER.test(t) ? "register" : before;
};
const password = o => !o.asked ? null : !o.hasPassword
  ? "This server asks for a password after joining (/register or /login), and this bot has none saved: enter it under Auto-login on the Bots page. If the account is new on this server, register it there once first"
  : o.asked === "register" ? "The server asked this bot to /register: the account isn't registered there yet. Register it once with the password saved under Auto-login on the Bots page" : null;
const words = v => String(v ?? "").replace(/\s+/g, " ").trim();
// minecraft-protocol's words for "it just ended".
const BARE = /^(socketClosed|keepAliveError|disconnect\.quitting)?$/i;

// The server's words -> what that means for this bot. The first that fits.
const KICKS = [
  [/unverified_username|failed to verify|not authenticated with minecraft|invalid ?session|authservers_down|online.?mode|premium/i,
    o => o.auth === "offline" ? "This server only lets in real Minecraft accounts: set this bot's login to Microsoft on the Bots page, with an account that owns Minecraft"
      : "The server couldn't check this bot's Minecraft account: log it in with Microsoft again, and make sure the account owns Minecraft"],
  [/whitelist|white-list/i, o => `This server only lets in players on its list: ask its owner to add ${o.username || "this bot"}`],
  [/duplicate_login|logged in from another|already (connected|logged in|online|playing)|name.{0,12}(taken|in use)/i, () => "This account is already on the server: log out its other game or bot first"],
  [/throttl|too (fast|many (connections|logins|joins))|wait .{0,30}(before|second|minute)|slow down/i, () => "The server wants a pause between logins: the bot tries again by itself"],
  [/outdated_(client|server)|incompatible|outdated (client|server)|unsupported (client )?version|please use (minecraft )?\d|wrong version|version .{0,20}not supported/i, o => version(o)],
  [/server_full|server is full|is full\b/i, () => "The bot tries again by itself"],
  [/\bbann?(ed)?\b|blacklist/i, () => "The server's owner banned this account or this internet address"],
  [/captcha|anti.?bot|bot.?(protection|attack|check|filter)|are you (a )?(human|robot|bot)|\bbots?\b.{0,30}(not allowed|detected|forbidden|prohibited)|verify (that )?you/i, () => "The server keeps bots out: only its owner can let this one in"],
  [/\b(vpns?|prox(y|ies))\b/i, () => "The server doesn't take this internet address"],
  [/flying is not enabled|kicked for flying/i, () => "The server took a move of the bot for flying"],
  [/shutting down|restart|closed/i, () => "The bot tries again by itself"]
];
const version = o => `This bot and the server speak different Minecraft versions${o.latest ? ` (TorikBot knows them up to ${o.latest})` : ""}: leave the version on automatic, or update TorikBot if the server is newer`;
const ERRORS = [
  [/ECONNREFUSED|refused the connection/i, () => "Nothing answers at the server's address and port: check both in Settings → General, and whether the server is running"],
  [/ENOTFOUND|EAI_AGAIN/i, () => "The server's address wasn't found: check it in Settings → General, and this computer's internet connection"],
  [/ETIMEDOUT|EHOSTUNREACH|ENETUNREACH/i, () => "The server didn't answer: check its address and port in Settings → General, whether it is running, and this computer's internet connection"],
  [/unsupported protocol version|is not supported\.|This server is version|differentVersion/i, o => version(o)],
  [/before the server sent a status/i, () => "The server closed the connection at once: the port may not be a Minecraft Java server's, or the server's protection refuses this internet address"],
  [/ECONNRESET|ECONNABORTED|EPIPE/i, o => `The connection was cut off. ${silent(o)}`]
];
const silent = o => o.loggedIn && (o.spawned || o.known) ? "The server gave no reason: it may have restarted, or the internet connection dropped. The bot tries again by itself"
  : o.loggedIn ? "The server ended the connection right after the login and gave no reason. Often that is protection against bots, or a server that is starting"
  : `The server ended the connection before the login and gave no reason. Often that is protection against bots, a server that is starting, or one for ${o.auth === "offline" ? "real Minecraft accounts only (this bot has none)" : "another Minecraft version"}`;
const find = (list, text, o) => { const hit = list.find(([re]) => re.test(text)); return hit ? hit[1](o) : null; };

// kick: the server's words; error: the first error of this connection; said: what the card says already;
// asked: "register" or "login" when the server's chat asked for that a moment ago; hasPassword: one is saved;
// known: this server has let the bot log in before, so its account exists there.
// reason: what the end came with; route: it goes through a VPN or proxy. auth, username, loggedIn, spawned: this bot; latest: the newest version known.
function describe({ kick = null, error = null, said = null, reason = null, ...o } = {}) {
  const k = words(kick), e = words(error), s = words(said), r = words(reason);
  if (k) { const hint = find(KICKS, k, o) || password(o); return `Kicked by the server: "${k.slice(0, 300)}"${hint ? `${/[.!?]$/.test(k) ? "" : "."} ${hint}.` : ""}`; }
  // Something more useful than the end is already there: a refused password, say.
  if (s && s !== e && !BARE.test(s)) return s;
  // Through a VPN or proxy (route) the error can be about that one: its own words say so.
  if (e) { const cause = o.route ? null : find(ERRORS, e, o); return cause ? `${cause}.` : e; }
  if (!BARE.test(r)) return r;
  const missing = password(o);
  return missing ? `The server ended the connection and gave no reason. ${missing}.` : `${silent(o)}.`;
}
module.exports = { describe, asked };
