# KAIRYX Launchpad — internal security review (EVM contracts)

**Status:** internal review, re-run 2026-12-26 on `main` @ `b4779d7` (contract sources last changed in `91eeca0`, 2026-12-20; first draft 2026-12-19 on `0e89d80`) · **Reviewer:** KAIRYX team (internal, not an independent audit)

Anyone can repeat every check in this report with the steps in [VERIFY.md](VERIFY.md).

This review is published so anyone can check the contracts and our reasoning. It is not a guarantee. Every finding,
the tools used and the exact commands are listed so the results can be reproduced.

## Scope

| File | Lines | Role |
|---|---|---|
| `src/KxLaunchFactory.sol` | 65 | Deploys token + curve, optional dev buy. No owner. |
| `src/KxLaunchToken.sol` | 94 | Fixed-supply ERC-20, whole supply minted to the curve. Pair locked until migration. |
| `src/KxBondingCurve.sol` | 218 | Virtual-reserve curve, 1% fee on buy/sell/migration, anti-sniping, migration to a V2 pair with LP burned. |
| `src/interfaces.sol` | 22 | Minimal interfaces. |

Out of scope: Solana, TON and Tron programs (separate reports), the website, off-chain verification, DEX contracts.
Compiler: solc 0.8.24, optimizer 200 runs, `via_ir`, EVM `paris`.

## Method

1. Manual line-by-line review of all four files (access control, arithmetic, rounding, reentrancy, external calls, DoS, MEV, migration).
2. Unit + fuzz tests: `forge test` → **17/17 passed** (17 unit incl. 2 fuzz tests × 256 runs).
3. Real-DEX fork tests (full lifecycle: free create → buys with 1% fee → sell-out → migrate with 1% fee → LP burned → DEX swap):
   - Base, Uniswap V2 (`0x8909…8eC6`): **passed**
   - BNB Chain, PancakeSwap V2 (`0xcA14…0c73`): **passed**
   ```
   FORK_DEX=<factory> FORK_WETH=<wrapped> FORK_ROUTER=0x0000000000000000000000000000000000000000 FORK_VN=<virtualNative wei> \
   forge test --evm-version cancun --match-contract KxForkTest --fork-url <rpc>
   ```
4. Static analysis: Slither 0.11.6 (`slither . --filter-paths "test|script" --exclude-informational`).
5. Fee wallet `0x00D0E58C1ec681b22896Db685B5BcEDFc628815f` checked on-chain: plain account (no code) on Base and BNB Chain.

## Summary

| Severity | Count |
|---|---|
| Critical | 0 |
| High | 0 |
| Medium | 1 |
| Low | 2 |
| Informational | 5 |

## Re-run 2026-12-26

- Foundry `forge 1.11.0`: **17/17** unit and fuzz tests passed (`forge test`); the fork test is skipped without `FORK_*` variables.
- Slither 0.11 (`--exclude-informational --exclude-low`): the same 5 results as before, all covered by I-5 (shared `nonReentrant` lock, no hooks) and the intended uninitialized `got`.
- No new findings. M-1 stays fixed; L-1, L-2 and I-1 to I-5 are unchanged.

## Findings

### M-1 · Trading depends on the fee wallet accepting native coin (Medium)
`_buy`, `sell` and `migrate` send the 1% fee to the immutable `feeWallet` with `call` and revert if it fails.
If that address ever stops accepting the native coin (for example an EIP-7702 delegation on the account to code that
rejects plain transfers), every buy, sell and migration of every curve on that network would revert, and holders could
not sell. Nobody can change `feeWallet` afterwards.
**Recommendation:** never revert on the fee transfer: if it fails, keep the fee in the curve (`pendingFee`) and let anyone
call `flushFee()` to send it later. **Status:** fixed (2026-12-20): a refused fee is kept as `pendingFee` (event `FeeDeferred`), and anyone can call
`flushFee()` later. Test `test_refusingFeeWalletDoesNotFreeze`: buys, sells and migration all work while the fee wallet
refuses; the curve balance always equals `realNative + pendingFee`; after the wallet accepts again, `flushFee()` pays it in full.

### L-1 · Native coin sent to the factory by mistake is locked (Low)
`KxLaunchFactory.receive()` accepts any transfer (needed for dev-buy refunds). Coin sent to it by mistake cannot be
recovered, because the factory has no owner. **Status:** acknowledged (no owner by design).

### L-2 · A dust-sized final buy can revert (Low)
In `quoteBuy`, when a buy below about 100 wei hits the last tokens, rounding could in theory make `nativeIn - netNeeded`
underflow and the call reverts (not reproduced in tests). Only that buyer's transaction fails; a normal-sized buy completes the curve. **Status:** acknowledged.

### I-1 · Only the migration pair is locked before migration
`KxLaunchToken` blocks transfers to its own V2 pair until `migrate()`. Holders can still create other pools elsewhere
before migration; prices there are not the curve's price. Same behaviour as comparable launchpads.

### I-2 · `Trade` event amounts differ by direction
On buy `nativeAmount` is the gross amount (fee included); on sell it is the net amount paid out. The `fee` field is
correct in both. Off-chain readers must account for this.

### I-3 · Standard ERC-20 `approve` race
Same as every plain ERC-20 (set the allowance to 0 before changing it).

### I-4 · Names and symbols are not filtered on-chain
Any name/symbol of 1–32 / 1–10 bytes is accepted. Impersonation is handled off-chain by the site's block list.

### I-5 · Slither reentrancy reports are not exploitable
Slither reports `reentrancy-eth`, `reentrancy-no-eth`, `reentrancy-balance` and `reentrancy-benign` on `_buy`, `sell`,
`lockPair` and `create`. Every state-changing curve function is `nonReentrant` (one shared lock), the token is our own
contract with no hooks or transfer fees, `lockPair` is factory-only and called once, and `create` only increments a
counter after its calls. `uninitialized-local` on `got` is intended (0 when there is no dev buy).

## Properties confirmed
- No owner, admin, pause, mint, blacklist, upgrade or withdraw function in any contract.
- Fee is a constant 1% (`FEE_BPS = 100`), sent straight to the fee wallet; the creator pays no platform fee.
- Total supply fixed at 1,000,000,000; 793.1M on the curve, 206.9M for the pool (unused part burned at migration).
- LP tokens are minted to `0x…dEaD` (burned). Donated WETH in the pair cannot block migration (tested).
- Anti-sniping: first 60 s at most 1% of supply per block and 10% in total; dev buy capped at 3%.
- Buys and sells have slippage limits; the last buy refunds the unused amount.

## Still to do before mainnet
- Re-run the Base/BNB fork tests and Slither on the M-1 fix (unit tests: 17/17 pass).
- Testnet deployment on each network, and Celo Sepolia (Celo's native coin is an ERC-20).
- Re-verify DEX factory / wrapped-coin addresses against official docs for: Polygon, Avalanche, Mantle, Robinhood,
  Sonic, Monad, Sei, Berachain, Scroll, Celo, Tron.
- Refresh `virtualNative` per network right before deploying.
