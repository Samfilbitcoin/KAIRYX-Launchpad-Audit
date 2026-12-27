# KAIRYX Launchpad — TON internal review

Scope: `ton/contracts/curve.tact` (288 lines), `wallet.tact` (85), `messages.tact`, `config.tact` (mainnet values).
Commit reviewed: main at 2026-12-20. Internal review by Hark, not an external audit. Repo is public so anyone can check it.

## How it was checked
- Line-by-line read of every receiver (buy, sell, burn, migrate, recover, pTON refund, wallet).
- Build with Tact 1.6.13: code hash `ca2652d2151210b13050444e21766464eaad3e103a17b68e176093610b35708f`. This **matches** the hash in
  `src/launchpad-chains.js` and `README.md`. The older hash `82c11631…95f4` belongs to the build before commit 4f8f8d6 (fee wallet change);
  no production curve should use it.
- Tests: unit suite **10/10 pass** (`npx jest`), mainnet-fork migration against the real STON.fi v2 router + pTON **3/3 pass**
  (`MIGRATE_FORK=1 npx jest migrate`): normal migration (1% fee, LP to zero address), refund + retry with no second fee, and a pool
  created first by an attacker (see TM-1).

## Summary
| Severity | Count |
|---|---|
| High | 0 |
| Medium | 0 |
| Low | 2 |
| Info | 4 |

Fees are correct and fixed: 1% on buy, 1% on sell, 1% at migration, paid to the hard-coded `FEE_WALLET`
`UQBhW9b2BNOb8mA-WqsYTB3tcVCAXUK0bR2CqKor5Bp29UdX`. Creation is free. No owner, no admin, no withdraw.

## TM-1 (was Medium, closed by test) — a STON.fi pool created before the migration
Anyone can create the token/TON pool on STON.fi before the curve sells out. We first rated this Medium (possible value leak to the pool's
creator) and tested it on the mainnet fork with the real STON.fi v2: the attacker buys on the curve, creates the pool 1.5% dearer than
the curve price, then the migration runs.
Result: our liquidity is added, our LP is 100.0% of a fresh pool's (1,124,271,060,806,969 vs √(TON×tokens)) and burned, and the
pool's creator can withdraw 1,434.63 TON of value for the 1,434.65 TON he put in, so he gains nothing. STON.fi v2 mints LP fairly when
the ratio is off. No code change. New test: `pool made first 1.5% off the price` in `tests/migrate.spec.ts`.

## TL-2 (Low) — a pre-made pool far from the price delays the migration
If the pre-made pool is far enough off that STON.fi mints less than 98% of the LP, it refunds; the TON and tokens come back to the curve
and Migrate can run again with no second fee (tested). It keeps refunding until someone trades that pool back near the curve price,
which anyone can do. Funds are never lost, holders only wait. **Status:** acknowledged.

## TL-1 (Low) — a bad sell with too little forward TON
If a user sends tokens to the curve with a wrong payload, or after the curve closed, the curve sends them back using only the TON
forwarded with the transfer. Below about 0.045 TON the return fails in the curve's wallet (sent with `bounce: false`), and the tokens
stay in the curve's wallet. Only that user loses, and only by sending a malformed transfer. Valid sells need ≥ 0.1 TON.
**Status:** acknowledged; the site always sends the right payload and amount.

## Info
- **TI-1** Any extra TON in the curve (donations, leftover gas) goes to the next buyer with the jetton excess. Harmless.
- **TI-2** Immutable: fee wallet, STON.fi router and pTON wallet are hard-coded; a STON.fi upgrade needs a new code build.
- **TI-3** Anti-snipe counts per second (`now()`), not per block: max 1% per second, 10% in the first 60 s.
- **TI-4** LP is minted to the zero address (burned). On TON this does not lower the LP supply, so it does not gift the other LP holders.

## Before deploy
- Testnet run of create → buy → sell → sell-out → migrate.
- Refresh `VIRTUAL_NATIVE` (2,200 TON, migration target ≈ 6,234 TON) against the current TON price.
