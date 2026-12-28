// Loaded into TorikBot by backend.js. Windows has no polite "please stop" signal between
// programs, so the window asks over its own channel and TorikBot leaves the server as it
// does for Ctrl+C. If the window program disappears, TorikBot stops too.
if (process.send) {
  const stop = () => process.emit("SIGTERM", "SIGTERM");
  process.on("message", m => { if (m === "stop") stop(); });
  process.on("disconnect", stop);
  process.channel?.unref?.();
}
