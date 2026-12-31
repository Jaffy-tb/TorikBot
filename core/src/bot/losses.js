"use strict";
// rc.161: a bot on "any available" VPN or proxy that keeps losing its connection gets another one. A bot lost
// it 9 times in 15 minutes and got the same VPN back each time: once it had reached the world, nothing counted.
// A loss counts when the connection itself went: not for what the server says (a restart, a ban, "already
// connected"), and not when bots on other ways lost theirs at the same moment, for then it was the server.
const TIMES = 3, WINDOW_MS = 10 * 60000, TOGETHER_MS = 15000, OTHERS = 2;
// The server's words for a connection that went away by itself.
const DROPPED = /\btimed out\b|disconnect\.timeout|connection (reset|lost)|end of stream|\bbroken pipe\b|internal error occurred in your connection/i;
const NOT = /log.?in|auth|regist|afk|idle|vote/i;
// kick: the server's words, if any; reason: what the end came with. Something TorikBot ended has a reason of its own.
const dropped = ({ kick = null, reason = null } = {}) => kick ? DROPPED.test(kick) && !NOT.test(kick) : /^(socketClosed|keepAliveError)?$/.test(String(reason ?? ""));

let list = [];   // { bot, way, at, counts } of every bot that was in the world, whatever its way
function lost(bot, way, counts, now = Date.now()) {
  list = list.filter(l => now - l.at < WINDOW_MS + TOGETHER_MS); list.push({ bot, way: way || null, at: now, counts: !!counts });
}
function servers(l) { return new Set(list.filter(o => o.bot !== l.bot && o.way !== l.way && Math.abs(o.at - l.at) <= TOGETHER_MS).map(o => o.bot)).size >= OTHERS; }
// Has this bot lost its connection on this way too often? Then it starts from nothing again.
function tooOften(bot, way, now = Date.now()) {
  const mine = list.filter(l => l.bot === bot && l.way === way && l.counts && now - l.at <= WINDOW_MS && !servers(l));
  if (mine.length < TIMES) return 0;
  list = list.filter(l => l.bot !== bot || l.way !== way); return mine.length;
}
module.exports = { dropped, lost, tooOften, TIMES, WINDOW_MS, _reset: () => { list = []; } };
