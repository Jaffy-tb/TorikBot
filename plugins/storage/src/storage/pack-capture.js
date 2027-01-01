// Saves the resource pack the server offers (ProjectE and other plugins send their item art
// this way) into data/resource-packs/, so the dashboard can show custom items with their
// real icons. The bot's answer to the server is left to mineflayer, as before: this only
// downloads the file once per pack, through the bot's own VPN or proxy when it has one.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_BYTES = 100 * 1024 * 1024;
const inFlight = new Map();   // file -> the download that is running
// 1.29.17: a proxy can refuse such downloads, and every bot said so at every connection. Each bot now tries a pack
// once (another one's VPN or proxy may allow it), one after the other, and only the first failure is written down.
// Never from this computer's own address instead: that would tell the server which one it is.
const RETRY_MS = 6 * 3600000;
const tried = new Map(), said = new Set();

function packDir() { return path.join(path.dirname(process.env.DB_PATH || '/app/data/storage.db'), 'resource-packs'); }
function fileFor(url, hash) {
  const id = /^[a-f0-9]{40}$/i.test(String(hash || '')) ? String(hash).toLowerCase() : crypto.createHash('sha1').update(url).digest('hex');
  return path.join(packDir(), `server-${id.slice(0, 16)}.zip`);
}

async function download(url, hash, { log = () => {}, fetchImpl = globalThis.fetch, onSaved = () => {} } = {}) {
  let u; try { u = new URL(url); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const file = fileFor(url, hash);
  while (inFlight.has(file)) { const got = await inFlight.get(file); if (got) return got; }
  if (fs.existsSync(file)) return file;
  const run = fetchPack(u, file, hash, { log, fetchImpl, onSaved });
  inFlight.set(file, run);
  try { return await run; } finally { inFlight.delete(file); }
}
async function fetchPack(u, file, hash, { log, fetchImpl, onSaved }) {
  try {
    const res = await fetchImpl(u.href, { signal: AbortSignal.timeout(60_000), redirect: 'follow' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (Number(res.headers?.get?.('content-length')) > MAX_BYTES) throw new Error('pack is over 100 MB');
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_BYTES) throw new Error('pack is over 100 MB');
    if (buf.readUInt32LE(0) !== 0x04034b50) throw new Error('not a zip file');
    if (/^[a-f0-9]{40}$/i.test(String(hash || '')) && crypto.createHash('sha1').update(buf).digest('hex') !== String(hash).toLowerCase()) log('warn', `Server resource pack hash differs from what the server announced (${u.host}); keeping it anyway`);
    fs.mkdirSync(packDir(), { recursive: true });
    const tmp = file + '.part';
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, file);
    log('info', `Saved the server's resource pack for item icons (${Math.round(buf.length / 1024)} KB from ${u.host})`);
    onSaved(file);
    return file;
  } catch (e) {
    if (!said.has(file)) { said.add(file); log('warn', `Could not save the server's resource pack from ${u.host}: ${e.message}. Custom items may show Minecraft's own pictures; the other bots try it too, once each`); }
    return null;
  }
}

// Hooks one connection. Packets arrive in the configuration and play states (1.20.3+:
// add_resource_pack; older: resource_pack_send).
function watch(bot, opts = {}) {
  const client = bot?._client;
  // The download goes the way the bot goes: from this computer's own address, it would tell the server of
  // a bot on a VPN or proxy which address that is. A core without bot.torikFetch can't do that, so such
  // a bot's download is left out there. null: this bot's connection must not carry downloads.
  const fetchImpl = bot?.torikFetch !== undefined ? bot.torikFetch : opts.hidden ? null : globalThis.fetch;
  if (!client?.on || !fetchImpl) return;
  const seen = data => {
    if (!data?.url) return;
    const key = `${opts.id ?? ''} ${fileFor(String(data.url), data.hash)}`, now = Date.now();
    if (now - (tried.get(key) ?? -Infinity) < RETRY_MS) return;
    tried.set(key, now);
    download(String(data.url), data.hash, { ...opts, fetchImpl }).catch(() => {});
  };
  client.on('add_resource_pack', seen);
  client.on('resource_pack_send', seen);
}

module.exports = { watch, download, fileFor, packDir };
