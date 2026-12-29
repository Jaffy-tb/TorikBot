// The storage plugin's only door into the core bot. index.js binds the context
// that core passes to init(ctx); every file in host/ hands out one part of it.
// Plugin code must require core services from host/, never from core paths.
let ctx = null;
function bind(next) { ctx = next; }
function get() {
  if (!ctx) throw new Error("Storage plugin used before init(ctx): require plugin modules only after bind()");
  return ctx;
}
// What plugins share. A copy of this plugin that runs another storage (core storages/) has its own view
// of it, so that it never publishes itself as the main storage or follows the main storage's jobs.
const shared = () => ctx?.own?.shared || (globalThis.TorikBotShared = globalThis.TorikBotShared || {});
module.exports = { bind, get, shared };
