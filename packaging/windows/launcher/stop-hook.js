// Loaded into TorikBot by launch.js. Windows has no polite "please stop" signal between
// programs, so the launcher asks over its own channel and TorikBot leaves the server as it
// does for Ctrl+C. If the launcher itself disappears, TorikBot stops too.
if (process.send) {
  const stop = () => process.emit("SIGTERM", "SIGTERM");
  process.on("message", m => { if (m === "stop") stop(); });
  process.on("disconnect", stop);
  process.channel?.unref?.();
}
