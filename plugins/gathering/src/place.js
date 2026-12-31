// Is it worth staying where a random teleport put the bot? There is no reason to hang on in a poor place, such as a swamp or
// a shore: trouble adds up, and then it moves on. After one bad place it is a little more patient with the next, so it doesn't
// teleport all the time. Down at an ore's level a new place costs minutes of digging, so there it takes a lot more.
// plentiful: what there is plenty of nearly anywhere, such as deepslate, comes by the dozen in a good place. There one block now and
// then doesn't make up for all the trouble in between: a bot was out for 15 minutes for seven blocks (live, 2026-12-30). A try that took long counts more.
const SLOW = 40000;
function createPlace({ plentiful = () => false, band = () => false, now = Date.now } = {}) {
  let since = now(), trouble = 0, before = 0;   // before: poor places in a row
  return {
    arrived() { since = now(); trouble = 0; },
    trouble(took = 0) { trouble += 1 + (plentiful() ? Math.min(2, Math.floor(took / SLOW)) : 0); },
    mined() { trouble = plentiful() ? Math.max(0, trouble - 1) : 0; if (!trouble) { since = now(); before = 0; } },
    poor() { return trouble >= (band() ? 12 : 4) && now() - since > Math.min(300, (band() ? 180 : 60) * Math.pow(1.5, plentiful() ? Math.min(2, before) : before)) * 1000; },
    left() { before++; }, since: () => since
  };
}
module.exports = { createPlace };
