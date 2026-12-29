// A second, separate copy of a plugin's code in the same process.
//
// Node keeps every loaded file once, with everything the file remembers (lists, locks, the context
// it was given). Another storage needs the storage plugin with a memory of its own, so its files are
// loaded again here. Only files inside the plugin's folder are loaded twice; packages (mineflayer,
// vec3, prismarine-*) and everything else stay the ones all plugins share.
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { createRequire } = require("module");

function freshCopy(dir) {
  const root = fs.realpathSync(dir) + path.sep, loaded = new Map();
  const mine = file => file.startsWith(root) && !file.slice(root.length).split(path.sep).includes("node_modules");
  function load(file) {
    const hit = loaded.get(file);
    if (hit) return hit.exports;
    const module = { id: file, filename: file, exports: {}, loaded: false, children: [], paths: [] };
    loaded.set(file, module);
    try {
      const text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "").replace(/^#!.*/, "");
      if (file.endsWith(".json")) module.exports = JSON.parse(text);
      else {
        const real = createRequire(file);
        const own = id => { const to = real.resolve(id); return path.isAbsolute(to) && /\.(c?js|json)$/.test(to) && mine(to) ? load(to) : real(id); };
        own.resolve = real.resolve; own.cache = real.cache; own.main = real.main;
        module.require = own;
        vm.compileFunction(text, ["exports", "require", "module", "__filename", "__dirname"], { filename: file })
          .call(module.exports, module.exports, own, module, file, path.dirname(file));
      }
      module.loaded = true;
      return module.exports;
    } catch (e) { loaded.delete(file); throw e; }
  }
  return load(createRequire(root + "x.js").resolve("./index.js"));
}
module.exports = { freshCopy };
