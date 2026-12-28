"use strict";
// rc.107: chunk light arrives as bytes, not as lists of numbers.
// The protocol describes each light section of a chunk packet (map_chunk, update_light) as an array
// of 2048 single bytes, so the packet reader read them one at a time into a plain array of 2048
// numbers (16 KB or more each, up to 52 per chunk), and prismarine-chunk then copied every array
// into a Buffer again. That was about 4.5% of all busy time in the 12-27 profiles, and much of the
// garbage. On the wire "array of bytes with a varint count" and "buffer with a varint count" are the
// same thing, so for those four fields the game data's protocol now says buffer: the reader takes a
// slice of the packet, and prismarine-chunk copies that (it already calls Buffer.from on each).
// Done once per game version, right before a bot's connection starts reading play packets
// (minecraft-protocol compiles a version's protocol once, at the first play connection, and keeps it).
// Setting core_light_buffers = "off" leaves it out, from the next core start.
const path = require("path");
const switches = require("../utils/core-switches");

const U8_SECTION = JSON.stringify(["array", { countType: "varint", type: "u8" }]);
const PACKETS = ["packet_map_chunk", "packet_update_light"];
const stats = { versions: [], fields: 0, skipped: 0 };
const done = new Set();
try { require("./path-budget").stats.lightBuffers = stats; } catch {}   // shown by the probe's /probe-caches

// The light fields of the two packets, changed in place. Returns how many it changed.
function patchTypes(types) {
  let n = 0;
  for (const name of PACKETS) {
    const def = types && types[name];
    if (!Array.isArray(def) || def[0] !== "container" || !Array.isArray(def[1])) continue;
    for (const f of def[1]) {
      if (!f || (f.name !== "skyLight" && f.name !== "blockLight")) continue;
      const t = f.type;
      if (Array.isArray(t) && t[0] === "array" && t[1] && t[1].countType === "varint" && JSON.stringify(t[1].type) === U8_SECTION) {
        f.type = ["array", { countType: "varint", type: ["buffer", { countType: "varint" }] }];
        n++;
      }
    }
  }
  return n;
}

// minecraft-data as minecraft-protocol loads it (the same module object, so the same data).
function gameData() {
  try { return require(require.resolve("minecraft-data", { paths: [path.dirname(require.resolve("minecraft-protocol"))] })); }
  catch { return require("minecraft-data"); }
}

function prepare(version) {
  if (!version || done.has(version)) return 0;
  done.add(version);
  let data = null;
  try { data = gameData()(version); } catch { return 0; }
  const n = patchTypes(data && data.protocol && data.protocol.play && data.protocol.play.toClient && data.protocol.play.toClient.types);
  if (n) { stats.versions.push(version); stats.fields += n; }
  return n;
}

function install() {
  let Client;
  try { Client = require("minecraft-protocol").Client; } catch { return false; }
  const proto = Client && Client.prototype;
  if (!proto || proto.torikLightBuffers || typeof proto.setSerializer !== "function") return false;
  const setSerializer = proto.setSerializer;
  proto.setSerializer = function setSerializerLightBuffers(state) {
    if (!this.isServer && state === "play") { if (switches.on.lightBuffers) prepare(this.version); else stats.skipped++; }
    return setSerializer.call(this, state);
  };
  proto.torikLightBuffers = true;
  return true;
}

module.exports = { install, prepare, patchTypes, stats };
