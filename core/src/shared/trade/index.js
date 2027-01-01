// Villager trading helpers shared by the trading and librarian plugins.
module.exports = {
  professions: require("./professions"),
  inventory: require("./inventory"),
  villagers: require("./villagers"),
  chests: require("./chests"),
  leftovers: require("./leftovers"),   // what a bot with a full bag can do without
  fence: require("./fence"),
  trail: require("./trail"),
  books: require("./books")             // enchanted books: enchantments, names (SuperEnchants too), registry
};
