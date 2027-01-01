// A big villager hall without a server: 11 bots of a crew stand in a hall of Base building with 132 spots.
// Counts what the plugin's five-second round looks at, and how long it takes.
const path = require("node:path"), { performance } = require("node:perf_hooks");
const { Vec3 } = require("vec3"), Database = require("better-sqlite3");
const { buildHall, cellAt, Y } = require("./world");
const lib = require(path.resolve(__dirname, "../../../../core/src/shared"));
const VERSION = "1.21.4", registry = require("prismarine-registry")(VERSION), Chunk = require("prismarine-chunk")(registry), World = require("prismarine-world")(registry), Block = require("prismarine-block")(registry);

function bigHall({ cells = 132, bots = 11, plugin = path.resolve(__dirname, "../../index.js"), shared = {} } = {}) {
  const world = new World(() => null).sync, long = Math.ceil(cells / 2) * 2 + 4, seen = { blocks: 0 };
  for (let cx = -1; cx <= long >> 4; cx++) for (let cz = -1; cz <= 0; cz++) world.setColumn(cx, cz, new Chunk({ minY: -64, worldHeight: 384 }));
  const set = (x, y, z, name, props = {}) => world.setBlockStateId(new Vec3(x, y, z), Block.fromProperties(name, props, 0).stateId);
  buildHall(cells)({ set });
  const spots = Array.from({ length: cells }, (_, i) => ({ id: `s${i}`, build: 1, dimension: "overworld", ...cellAt(i), supplies: [] }));
  const crew = Array.from({ length: bots }, (_, i) => i + 1), entities = {}; let eid = 100, connect = null, round = null;
  const make = id => {
    const e = { id, type: "player", username: `Tester${id}`, name: "player", position: new Vec3(2.5 + (id * (long - 4)) / (bots + 1), Y, 0.5) };
    return { id, username: e.username, entity: e, entities, players: Object.fromEntries(crew.map(i => [`Tester${i}`, { listed: true, gamemode: 0, ping: 5 }])), registry, game: { dimension: "overworld" }, world,
      blockAt(p) { seen.blocks++; return world.getBlock(p); }, once() {}, on() {}, removeListener() {}, _client: null, inventory: { items: () => [], slots: [] } };
  };
  const live = crew.map(make); for (const b of live) entities[b.entity.id] = b.entity;
  const db = new Database(":memory:"); db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)"); lib.speed.useDb(db);
  // The builders are busy with the build and nobody lets them go, so no bot starts.
  const S = globalThis.TorikBotShared = { jobs: { building: { label: "Base building", has: () => true } }, building: { villagerSpots: () => spots, crew: () => ({ bots: crew }), release: () => false }, ...shared }; globalThis.TorikBotLib = lib;
  const routes = {}, ctx = { db, lib, speed: lib.speed, log() {}, bot: { goals: {} }, bots: { list: () => crew.map(id => ({ id, name: `Tester${id}`, state: { status: "online" } })), storageBotId: () => null, onConnect: fn => { connect = fn; }, notify() {}, addRole() {}, rolesChanged() {}, addStorageBotVeto() {} },
    http: { get: (p, fn) => { routes[p] = fn; }, put() {}, post() {} }, schedule: { every: (ms, fn) => { round = fn; } } };
  for (const k of Object.keys(require.cache)) if (k.includes("/librarian-reroll/src/") || k.endsWith("/librarian-reroll/index.js")) delete require.cache[k];
  const p = require(plugin); p.init(ctx); for (const b of live) { const { entity } = b; b.entity = null; connect(b, { id: b.id }); b.entity = entity; }
  const N = registry.entitiesByName.villager.metadataKeys || [], meta = N.map(k => k === "villager_data" ? { villagerType: 2, villagerProfession: 9, level: 1 } : k === "baby" ? false : 0);
  return { live, spots, seen, set, entities, shared: S, db, plugin: p, world,
    add(i) { const c = cellAt(i).villager, e = { id: ++eid, uuid: `v${eid}`, name: "villager", type: "mob", position: new Vec3(c.x + 0.5, c.y, c.z + 0.5), metadata: meta }; entities[e.id] = e; return e; },
    round() { seen.blocks = 0; const t = performance.now(); round(); return { ms: performance.now() - t, blocks: seen.blocks }; },
    async view() { let out; await routes["/librarian-reroll"]({ params: {} }, { status() { return this; }, json(v) { out = v; } }); return out.halls[0]; } };
}
module.exports = { bigHall };
