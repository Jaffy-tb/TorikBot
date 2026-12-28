// The storage plugin's only door into the core bot. index.js binds the context
// that core passes to init(ctx); every file in host/ hands out one part of it.
// Plugin code must require core services from host/, never from core paths.
let ctx = null;
function bind(next) { ctx = next; }
function get() {
  if (!ctx) throw new Error("Storage plugin used before init(ctx): require plugin modules only after bind()");
  return ctx;
}
module.exports = { bind, get };
