// Walking with mineflayer-pathfinder. "walk" touches no block at all. "climb" may also clear leaves
// that grew there and build steps up to high logs; it takes nothing apart but those steps.
const { key } = require("./util");
const { LOGS, HOT, nameAt, grown, isLeaf } = require("./trees");
const { FILLER } = require("./pack");
const STAY_OUT = /^(magma_block|cactus|sweet_berry_bush|powder_snow|wither_rose|campfire|soul_campfire|pointed_dripstone|cobweb)$/;

function createWalking({ bot, run, goals, Movements, mayEdit, steps, keep }) {
  const pf = bot.pathfinder, rules = {};   // steps: blocks this bot placed, key -> position
  const before = pf?.movements;
  function build(climb) {
    const m = new Movements(bot), reg = bot.registry;
    m.canDig = climb; m.allow1by1towers = climb; m.allowParkour = false; m.canOpenDoors = false; m.maxDropDown = 3; m.infiniteLiquidDropdownDistance = false;
    m.liquidCost = 8; m.placeCost = 3; m.scafoldingBlocks = climb ? [...FILLER, ...LOGS].map(n => reg.itemsByName[n]?.id).filter(x => x != null) : [];
    for (const b of reg.blocksArray) {
      if (STAY_OUT.test(b.name)) m.blocksToAvoid.add(b.id);
      if (!isLeaf(b.name) && !FILLER.includes(b.name) && !LOGS.has(b.name)) m.blocksCantBreak.add(b.id);
    }
    m.exclusionAreasBreak.push(b => !b?.position ? 0 : steps.has(key(b.position)) ? 0 : isLeaf(b.name) && grown(b) && mayEdit() ? 0 : 1000);
    m.exclusionAreasPlace.push(() => mayEdit() ? 0 : 1000);
    m.exclusionAreasStep.push(b => { if (!b?.position) return 0; for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (HOT.test(nameAt(bot, b.position.offset(x, 0, z)))) return 1000; return 0; });
    return m;
  }
  // The Zones plugin adds its rules when the pathfinder is given them, so hand them over once.
  function rulesFor(climb) {
    const k = climb ? "climb" : "walk";
    if (!rules[k]) { rules[k] = build(climb); const now = pf.movements; pf.setMovements(rules[k]); if (now) pf.setMovements(now); }
    return rules[k];
  }
  const halt = () => { try { pf?.setGoal(null); } catch {} try { bot.stopDigging?.(); } catch {} try { bot.clearControlStates?.(); } catch {} };

  // Notes every block the bot places. Going straight up, the pathfinder places the block while the
  // bot is still too low, and the server refuses it: wait until the bot is above it.
  function watchPlacing() {
    const own = Object.prototype.hasOwnProperty.call(bot, "placeBlock"), place = bot.placeBlock;
    const mine = async (on, face, ...rest) => {
      const at = on.position.plus(face), me = bot.entity.position;
      if (face.y === 1 && Math.abs(on.position.x + 0.5 - me.x) < 0.8 && Math.abs(on.position.z + 0.5 - me.z) < 0.8) {
        const tick = () => new Promise(done => { const t = setTimeout(done, 150); bot.once("physicsTick", () => { clearTimeout(t); done(); }); });
        const high = () => bot.entity.position.y >= at.y + 1;
        for (let i = 0; i < 12 && !high(); i++) await tick();
        if (!high()) throw new Error("no room to jump");
        await tick();
      }
      steps.set(key(at), at); keep();   // noted first: a block whose answer comes late is still ours
      try { return await place.call(bot, on, face, ...rest); } catch (e) { const n = nameAt(bot, at); if (!FILLER.includes(n) && !LOGS.has(n)) steps.delete(key(at)); throw e; }
    };
    bot.placeBlock = mine;
    return () => { if (bot.placeBlock !== mine) return; if (own) bot.placeBlock = place; else delete bot.placeBlock; };
  }

  async function walk(goal, { climb = false, ms = 30000, think = 2000 } = {}) {
    run.check();
    if (!pf) throw new Error("this bot can't walk by itself");
    const m = rulesFor(climb), undo = climb ? watchPlacing() : null; let timer;
    if (pf.movements !== m) pf.setMovements(m);
    const oldThink = pf.thinkTimeout; pf.thinkTimeout = think;
    // On an empty route the pathfinder also asks about the place one block above the bot, and would stop short.
    if (goal.isEnd) { const isEnd = goal.isEnd; goal.isEnd = n => (!n.toBreak && n.y > bot.entity.position.y + 0.6 ? false : isEnd.call(goal, n)); }
    try { await run.race(Promise.race([pf.goto(goal), new Promise((_, no) => { timer = setTimeout(() => no(new Error("walking took too long")), ms); })])); }
    finally { clearTimeout(timer); undo?.(); pf.thinkTimeout = oldThink; halt(); }
  }
  // May this block be cut, and may the bot stand there? Asks the rules other plugins added as well.
  const allowed = p => { const b = bot.blockAt(p, false) || { position: p }; try { return others(rulesFor(true).exclusionAreasBreak, b) < 100 && rulesFor(false).exclusionStep(b) < 40; } catch { return false; } };
  const others = (list, b) => list.slice(1).reduce((n, rule) => n + rule(b), 0);
  return {
    walk, halt, allowed, steps, goals,
    forgetGone() { for (const [k, p] of steps) { const n = nameAt(bot, p); const b = n ? n : bot.blockAt(p, false)?.name; if (b && !FILLER.includes(b) && !LOGS.has(b)) steps.delete(k); } },
    restore() { halt(); if (before && pf && Object.values(rules).includes(pf.movements)) try { pf.setMovements(before); } catch {} },
  };
}
module.exports = { createWalking };
