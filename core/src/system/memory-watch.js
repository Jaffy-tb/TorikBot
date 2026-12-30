// Warns when TorikBot is really running out of memory (rc.141).
//
// Memory in use goes up and down: unused objects stay until the next clean-up, so a single high
// reading says nothing. What counts is the low point between clean-ups. A warning needs every
// reading of the last WINDOW minutes (one a minute) above WARN of what Node may use at most, and
// comes again only after REPEAT_MS, or once it has been below that in between.
const WINDOW = 10, WARN = 0.75, REPEAT_MS = 6 * 3600000;
const mb = n => Math.round(n / 1048576);

function createWatch({ limit, warn, now = Date.now }) {
  let readings = [], last = -Infinity;
  return function check({ heapUsed, rss }) {
    readings.push(heapUsed); if (readings.length > WINDOW) readings.shift();
    const low = Math.min(...readings);
    if (low <= limit * WARN) { if (readings.length === WINDOW) last = -Infinity; return false; }
    if (readings.length < WINDOW || now() - last < REPEAT_MS) return false;
    last = now();
    warn(`[memory] TorikBot is close to its memory limit: at least ${mb(low)} of ${mb(limit)} MB in use for ${WINDOW} minutes (${mb(rss)} MB in all)`);
    return true;
  };
}

function start() {
  const check = createWatch({ limit: require("node:v8").getHeapStatistics().heap_size_limit, warn: m => console.error(m) });
  setInterval(() => check(process.memoryUsage()), 60000).unref();
}
module.exports = { createWatch, start, WINDOW, WARN, REPEAT_MS };
