// DipSnap — a paper bot for agent-fun/replay/v2 (pump.fun bonding curves).
//
// What the dev replay window taught us (measured on the kit's frozen 24h sample,
// 1,222 coins, before writing this file):
//   - The median coin is up ~13% two slots after creation, then decays: buying the
//     launch spike pays the top of the spike and bleeds on the way down. Every
//     launch-sniper variant swept on this window finished negative (best -0.39 SOL),
//     as did momentum (-9.49 SOL) and reversion (-4.00 SOL).
//   - The pattern that stayed positive in BOTH halves of the window was the deep
//     early dip: a coin whose price at age 6-16 has fallen more than 20% below its
//     age-2 price (but no more than 40% — a deeper fall is a dead coin, not a
//     dip), sold again ~15 slots later. Deeper dips bounce harder (10% dip: -0.04
//     SOL; 15%: +0.10; 20%: +0.18; 25%: +0.13 with too few coins left).
//   - A creator sell before entry does NOT disqualify the coin: on the dev window
//     the dev-sold dips were the profitable half (41 of 84 dips, +0.087 SOL crude).
//   - Exits: a -12% stop-loss helps (+0.03 SOL); a trailing stop hurts (-0.20 SOL,
//     it cuts winners' bounces); holding past 12 slots from the fill hurts (the
//     bounce fades).
//   - A "strong flow runner" second leg (buyers >= 20, bought >= 10 SOL) lost
//     -0.79 SOL standalone, so it is NOT shipped: this bot trades the dip only.
// This bot is a pure function of the batches it is fed: no clock, no randomness,
// no I/O, no network. Every decision uses only BigInt math, so two runs of the
// same replay agree exactly.
//
// The rule, in one paragraph. Watch every coin from its CreateEvent and remember
// its price at age 2 (the "hello" spike price, read off the batch marks). Between
// age 6 and 16, if the price has dipped more than 20% below that age-2 price but
// no more than 40%, at least two other wallets have bought, and the real SOL
// reserve sits between 0.3 and 30 SOL, buy one stake (0.3 SOL, capped at 1% of
// the real reserve by the harness). Exit at -12% of cost, after 12 slots, when
// the creator sells while we hold, or when no trade hits the coin for 15 slots.
// One stake per coin, at most 5 open positions, every round trip at least 0.01 SOL.
//
// Local sim (the kit's faithful replay model) on the tuned defaults: net PnL
// +0.46 SOL over 44 coins, +0.18 / +0.28 SOL in the two window halves, max
// drawdown 1.4%. The official `grade-local` number is the one that counts.

import { BPS, type BotState, type Batch, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

export interface DipSnapParams {
  /** SOL stake per coin, lamports (the 1% real-reserve cap usually binds first). */
  stakeLamports: number;
  /** Smallest buy worth paying the tx fee for (also the guardrail round-trip floor). */
  minBuyLamports: number;
  /** Age window (slots since create) in which a dip buy may be decided. */
  dipAgeMin: number;
  dipAgeMax: number;
  /** Price must be at least this far below the age-2 price (bps). */
  dipDropBps: number;
  /** Price must not be more than this far below the age-2 price (bps). */
  dipMaxDropBps: number;
  /** Distinct non-creator buyers seen before entry, at least. */
  dipMinBuyers: number;
  /** Trades seen before entry, at least. */
  dipMinTrades: number;
  /** Allow entry when the creator has already sold (see header: it helps). */
  dipAllowDevSold: boolean;
  /** Real SOL reserve window at decision time (lamports). */
  dipMinRealSol: number;
  dipMaxRealSol: number;
  /** Exit when the position is worth this much under its cost (bps). */
  dipStopBps: number;
  /** Exit after holding this many slots. */
  dipMaxHold: number;
  /** Exit when no trade has hit the coin for this many slots. */
  dipStaleSlots: number;
  /** Exit at once when the creator sells while we hold. */
  exitOnDevSell: boolean;
  /** Slippage allowed on buys (bps). */
  buySlippageBps: number;
}

export const DEFAULT_PARAMS: DipSnapParams = {
  stakeLamports: 300_000_000,
  minBuyLamports: 10_000_000,
  dipAgeMin: 6,
  dipAgeMax: 16,
  dipDropBps: 2000,
  dipMaxDropBps: 4000,
  dipMinBuyers: 2,
  dipMinTrades: 3,
  dipAllowDevSold: true,
  dipMinRealSol: 300_000_000,
  dipMaxRealSol: 30_000_000_000,
  dipStopBps: 1200,
  dipMaxHold: 12,
  dipStaleSlots: 15,
  exitOnDevSell: true,
  buySlippageBps: 10_000,
};

/** Curve fee the sell-side value math charges (protocol 95 + creator 30 bps). */
const FEE_BPS = 125n;

/** One trade on the tape, kept only while it is inside a flow window. */
interface Tick {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: Pubkey;
}

/** Everything remembered about one coin, from its CreateEvent onward. */
interface Watched {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  /** Create price as a (quote, token) reserve pair. */
  vq0: bigint;
  vt0: bigint;
  /** Price (quote, token) at age 2, once the slot has passed; null before. */
  vq2: bigint | null;
  vt2: bigint | null;
  devBuy: bigint;
  devSold: boolean;
  trades: number;
  buyers: Set<Pubkey>;
  bought: bigint;
  soldByOthers: bigint;
  lastTradeSlot: number;
  recent: Tick[];
  /** A stake has been sent on this coin; never buy it again. */
  spent: boolean;
  /** It completed (bonded) or was otherwise closed for good. */
  done: boolean;
  complete: boolean;
}

/** A live holding, with the bookkeeping its exit rules need. */
interface Open {
  openedSlot: number;
  /** Tx fees paid on fills for this mint so far. */
  txPaid: bigint;
  /** Whether the creator had already sold when the buy filled. */
  devSoldAtOpen: boolean;
  /** A sell order for this mint is in flight. */
  selling: boolean;
}

export interface Strategy {
  onBatch(state: BotState, batch: Batch): OrderInput[];
}

/** What selling `tokens` against (vq, vt) would pay after curve fees. */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const gross = (tokens * vq) / (vt + tokens);
  return gross - (gross * FEE_BPS + BPS - 1n) / BPS;
}

/** Price ratio a/b as a bps move: (a - b) / b in bps, floored, sign kept. */
function moveBps(numA: bigint, denA: bigint, numB: bigint, denB: bigint): bigint {
  if (denA <= 0n || denB <= 0n || numB <= 0n) return 0n;
  // (numA/denA) / (numB/denB) - 1, in bps.
  return (numA * denB * BPS) / (denA * numB) - BPS;
}

export function createStrategy(params: DipSnapParams = DEFAULT_PARAMS): Strategy {
  const P = params;
  const watched = new Map<Pubkey, Watched>();
  const open = new Map<Pubkey, Open>();
  const stake = BigInt(P.stakeLamports);
  const minBuy = BigInt(P.minBuyLamports);

  function observe(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        watched.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          vq0: BigInt(e.virtual_quote_reserves),
          vt0: BigInt(e.virtual_token_reserves),
          vq2: null,
          vt2: null,
          devBuy: 0n,
          devSold: false,
          trades: 0,
          buyers: new Set(),
          bought: 0n,
          soldByOthers: 0n,
          lastTradeSlot: e.slot,
          recent: [],
          spent: false,
          done: false,
          complete: false,
        });
      } else if (e.event === 'TradeEvent') {
        const w = watched.get(e.mint);
        if (w === undefined) continue;
        const sol = BigInt(e.sol_amount);
        w.trades += 1;
        w.lastTradeSlot = e.slot;
        w.recent.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
        const isDev = e.user === w.creator;
        if (e.is_buy) {
          w.bought += sol;
          if (isDev && e.slot === w.createSlot) w.devBuy += sol;
          else if (!isDev) w.buyers.add(e.user);
        } else if (isDev) {
          w.devSold = true;
        } else {
          w.soldByOthers += sol;
        }
      } else {
        const w = watched.get(e.mint);
        if (w !== undefined) {
          w.complete = true;
          w.done = true;
        }
      }
    }
  }

  /** Current reserves for a mint: this batch's mark first, the curve table second. */
  function reserves(
    state: BotState,
    marks: Map<Pubkey, { vq: bigint; vt: bigint }>,
    mint: Pubkey,
  ): { vq: bigint; vt: bigint; rq: bigint } | null {
    const mk = marks.get(mint);
    const c = state.curves.get(mint);
    if (mk !== undefined && c !== undefined) return { vq: mk.vq, vt: mk.vt, rq: c.real_quote_reserves };
    if (c === undefined) return null;
    return { vq: c.virtual_quote_reserves, vt: c.virtual_token_reserves, rq: c.real_quote_reserves };
  }

  function hasPendingBuy(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) {
      if (p.order.mint === mint && p.order.side === 'buy') return true;
    }
    return false;
  }

  function hasPendingSell(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) {
      if (p.order.mint === mint && p.order.side === 'sell') return true;
    }
    return false;
  }

  /** Exit rule for one holding. True when the whole position must go now. */
  function mustExit(o: Open, w: Watched | undefined, value: bigint, basis: bigint, slot: number): boolean {
    if (basis <= 0n) return false;
    if (value * BPS <= basis * (BPS - BigInt(P.dipStopBps))) return true;
    if (slot - o.openedSlot >= P.dipMaxHold) return true;
    if (w !== undefined) {
      if (P.exitOnDevSell && w.devSold && !o.devSoldAtOpen) return true;
      if (slot - w.lastTradeSlot >= P.dipStaleSlots) return true;
    }
    return false;
  }

  return {
    onBatch(state, batch) {
      observe(batch);
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) {
        marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });
      }

      // Snapshot the age-2 price for every coin whose second slot just passed.
      for (const w of watched.values()) {
        if (w.vq2 === null && state.slot >= w.createSlot + 2 && !w.complete) {
          const r = reserves(state, marks, w.mint);
          if (r !== null) {
            w.vq2 = r.vq;
            w.vt2 = r.vt;
          }
        }
      }

      // Fold this batch's fills into the open book.
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          open.delete(f.mint);
          continue;
        }
        const o = open.get(f.mint);
        if (f.status !== 'rejected' && o !== undefined) o.txPaid += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled' && o === undefined) {
          const w = watched.get(f.mint);
          open.set(f.mint, {
            openedSlot: f.slot,
            txPaid: BigInt(f.tx_fee_lamports),
            devSoldAtOpen: w?.devSold ?? false,
            selling: false,
          });
        }
        if (f.side === 'sell' && f.status === 'filled' && o !== undefined) o.selling = false;
      }
      // Drop book entries for holdings that are gone and have nothing in flight.
      for (const mint of [...open.keys()]) {
        const o = open.get(mint)!;
        if (!state.positions.has(mint) && !hasPendingBuy(state, mint) && !hasPendingSell(state, mint)) {
          open.delete(mint);
        } else if (o.selling && !hasPendingSell(state, mint)) {
          o.selling = false;
        }
      }

      // --- Exits first: they free position slots for new entries. ---
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        const o = open.get(mint);
        if (o === undefined || o.selling) continue;
        let mk = marks.get(mint);
        if (mk === undefined) {
          const cv = state.curves.get(mint);
          if (cv === undefined) continue;
          mk = { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
        }
        const value = sellValue(pos.token_amount, mk.vq, mk.vt) - tx;
        const basis = pos.cost_lamports + o.txPaid;
        const w = watched.get(mint);
        if (!mustExit(o, w, value, basis, state.slot)) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        o.selling = true;
        if (w !== undefined) w.done = true;
      }

      // --- Entries: one stake per coin, in creation order. ---
      let free = state.freeCashLamports() - tx * BigInt(orders.length);
      let openCount = state.committedPositionCount();
      const maxOpen = state.hello.caps.max_open_positions;

      for (const w of watched.values()) {
        if (orders.length >= cap) break;
        if (w.done || w.complete || w.spent) continue;
        const age = state.slot - w.createSlot;
        if (age < P.dipAgeMin || age > P.dipAgeMax) continue;
        if (w.vq2 === null || w.vt2 === null) continue;
        const curve = state.curves.get(w.mint);
        if (curve === undefined || curve.complete) continue;
        if (hasPendingBuy(state, w.mint)) continue;
        if (openCount >= maxOpen) continue;
        const r = reserves(state, marks, w.mint);
        if (r === null) continue;
        // Dip depth vs the age-2 price, in bps. Must be a dip, not a cliff.
        const drop = -moveBps(r.vq, r.vt, w.vq2, w.vt2);
        if (drop < BigInt(P.dipDropBps) || drop > BigInt(P.dipMaxDropBps)) continue;
        if (!P.dipAllowDevSold && w.devSold) continue;
        if (w.buyers.size < P.dipMinBuyers || w.trades < P.dipMinTrades) continue;
        if (r.rq < BigInt(P.dipMinRealSol) || r.rq > BigInt(P.dipMaxRealSol)) continue;
        const maxBuy = state.maxBuyLamports(w.mint);
        const amount = stake < maxBuy ? stake : maxBuy;
        if (amount < minBuy) continue;
        if (free < amount + tx) continue;
        orders.push({ side: 'buy', mint: w.mint, quote_lamports: amount, max_slippage_bps: P.buySlippageBps });
        free -= amount + tx;
        openCount += 1;
        w.spent = true;
      }
      return orders;
    },
  };
}
