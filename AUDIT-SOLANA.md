# KAIRYX Launchpad — Internal Audit: Solana bonding curve

**Scope:** `contracts/launchpad/solana/src/lib.rs` (program `kx_sol_curve`, Pinocchio, 579 lines) and its test suite `tests/curve.test.cjs`.
**Date:** 2026-12-20 · **Type:** internal review by the KAIRYX team (no external auditor), published so anyone can check it.
**Method:** line-by-line manual review of every instruction (create, buy, sell, migrate, join_pool, finish), the account checks,
PDA derivations, the math and the Raydium CPMM calls. The program was built with Solana platform-tools v1.59
(`cargo build --release --target sbpf-solana-solana`) and the LiteSVM suite was run against the real mainnet Raydium CPMM and Metaplex
programs (`node tests/dump.cjs && npm test`): **8/8 pass** (2026-12-20).

## What was checked and holds
- No owner, no admin, no withdraw instruction. Mint authority removed right after minting 1,000,000,000 tokens; no freeze authority; metadata immutable.
- Every instruction checks the signer, the fixed program ids (Token, System, ATA, Raydium CPMM, Token-2022, Metaplex), the hard-coded fee wallet, and re-derives the curve / SOL vault / token vault PDAs from the mint.
- `real_sol` is tracked separately from the vault balance, so the vault always keeps its rent-exempt minimum and donations cannot break the math.
- Release build has `overflow-checks = true`; additions use `checked_add`; subtractions would abort the transaction instead of wrapping.
- Same curve math as the EVM version (1% fee on buy, sell and migration; last buy refunds the unused SOL); slippage limits on buy and sell.
- Anti-sniping: first 60 s at most 1% of supply per slot and 10% in total, shared by all buyers.
- Migration accepts only Raydium's own pool PDA for one of six 0.25% configs; a pool created first by someone else is corrected back to the curve price, then joined; LP is burned (own pool) or locked forever in the vault (joined pool).

## Findings

| Severity | Count |
|---|---|
| High | 0 |
| Medium | 2 (1 fixed, 1 operational) |
| Low | 1 |
| Informational | 4 |

### SM-1 · Trading fails until the fee wallet holds rent (Medium, operational)
Fees are sent to `FEE_WALLET` with a System transfer. While that address holds 0 SOL, a transfer smaller than the rent-exempt
minimum (~0.00089 SOL) fails, so small buys and sells revert. Once the wallet holds at least ~0.001 SOL this can never happen again
(a plain Solana account cannot refuse SOL). **Fix:** fund `4HxrxgohJNxt97quiwRDVmJV5ra4w9Ruu5QaX7WGcJVN` with ≥ 0.001 SOL before deploy.
No code change. **Status:** open — deploy blocker until funded.

### SM-2 · Migrator can collect unpaired SOL after joining a pool (Medium)
When a Raydium pool already exists and its price is within `JOIN_TOLERANCE_BPS` (2%) of the curve price, no corrective trade is made
and the deposit is limited by the scarcer side. Up to ~2% of the pool's SOL (≈ 1.7 SOL at the 85 SOL target) can stay unpaired; `finish()`
then pays all spare SOL in the vault to whoever called `migrate`. Someone could create the pool first at a price just under 2% off and
run the migration themselves to take that SOL, which belongs in the pool for holders.
The same path also paid the migrator any SOL a badly priced pool handed the curve (≈ 4 SOL in the "dear pool" test), so the
pool's creator could run the migration and take most of it back.
**Fix (2026-12-20):** `JOIN_TOLERANCE_BPS` lowered from 200 (2%) to 30 (0.3%), so the corrective trade runs for any real gap, and
`finish()` pays the migrator at most the unused part of `MIGRATION_RESERVE` (0.25 SOL). SOL the pool cannot pair stays locked in the
vault, which no instruction can move, so nobody profits from a pre-made pool. New test: a pool created 1.5% off the curve price (both
directions), migrated by the pool's own creator: price corrected to 0% gap, migrator gain ≤ 0.25 SOL. The same test fails on the old
code (pool left 1.49% off). **Status:** fixed.

### SL-1 · Pre-funding a curve's SOL PDA blocks that one mint (Low)
`create` refuses if the SOL vault PDA already holds lamports. Anyone can send lamports to the PDA of a mint address they see in a pending
transaction, so that creation fails. The creator simply retries with a new mint keypair (the site generates a fresh one each time).
**Status:** acknowledged.

### Informational
- **SI-1** Program must be deployed **immutable** (upgrade authority set to none), otherwise "no admin" is not true. Deploy checklist item.
- **SI-2** `FEE_WALLET`, Raydium program, configs and pool-fee account are hard-coded; any change means a new program.
- **SI-3** `join_pool` reads Raydium `PoolState` / `AmmConfig` by byte offsets; correct for the current CPMM layout and covered by tests
  against the real program, but a Raydium layout change would make migration fail (not lose funds). Re-check before deploy.
- **SI-4** The 0.25 SOL `MIGRATION_RESERVE` pays Raydium's 0.15 SOL pool fee and rents; what is left goes to the migrator as a reward.

## Still to do before mainnet
- Fund the fee wallet (SM-1).
- Devnet deploy, full create → buy → sell → migrate run, then mainnet deploy as immutable.
