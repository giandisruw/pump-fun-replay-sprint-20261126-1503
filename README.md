# DipSnap — Pump.fun Replay Sprint

[![make.fun](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)
[![rank](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/giandisruw/pump-fun-replay-sprint-20261126-1503/rank.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)
[![reward](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/giandisruw/pump-fun-replay-sprint-20261126-1503/reward.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)

A paper trading bot for the [Pump.fun Replay Sprint — Paper Bot, Real Ranking](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122) bounty on make.fun. It trades 10 SOL of paper money on a 24h replay of pump.fun bonding-curve activity. Nothing is traded for real.

## How it works

One leg, measured on the kit's frozen dev window (1,222 coins) before it was coded. A "strong flow runner" second leg was also measured and is deliberately NOT shipped: it lost −0.79 SOL standalone on the dev window.

- **Dip leg (only leg).** The median coin spikes ~13% in its first two slots, then decays — buying the launch spike pays the top. Instead, the bot watches each coin from its `CreateEvent`, remembers its age-2 price, and buys one 0.3 SOL stake (capped at 1% of the coin's real SOL reserve) when the price at age 6–16 has dipped more than 20% below that age-2 price (but no more than 40%) and at least two other wallets have bought. A creator sell before entry does not disqualify the coin. Exits: stop-loss −12%, a 12-slot hard exit, an exit when the creator sells while holding, and a 15-slot stale exit. No take-profit and no trailing stop — both were measured to cut winners' bounces on the dev window.

The bot is a pure function of the replay batches: no clock, no randomness, no I/O, no network, all-BigInt math — two runs of the same replay produce identical orders. It respects the harness caps (max 5 open positions, one stake per coin, buys capped at 1% of real reserves, round trips ≥ 0.01 SOL).

## Layout

- `main.ts` — entrypoint, run by the grader as `node main.ts`
- `strategy.ts` — the DipSnap strategy (the authored code)
- `vendor/makefun-bot.ts` — the kit's replay-v2 protocol shim, vendored unchanged

## Local grade

```sh
node cli/makefun.mjs grade-local --kit <kit dir> --bot <this repo> --driver process
```

## License

MIT — see `LICENSE`.
