// Loaded into TorikBot by backend.js. Windows has no polite "please stop" signal between
// programs, so the window asks over its own channel and TorikBot leaves the server as it
// does for Ctrl+C. At the start the bots wait for its "join", so an update goes in first. If the window program disappears, TorikBot stops too.
if (process.send) {
  const stop = () => process.emit("SIGTERM", "SIGTERM");
  let join = () => {};
  if (process.env.TORIKBOT_HOLD_JOIN) process.torikbotMayJoin = new Promise(ok => { join = ok; setTimeout(ok, 6 * 60 * 1000).unref(); });   // core/src/app.js waits for it
  process.on("message", m => { if (m === "stop") stop(); else if (m === "join") join(); });
  process.on("disconnect", stop);
  process.channel?.unref?.();
}
