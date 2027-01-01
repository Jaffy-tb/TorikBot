// What the page says about each bot's tasks: what counts as another task, why one ended, and the numbers.
const test = require("node:test"), assert = require("node:assert");
const { createTracker, reason, clean } = require("../src/tracker"), { PHASE } = require("../src/project");
const MIN = 60000;
// Two rooms of 10 cells each, all of it walls. left: what is open in each.
function setup(more = {}) {
  let t = 1000 * 3600000; const left = { 1: 10, 2: 10 }, project = { name: "Base", group: i => i < 100 ? 1 : 2, phase: () => PHASE.parts, bp: { sx: 1, sz: 1, sy: 500, groups: [{ name: "Main tunnel" }, { name: "Workshop" }, { name: "Furnace room" }] }, tempCount: () => 5, openWork: () => Object.entries(left).filter(([, n]) => n).map(([g, n]) => ({ g: Number(g), phase: PHASE.parts, left: n })) };
  const make = saved => createTracker({ project: () => project, now: () => t, version: "9.9.9", saved, ...more }); return { left, make, track: make(), go: ms => { t += ms; }, now: () => t };
}

test("a block of the next room in passing is no new task, staying there is", () => {
  const { track, go } = setup(); track.cell(1, 5); go(4000); track.cell(1, 6); track.did(1); track.cell(1, 105); go(1000); track.cell(1, 7); go(20000); track.cell(1, 8);
  let v = track.viewBot(1); assert.equal(v.now.text, "placing furniture and machines in the Workshop"); assert.equal(v.before.length, 0); assert.equal(v.now.n, 1); assert.equal(v.now.left, 10);
  track.cell(1, 105); go(3000); track.cell(1, 106); go(3000); track.cell(1, 107); go(1); track.cell(1, 108);
  v = track.viewBot(1); assert.match(v.now.text, /Furnace room/); assert.equal(v.before.length, 1); assert.equal(v.before[0].why, "left"); assert.equal(v.before[0].end, v.now.since, "it left when it began on the other one"); assert.equal(v.hour.changes, 1); assert.equal(v.hour.unfinished, 1);
});

test("a finished room counts as finished, and work taken up again isn't unfinished any more", () => {
  const { track, go, left } = setup(); track.cell(1, 5); go(MIN); left[1] = 0; track.cell(1, 105); go(6000); track.cell(1, 106);
  assert.equal(track.viewBot(1).before[0].why, "done");
  track.say(1, "gathering", "getting 64 sand by itself"); go(5 * MIN); let v = track.viewBot(1); assert.equal(v.now.text, "getting 64 sand by itself"); assert.equal(v.before[0].why, "missing"); assert.match(v.before[0].note, /sand/); assert.equal(v.hour.unfinished, 1);
  track.say(1, "going there", "/home"); go(2000); assert.match(track.viewBot(1).now.text, /sand/, "the way back is part of the trip");
  track.cell(1, 107); go(6000); track.cell(1, 108); v = track.viewBot(1); assert.match(v.now.text, /Furnace/); assert.equal(v.before[0].why, "done"); assert.equal(v.before[1].back, true); assert.deepEqual([v.hour.unfinished, v.hour.back, v.hour.done, v.hour.changes], [0, 1, 2, 3]);
});

test("death, hunger and errors are named; a short wait is no break, a long one is", () => {
  const { track, go } = setup(); track.cell(1, 5); go(MIN); track.died(1); track.say(1, "gearing up", "making its own gear, 3 pieces to go"); go(MIN); let v = track.viewBot(1); assert.equal(v.before[0].why, "died"); assert.equal(v.now.text, "making its own gear");
  track.say(1, "retrying", "couldn't walk to a place to mine"); v = track.viewBot(1); assert.equal(v.now, null); assert.equal(v.before[0].why, "noway");
  track.cell(1, 6); go(MIN); track.say(1, "waiting", "the others have what is left to place"); go(8000); v = track.viewBot(1); assert.match(v.wait.text, /the others/); assert.match(v.now.text, /Workshop/); track.cell(1, 7); assert.equal(track.viewBot(1).before.length, 2, "still the same task"); assert.equal(track.viewBot(1).wait, null);
  track.say(1, "waiting", "waiting for materials: 12 glass"); go(3 * MIN); track.say(1, "gathering", "looking for something to eat"); v = track.viewBot(1); assert.equal(v.now.text, "looking for food"); assert.equal(v.before[0].why, "missing"); assert.match(v.before[0].note, /12 glass/);
});

test("the runner's own words count before anything worked out", () => {
  const { track, go } = setup(); track.begin(1, { key: "room:2:roof", text: "placing the roof of the Furnace room", total: 40, next: "the lights there" }); go(MIN); track.cell(1, 5); track.did(1, 12); track.say(1, "gathering", "getting 5 sand by itself"); go(MIN);
  let v = track.viewBot(1); assert.deepEqual([v.now.text, v.now.n, v.now.total, v.now.g, v.now.room, v.next], ["placing the roof of the Furnace room", 12, 40, 2, true, "the lights there"]); assert.equal(v.before.length, 0);
  track.pause(1, "missing", "glass"); track.begin(1, { key: "trip:sand", text: "getting sand" }); go(MIN); track.end(1, "done"); track.begin(1, { key: "room:2:roof", text: "placing the roof of the Furnace room" }); v = track.viewBot(1); assert.deepEqual([v.hour.unfinished, v.hour.back, v.hour.done], [0, 1, 1]);
  track.begin(1, { key: "heap:4", text: "taking 9 helper blocks away" }); assert.equal(track.viewBot(1).before[0].why, "left"); assert.equal(track.stats([1]).hour.unfinished, 1); assert.equal(track.viewBot(1).now.room, false); track.end(1, "nonsense"); assert.equal(track.viewBot(1).before[0].why, "left");
});

test("numbers per hour, and all of it is still there after a restart", () => {
  const { track, go, make } = setup(); track.tick([1]); for (let k = 0; k < 360; k++) { if (k % 60 === 0) track.begin(1, { key: `room:${k}`, text: "work" }); go(10000); track.tick([1]); }
  const s = track.stats([1]); assert.equal(s.hour.changes, 5); assert.equal(s.hour.perHour, 6, "one every ten minutes"); assert.equal(s.versions[0].version, "9.9.9");
  track.stop(1); assert.equal(track.viewBot(1).before[0].why, "stopped"); const saved = JSON.parse(JSON.stringify(track.dump())); assert.equal(track.changed(), false); const next = make(saved); assert.equal(next.viewBot(1).before.length, 6); assert.equal(next.stats([1]).hour.changes, 5);
  for (let k = 0; k < 500; k++) { track.begin(1, { key: `x${k}`, text: "work" }); go(11 * MIN); track.end(1); } assert.ok(JSON.stringify(track.dump()).length < 20000, "it doesn't grow without end");
});

test("no places in what the page shows", () => {
  assert.equal(clean("no way to the spot at -120 64 3000"), "no way to the spot"); assert.equal(clean("left it (12.5, 64, -3)"), "left it"); assert.equal(clean("getting 64 sand, 12 glass"), "getting 64 sand, 12 glass");
  assert.equal(reason("the others are closer to what comes next"), "others"); assert.equal(reason("Combat & safety has the bot"), "danger"); assert.equal(reason("couldn't get to the chests: no bot there let it in"), "noway"); assert.equal(reason("couldn't get enough sand"), "missing");
});

test("a mistake in the notes never stops a bot", () => {
  const said = [], t = createTracker({ project: () => ({ group() { throw new Error("oops"); } }), log: e => said.push(e.message) }); t.cell(1, 5); t.cell(1, 6); assert.deepEqual(said, ["oops"]);
});
