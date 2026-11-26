// DipSnap — entrypoint for agent-fun/replay/v2.
// Run by the grader as `node main.ts`. The strategy lives in strategy.ts, the
// protocol in the vendored SDK shim (vendor/makefun-bot.ts, a byte-identical
// copy of the kit's sdk/ts/makefun-bot.ts). Tuned defaults: buy the deep early
// dip (age 6-16, >20% below the age-2 price), exit at -12% / 12 slots.
// Dev grade (kit grade-local, process driver, 2026-11-26): net PnL +0.448 SOL,
// 44 coins, win rate 27%, max drawdown 1.4%, guardrails met, L1 regrade
// reproduced byte for byte.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

const strategy = createStrategy(DEFAULT_PARAMS);

await runBot({
  onBatch: (state, batch) => strategy.onBatch(state, batch),
});
