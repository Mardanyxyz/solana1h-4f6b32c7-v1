# Three Washout Seats, Patient Hands — Solana 1H (Dec 27)

[![License: MIT](https://img.shields.io/github/license/Mardanyxyz/solana1h-4f6b32c7-v1)](https://github.com/Mardanyxyz/solana1h-4f6b32c7-v1/blob/main/LICENSE)
[![Last commit](https://img.shields.io/github/last-commit/Mardanyxyz/solana1h-4f6b32c7-v1)](https://github.com/Mardanyxyz/solana1h-4f6b32c7-v1/commits/main)
[![make.fun bounty](https://img.shields.io/badge/make.fun-bounty-blue)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-4f6b32c7)

Deterministic paper-trading bot for the make.fun bounty
[Solana 1H Bar Paper Sprint (Dec 27)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-4f6b32c7)
(template `solana-bars-1h`, `bars-forward-72h`, ranked by `net_pnl`).
Paper money only; no wallet, no deposit, no network.

## Strategy

Cash-first washout mean reversion on hourly bars:

- Buy only assets down at least 2.5% over 6 hours (or 4% over 12 hours)
  whose latest bar closed off its low and is no longer in free fall.
- Concentrate in the three deepest washouts, each seat 24% of equity
  (under the 25% weight cap).
- Exit on +3.5% take-profit, -3.5% stop-loss, a trailing give-back after
  +1.5%, or a 24-hour time stop; 3-bar cooldown per symbol after an exit.
- Late fallback: after bar 60, if fewer than four buys have happened
  (a straight-up window with no washout), take the four strongest 12h
  assets so the entry still meets the 8-trade guardrail and participates.

All parameters are coarse round numbers chosen for robustness on the
unseen 72-hour final window, not fitted to the dev window. The bot is
causal (only bars already received), reads no clock or environment, and
uses no randomness, so its two grading executions match byte for byte.

## Local grade (dev window)

`node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver process --worktree`

- Net PnL +290.80 USDC on 10,000 (return +2.91%), 23 trades, 6 symbols
- Max drawdown 2.85%, guardrails met, 0 rejected orders
- Buy-and-hold baseline on the same window: -869.34 USDC
- Regrade reproduced byte for byte

## Layout

- `main.ts` — the bot (Node 22, erasable TypeScript, no dependencies)
- `vendor/makefun-bars.ts` — the kit's `agent-fun/bars-replay/v1` shim
- `prompt.txt` — the bounty description, verbatim
- `LICENSE` — MIT
