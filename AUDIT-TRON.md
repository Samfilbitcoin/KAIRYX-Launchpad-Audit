# KAIRYX Launchpad — TRON internal review

Scope: `tron/` (TronBox config + deploy script). TRON runs the **same Solidity** as the EVM build (`src/*.sol`, 415 lines),
which was reviewed in `AUDIT-EVM.md` (M-1 fixed in 91eeca0). This report covers only what is different on TRON (TVM).
Internal review by Hark, 2026-12-20, not an external audit. Repo is public so anyone can check it.

## How it was checked
- `npm run build` with TronBox 4.12.0 / tron-solc 0.8.24 (viaIR, `paris`, no PUSH0): **compiles** (curve 5,814 bytes, factory 12,073 bytes,
  both under the 24 KB limit).
- On TRON mainnet (read-only, TronGrid): SunSwap V2 router `TKzxdSv2FZKQrEqkKVgp5DcwEXBEKMg2Ax` reports
  `factory()` = `TKWJdrQkqHisa1X8HUdHEfREvTzw4pMAaY` and `WETH()` = `TNUC9Qb1rRpS5CbWLmNMxXBjyFoydXjWFR`. Both **match** `networks.json`,
  so TRON is now re-verified.
- Code read for TVM differences: the pair is found with `getPair`/`createPair` (no CREATE2 address math, which differs on TRON with the
  0x41 prefix); no `transfer()`/`send()` with a fixed gas stipend (TRX moves with `call{value}`); no `tx.origin`, `gasleft`, `blockhash`,
  `selfdestruct` or assembly; `block.timestamp` is in seconds on TVM; the Celo-only `block.chainid` branch never runs on TRON.
- Not run: a TVM test (needs Nile testnet TRX and a key). Planned in the Nile test before mainnet.

## Summary
| Severity | Count |
|---|---|
| High | 0 |
| Medium | 0 |
| Low | 1 (operational) |
| Info | 3 |

Fees are the same as EVM: 1% buy, 1% sell, 1% at migration, to the `FEE_WALLET` given at deploy (`TLJvtYcgYfUwLChDfgyH6i4kZcakdqaqYu`).

## TRL-1 (Low, operational) — the TRX fee wallet is not activated
TronGrid returns an empty account for `TLJvtYcgYfUwLChDfgyH6i4kZcakdqaqYu`: it has never received anything. On TRON the first transfer to a
new address activates it and costs the sender extra (energy/fee). The first buyer would pay that, and if the activation failed, M-1 keeps
the fee in the curve (`pendingFee`) instead of blocking trading.
**Status:** resolved 2026-12-20 — the wallet was funded and is now active (3.5 TRX on mainnet). No code change.

## Info
- **TRI-1** Anti-snipe is per block; TRON blocks are ~3 s, so "1% per block" is about 1% per 3 s in the first 60 s.
- **TRI-2** `tronbox.js` still says "mainnet only after an external security review"; the project decided on internal reviews only.
- **TRI-3** `networks.json` `virtualNative` for TRON is 7,633 TRX (TRX at $0.2774 on 2026-12-14); recompute on deploy day.

## Before deploy
- Nile testnet: deploy factory, create → buy → sell → sell-out → migrate to SunSwap V2 (Nile factory `THomLGMLhAjMecQf9FQjbZ8a1RtwsZLrGE`,
  WTRX `TYsbWxNnyTgsZaTFaue9hqpxkU3Fkco94a`).
