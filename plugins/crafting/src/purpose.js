// What an order is for decides what may be bought for it (1.9.0; the owner, 2026-12-29):
//  - what is sold to villagers for emeralds is never bought, nor anything it's made of. The Trading
//    plugin says what that is (TorikBotShared.trading.items()), so a new trade counts by itself.
//  - the same item for something else may be bought, as much as that needs.
//  - some things bots could gather are bought all the same for the one thing they go into (MAY_BUY).
// A purpose is "trade", or the item everything of an order goes into ("book").
const TRADE = "trade";
// "if the bot needs books then it will buy the sugarcane and leather", "pumpkins for pumpkin seeds to make a pumpkin farm"
const MAY_BUY = { book: ["sugar_cane"], pumpkin_seeds: ["pumpkin"], melon_seeds: ["melon_slice"] };
const HOLD_MS = 24 * 3600000;

function create({ store, shared, now = Date.now }) {
  const tradeItems = () => { try { return [...(shared().trading?.items?.() || [])]; } catch { return []; } };
  const traded = item => tradeItems().includes(item);
  // Of an order, or of one that is about to be added. Nobody said what a traded item is for (typed in on
  // the page, or a keep-in-stock rule): then the trading bots would take it, so that counts as trading.
  function of(o) {
    if (!o) return null;
    if (o.purpose) return o.purpose;
    if (/^trading\b/i.test(o.requester || "") || (!o.requester && traded(o.item))) return TRADE;
    return o.item;
  }
  const forTrade = o => of(o) === TRADE;
  const whyNot = (item, purpose) => purpose === TRADE || (!purpose && traded(item)) ? "it's for trading with villagers, and nothing is bought for that" : null;
  const mayBuy = (item, purpose) => !!MAY_BUY[purpose]?.includes(item);

  // What was bought, or made for somebody else, isn't there for the trading bots or for craft-all rules: they
  // would use it up, and it would be bought again and again. Counted for a day.
  const book = () => { const h = store.buyingState?.().held || {}, out = {}; for (const [k, l] of Object.entries(h)) { const m = l.filter(x => now() - x.at < HOLD_MS); if (m.length) out[k] = m; } return out; };
  function hold(item, n) { if (!(n > 0)) return; const h = book(); (h[item] ||= []).push({ at: now(), n }); store.setBuyingState({ ...store.buyingState(), held: h }); }
  const heldBack = item => (book()[item] || []).reduce((a, x) => a + x.n, 0);
  const heldAll = () => Object.fromEntries(Object.keys(book()).map(k => [k, heldBack(k)]));
  return { of, forTrade, whyNot, mayBuy, tradeItems, traded, hold, heldBack, heldAll };
}
module.exports = { create, TRADE, MAY_BUY };
