// Storage plugin settings. Read from the same environment/.env the core loads
// (core calls dotenv before plugins initialize). Names are unchanged from rc.18.
const number = (value, fallback) => {
  if(value==null||String(value).trim()==="")return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

module.exports = {
  dropScanSeconds: Math.max(10, number(process.env.DROP_OFF_SCAN_SECONDS, 30)),
  dropBatchWaitMs: Math.max(0, Math.min(60000, number(process.env.DROP_OFF_BATCH_WAIT_MS, 5000))),
  dropMonitor: String(process.env.DROP_OFF_MONITOR_ENABLED || "true").toLowerCase() === "true",
  transferClickDelayMs: Math.max(100, Math.min(5000, number(process.env.TRANSFER_CLICK_DELAY_MS || 350, 350))),
  transferSyncTimeoutMs: Math.max(2000, Math.min(60000, number(process.env.TRANSFER_SYNC_TIMEOUT_MS || 10000, 10000))),
  transferClickRetries: Math.max(0, Math.min(5, Math.floor(number(process.env.TRANSFER_CLICK_RETRIES || 3, 3)))),
  scanDelayMs: Math.max(250, number(process.env.CHEST_SCAN_DELAY_MS, 1200)),
  maxScanPerCycle: Math.max(1, number(process.env.MAX_CHEST_SCAN_PER_CYCLE, 10)),
  defaultScanRadius: Math.max(8, Math.min(128, number(process.env.BASE_SCAN_RADIUS, 32))),
  storageMinY: Math.floor(number(process.env.STORAGE_MIN_Y || -64, -64)),
  autoEmptyInventory: String(process.env.AUTO_EMPTY_INVENTORY || "true").toLowerCase() === "true",
  autoSort: String(process.env.AUTO_SORT_ENABLED || "true").toLowerCase() === "true"
};
