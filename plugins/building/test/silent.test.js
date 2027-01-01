// a bot came round to the same block twenty times a second for 34 minutes, did nothing and wrote nothing. Its round
// never hung, so nobody noticed. Started again on the same spot it did the same at once; after /home it worked.
const test = require("node:test"), assert = require("node:assert"), { Vec3 } = require("vec3");
const handover = require("../src/handover"), real = handover.createHandover; let silent = false, rounds = 0;
handover.createHandover = (...a) => { const h = real(...a); return { ...h, serve: async () => silent ? (rounds++, true) : h.serve() }; };
const { setup } = require("./support/crew"), { LIMITS } = require("../src/runner"), HOME = new Vec3(3.5, 65, 3.5);
test("a bot whose rounds do nothing is noticed: the log says so, and its work starts again from its home", { timeout: 90000 }, async () => {
  const was = { ...LIMITS }, t = await setup({}); silent = true;
  try {
    const lead = t.add(), mate = t.add(); for (const x of [lead, mate]) { await t.enter(x.id, HOME, "the_end"); t.homes[x.name] = { at: HOME, world: "the_end" }; }
    const bid = (await t.call("post", "/building/builds", {}, { name: "Out there", plan: { rooms: [{ type: "bedroom", options: {} }], site: "ground" } })).out.result.id;
    assert.equal((await t.call("put", "/building/builds/:bid", { bid }, { returnWaitSeconds: 0, walkMax: 40, alone: true, gear: false, at: "-1 65 -1", dimension: "the_end" })).code, 200);
    Object.assign(LIMITS, { hangs: 5000 }); const c = await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: lead.id, bots: [mate.id], count: 0, homesHere: true, agreed: true }); assert.equal(c.code, 200, c.out.error);
    const from = t.said.length, hung = () => t.logs.findIndex(l => l.includes(lead.name) && /nothing moved for minutes at/.test(l));
    assert.ok(await t.until(() => rounds > 20 && hung() >= 0, 40000), `${rounds}\n${t.logs.slice(-10).join("\n")}`); silent = false;
    assert.ok(await t.until(() => t.said.slice(from).some(x => x.startsWith(lead.name) && /\/home$/.test(x)), 20000), t.said.slice(from).join("\n")); assert.ok(t.logs.slice(hung()).some(l => /begins again from its home/.test(l)), t.logs.slice(-10).join("\n"));
  } finally { silent = false; Object.assign(LIMITS, was); await t.close(); }
});
