// A bed blows up when a player clicks it in the End or the Nether. Villagers may have beds there, so
// no bot, whatever plugin it works for, ever sends a click on one outside the overworld. It is stopped
// at the packet, with an error for whoever asked for it.
const SAFE = /(^|:)overworld$/;
function install(bot, log = () => {}) {
  const client = bot._client; if (!client || client.__bedGuard) return; client.__bedGuard = true;
  const write = client.write; let told = 0;
  client.write = function (name, data, ...rest) {
    if (name === "block_place" && data?.location && !SAFE.test(String(bot.game?.dimension || "overworld"))) {
      let b = null; try { b = bot.blockAt(new (require("vec3").Vec3)(data.location.x, data.location.y, data.location.z), false); } catch {}
      if (b && /_bed$/.test(b.name)) { if (Date.now() - told > 60000) { told = Date.now(); log("warn", "A click on a bed was stopped: beds blow up here"); } throw new Error("beds blow up in the End and the Nether, so bots never click them"); }
    }
    return write.call(this, name, data, ...rest);
  };
}
module.exports = { install };
