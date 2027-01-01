// bot.dig waits for the block to be gone, and for nothing else. When the bot dies or changes worlds just then that never
// comes, and whoever waited for it stood there until its work was stopped by hand (a minute and a half at
// "making room for the crafting table"). So a dig is over as well when the bot dies, or long after it should have been done.
async function digBlock(bot, block, ...how) {
  let timer, over; const born = bot.entity;
  const ends = new Promise((_, no) => { over = why => no(new Error(why)); let ms = 1000; try { ms = bot.digTime(block); } catch {} timer = setTimeout(() => over(bot.entity === born ? "the block never broke" : "it is somewhere else now"), (Number.isFinite(ms) ? ms : 1000) + 6000); });
  const died = () => over("it died while it was digging"); bot.on("death", died); bot.on("end", died);
  try { return await Promise.race([bot.dig(block, ...how), ends]); }
  catch (e) { try { bot.stopDigging?.(); } catch {} throw e; }
  finally { clearTimeout(timer); bot.removeListener("death", died); bot.removeListener("end", died); }
}
module.exports = { digBlock };
