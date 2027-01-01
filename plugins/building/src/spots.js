// What other plugins need to know about a room to work in it: which blocks are its anvils, and where a bot
// stands to hit what comes down in an XP room. Taken from the plan, so it doesn't matter which way the room is turned.
const STAND = { endgrinder: 6, mobtower: 13 };   // blocks in from the door, in front of the shaft and out of reach of what stands in it (rooms.js)
const SHAFT = { endgrinder: 8, mobtower: 15 };

// Which way is in from the door: [distance, dx, dz].
const wayIn = (d, b) => [[d.z - b.z1, 0, 1], [b.z2 - d.z, 0, -1], [d.x - b.x1, 1, 0], [b.x2 - d.x, -1, 0]].sort((p, q) => Math.abs(p[0]) - Math.abs(q[0]))[0];
// room: { type, box, door }, cells: [[x, y, z, block]] of the plan. -> what to add to the room's view
function spotsOf(room, cells) {
  const out = {};
  if (room.type === "anvil" || room.type === "enchanting") { const anvils = []; for (const [x, y, z, w] of cells) if (/^(chipped_|damaged_)?anvil$/.test(w.name)) anvils.push({ x, y, z }); out.anvils = anvils; }
  const far = STAND[room.type], d = room.door, b = room.box; if (!far || !d) return out;
  const way = wayIn(d, b), at = n => ({ x: d.x + way[1] * n, y: d.y, z: d.z + way[2] * n });
  return { ...out, stand: at(far), shaft: at(SHAFT[room.type]) };
}
// Is one of these blocks (helper blocks of the bots) where it keeps an XP room from working: on the way in to the stand, or in the shaft
// they fall down? Anywhere else in it one more block does no harm. list: [[x, y, z]]
function blocksXp(room, list) {
  const s = SHAFT[room.type], d = room.door; if (!s || !d) return false; const [, a, c] = wayIn(d, room.box);
  return list.some(([x, y, z]) => { const n = (x - d.x) * a + (z - d.z) * c, side = Math.abs((x - d.x) * c + (z - d.z) * a); return side <= 1 && n >= 0 && n <= s + 2 && y >= d.y && (n >= s || y <= d.y + 2) && y <= room.box.y2 - 4; });
}
module.exports = { spotsOf, blocksXp };
