// Washout dip buyer for Solana 1h bars (paper only, deterministic, causal).
//
// Idea: in a 72-hour final window with no warm-up, the repeatable edge in
// hourly crypto bars is short-horizon mean reversion after a broad washout,
// not trend chasing (fills lag one bar and fees plus impact tax churn).
// So the bot mostly holds cash, buys only assets that have fallen hard over
// 6-12 hours while the latest bar shows stabilisation, sizes each seat at a
// coarse fraction of equity, and exits on a fixed take-profit, a wider stop,
// a trailing give-back, or a time stop. Every parameter is a round number
// chosen for robustness across regimes rather than fitted to the dev window:
// the same rules must survive an unseen 72 hours that may trend up, down,
// or chop. Cash is a position: beating buy-and-hold in a falling window
// comes from not holding, and in a rising window the dip seats still
// participate after pullbacks.

import { runBars, type OrderInput } from './vendor/makefun-bars.ts';

// Coarse, round parameters (fractions, not percents). Revision after the
// first local grade (+$114, exposure only ~24%): concentrate in the three
// deepest washouts instead of diluting into a fourth, weaker seat, size
// each seat near the weight cap, and give a bounce a full day to reach a
// 3.5% take-profit (patient hands) rather than cutting it at 18 hours.
// A late fallback seat set guards the 8-trade minimum in a final window
// that trends straight up with no washout to buy: after bar 60, if fewer
// than four buys have happened, take the four strongest 12h assets so the
// entry still trades and participates instead of sitting in cash.
const MAX_SEATS = 3; // concurrent dip positions: deepest washouts only
const SEAT_FRACTION = 0.24; // of equity per seat (under the 25% weight cap)
const DIP_6H = -0.025; // 6h return at or below this is a washout
const DIP_12H = -0.04; // or a 12h return at or below this
const TAKE_PROFIT = 0.035; // exit a seat up 3.5% from its cost
const STOP_LOSS = -0.035; // exit a seat down 3.5% from its cost
const TRAIL_ARM = 0.015; // trailing exit arms after +1.5%
const TRAIL_GIVEBACK = 0.01; // ... and fires on a 1.0% give-back from the peak
const TIME_STOP_BARS = 24; // leave a seat that has not worked in a day
const COOLDOWN_BARS = 3; // per-symbol pause after an exit
const SLIPPAGE_BPS = 150; // generous versus the modelled 5 bps + impact
const FALLBACK_BAR = 60; // late-window guardrail/participation check
const FALLBACK_MIN_BUYS = 4; // fewer buys than this triggers the fallback
let buysSent = 0; // buys decided so far, for the fallback check

type BarPoint = { close: number; high: number; low: number };
const history = new Map<string, BarPoint[]>(); // causal closes per symbol
const entryBar = new Map<string, number>(); // seq the current seat was decided
const peakGain = new Map<string, number>(); // best gain of the current seat
const cooldownUntil = new Map<string, number>(); // first seq buyable again
const pendingExit = new Set<string>(); // sells sent, awaiting their fill

function recordBars(batch: { bars: { symbol: string; c: string; h: string; l: string }[] }): void {
  for (const bar of batch.bars) {
    const scale = 1e12; // raw prices share one scale per symbol; ratios only
    const point = { close: Number(bar.c) / scale, high: Number(bar.h) / scale, low: Number(bar.l) / scale };
    const bars = history.get(bar.symbol) ?? [];
    bars.push(point);
    history.set(bar.symbol, bars);
  }
}

function ret(bars: BarPoint[], lookback: number): number | null {
  if (bars.length <= lookback) return null;
  return bars[bars.length - 1]!.close / bars[bars.length - 1 - lookback]!.close - 1;
}

function stabilised(bars: BarPoint[]): boolean {
  const last = bars[bars.length - 1]!;
  const span = last.high - last.low;
  const clv = span <= 0 ? 0.5 : (last.close - last.low) / span;
  const r1 = ret(bars, 1);
  return clv >= 0.4 && (r1 === null || r1 > -0.008);
}

function washoutScore(bars: BarPoint[]): number | null {
  const r6 = ret(bars, 6);
  const r12 = ret(bars, 12);
  if (r6 === null || !stabilised(bars)) return null;
  const deep = r6 <= DIP_6H || (r12 !== null && r12 <= DIP_12H);
  if (!deep) return null;
  // Deeper washouts rank first; the 12h leg counts half so a slow bleed
  // does not outrank a sharp capitulation.
  return -(r6 + 0.5 * (r12 ?? r6));
}

await runBars({
  onBatch(state, batch) {
    recordBars(batch);
    if (state.warmingUp) return [];
    const orders: OrderInput[] = [];

    // Exits first: a sell's proceeds cannot fund a buy in the same reply,
    // so seats freed this bar are refilled from the next bar onward.
    for (const symbol of [...state.positions.keys()].sort()) {
      if (pendingExit.has(symbol)) continue;
      const held = state.positions.get(symbol)!;
      const value = state.value(symbol, held.qty);
      if (held.cost <= 0n || value <= 0n) continue;
      const gain = Number(value) / Number(held.cost) - 1;
      const peak = Math.max(peakGain.get(symbol) ?? gain, gain);
      peakGain.set(symbol, peak);
      const age = state.seq - (entryBar.get(symbol) ?? state.seq);
      const shouldExit =
        gain >= TAKE_PROFIT ||
        gain <= STOP_LOSS ||
        (peak >= TRAIL_ARM && gain <= peak - TRAIL_GIVEBACK) ||
        age >= TIME_STOP_BARS;
      if (!shouldExit) continue;
      orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: SLIPPAGE_BPS });
      pendingExit.add(symbol);
      cooldownUntil.set(symbol, state.seq + COOLDOWN_BARS);
      peakGain.delete(symbol);
    }
    for (const symbol of [...pendingExit]) {
      if (!state.positions.has(symbol)) {
        pendingExit.delete(symbol);
        entryBar.delete(symbol);
      }
    }

    const fallback = state.seq >= FALLBACK_BAR && buysSent < FALLBACK_MIN_BUYS;
    const seatsOpen = (fallback ? FALLBACK_MIN_BUYS : MAX_SEATS) - state.positions.size;
    if (seatsOpen <= 0 || orders.length > 0) return orders;

    const candidates: { score: number; symbol: string }[] = [];
    for (const symbol of [...history.keys()].sort()) {
      if (state.positions.has(symbol) || pendingExit.has(symbol)) continue;
      if (state.seq < (cooldownUntil.get(symbol) ?? 0)) continue;
      if (fallback) {
        // Strongest 12h trend first: participation, not capitulation.
        const trend = ret(history.get(symbol)!, 12);
        if (trend !== null) candidates.push({ score: trend, symbol });
        continue;
      }
      const score = washoutScore(history.get(symbol)!);
      if (score !== null) candidates.push({ score, symbol });
    }
    // Deterministic order: best score first, symbol name breaks ties.
    candidates.sort((a, b) => b.score - a.score || (a.symbol < b.symbol ? -1 : 1));

    let cash = state.cash;
    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
    for (const { symbol } of candidates.slice(0, seatsOpen)) {
      let budget = BigInt(Math.floor(Number(state.equity) * SEAT_FRACTION));
      if (budget > cash) budget = cash;
      const room = state.weightRoom(symbol);
      if (budget > room) budget = room;
      if (budget < minNotional) continue;
      orders.push({ side: 'buy', symbol, notional_quote_units: budget, max_slippage_bps: SLIPPAGE_BPS });
      buysSent += 1;
      cash -= budget;
      entryBar.set(symbol, state.seq);
      peakGain.set(symbol, 0);
    }
    return orders;
  },
});
