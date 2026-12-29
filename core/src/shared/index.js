// Helpers several plugins share, kept once in core instead of copied into each plugin.
// Plugins get them as ctx.lib (and globalThis.TorikBotLib, for files loaded before init).
module.exports = {
  clicks: require("./clicks"),          // server-checked window clicks, crafting grid fill
  open: require("./open"),              // open a chest/barrel/crafting table by a visible face
  teleport: require("./teleport"),      // /home and /rtp standing still for the warm-up
  home: require("./home"),              // where a bot belongs: homeOf(bot), ownHome(bot)
  hike: require("./hike"),              // long walks in legs: hike(bot, spot), for servers without /home
  finder: require("./finder"),          // fast block search (state ids, palette skip)
  chestTitle: require("./chest-title"), // container titles as plain text
  hands: require("./hands"),            // walk with retries, hold something harmless, keep the hand still before /sell hand
  answers: require("./answers"),        // has the server done everything sent so far? (statistics answers)
  spot: require("./spot"),              // stay at a farm spot: walk back (no digging), return command
  trade: require("./trade"),            // villager trades, chest takes (trading, librarian)
  anvil: require("./anvil"),            // open an anvil, combine two items, place a new anvil (anvil, kits)
  customItems: require("./custom-items"), // ProjectE items by key ("projecte:red_matter"), their recipes
  enchants: require("./enchants"),      // item enchantments as [{ name, lvl }], Mineflayer's dig time fixed for 26.1
  items: require("./items"),            // what an item is: fingerprint, name, enchantments, what is in a shulker box (rc.125)
  containers: require("./containers"),  // every chest any bot opens/closes (title + contents), for live counts
  speed: require("../bot/speed"),       // bot speed / pacing (Settings → General)
  zip: require("../plugins/zip")        // readZip(buffer): stored/deflated entries, no extra dependency
};
