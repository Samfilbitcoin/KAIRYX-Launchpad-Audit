# KAIRYX Launchpad contracts (phase 1, EVM + TRON/TVM)

Public copy of the KAIRYX Launchpad smart contracts and their review reports, so any developer can check them.
Start with `VERIFY.md`. Reports: `AUDIT-EVM.md`, `AUDIT-SOLANA.md`, `AUDIT-TON.md`, `AUDIT-TRON.md`. Testnet runs: `TESTNET.md`.
Files named `src/*.js` below belong to the kairyx.online site code, not to this repository.

| Contract | What it does |
|---|---|
| `KxLaunchFactory` | One per network. `create(name, symbol, minDevTokens)` deploys a token + its curve. **Creation is free.** Optional dev buy = native sent with the call (normal 1% fee). No owner, every setting immutable. |
| `KxLaunchToken` | Fixed 1,000,000,000 supply, minted once to the curve. No owner, mint, tax, blacklist or pause. Sending to the DEX pair is blocked until migration, so nobody can seed the pool at a fake price. |
| `KxBondingCurve` | Constant-product curve on virtual reserves. `buy` / `sell` with slippage guards. **Fee = constant 1% (100 bps)** on every buy and sell, sent straight to `feeWallet` (immutable). When the 793.1M curve tokens sell out, **anyone** calls `migrate()`: 1% of the liquidity goes to `feeWallet`, the rest + matching tokens go into the V2 pair, LP tokens are minted to `0x…dEaD` (burned), unused tokens are burned. |

Supply split: 793,100,000 on the curve, 206,900,000 for the pool. Virtual token reserve 1,073,000,000.
`VIRTUAL_NATIVE` (per network, set at deploy) decides the starting price; the curve sells out when about
2.83 × `VIRTUAL_NATIVE` of native coin has come in.

## Tests (local, no network)
```
forge test        # 17 local tests incl. 2 fuzz tests, plus 1 real-DEX fork test (KxFork.t.sol): fees, slippage, refund, sell-out, migration, LP burn, pair lock, donation attack
```

## Deploy (testnet first)
`script/Deploy.s.sol` needs `FEE_WALLET` (the network's official fee wallet from `src/launchtools.js`),
`DEX_FACTORY` and `WETH` (wrapped native) of the network's Uniswap-V2-style DEX, and `VIRTUAL_NATIVE`.
Check every DEX address on the network's official docs before deploying. After deploying, put the factory
address in `src/launchpad-chains.js` → `FACTORIES` so the site turns the curve option on for that network.

**Do not deploy on mainnet before an external security review of these contracts.**

## Other networks
- Solana (Raydium CPMM) and TON (STON.fi) have their own programs: `solana/` and `ton/` (sections below). After deploying,
  put the program id / code hash in `src/launchpad-chains.js` → `CURVE_PROGRAMS`.
- TRON: same Solidity, compiled with TronBox for TVM, migrating to SunSwap V2 (WTRX). Needs a TVM test run before use.

## Networks and real-DEX tests
`networks.json` holds the V2 factory and wrapped-native address for every EVM network (and Tron), checked on-chain
2026-11-26 (`router.factory()`, `router.WETH()`), from the DEX's official docs.

Full lifecycle against the real DEX on a fork (create free → 1% buy → sell-out → migrate with 1% fee → LP burned → DEX swap):

    FORK_DEX=<factory> FORK_WETH=<wrapped> FORK_ROUTER=<router or 0x0> \
    forge test --evm-version cancun --match-contract KxForkTest --fork-url <mainnet rpc>

Notes:
- The pair is created right after the token is deployed (`lockPair`, once, by the factory), because some V2 forks
  (SpookySwap on Sonic) read the token inside `createPair`.
- Celo has no wrapped coin: CELO is itself an ERC-20, so migration sends it as a token transfer. Foundry cannot run
  Celo's transfer precompile on a fork, so Celo must be checked on Celo Sepolia before mainnet.
- `--evm-version cancun` is only for fork tests (some wrapped-native contracts use newer opcodes). Deploy build stays `paris`.

## Anti-sniping (all chains, fixed in code)
- First 60 seconds after launch: the curve sells at most **1% of supply per block** (per second on TON, per slot on Solana)
  and **10% of supply in total**, all buyers together. A buy over the limit is refused (only gas is spent). After 60 seconds there is no limit.
- EVM: the creator's optional dev buy is capped at **3% of supply** (`DevBuyTooBig`). TON and Solana have no dev buy at creation.
- Selling is never limited.
- TON migration: `min_lp_out` is 98% of what a fresh pool mints (`sqrt(ton × tokens)`), so STON.fi refunds instead of adding
  liquidity at a price someone skewed in advance. If STON.fi sends the liquidity back (min_lp_out, an expired deadline, a locked
  pool), the TON returns through the router's pTON wallet (`ton_transfer`, only the exact amount the migration sent is accepted)
  and the tokens return to the curve's own wallet: the curve re-opens `Migrate`, which then sends the same TON and the parked
  tokens again, with no second 1% fee and nothing minted twice. If STON.fi parks the liquidity in the curve's LP account
  instead, after that refund anyone sends `Recover{queryId, lpAccount}` (0.6 TON gas) and the curve asks the LP account for it back (`refund_me`); Recover is refused in every other state, including after a successful migration.
- Solana migration: Raydium CPMM `initialize` creates a new pool at our own price, so there is no slippage at migration.
  If someone creates that pool first (to block the migration or to set a bad price), the migration joins it instead: it
  trades the pool back to the curve's price with the curve's own funds (`swap_base_input`; the curve gains whatever the bad
  price offered), refuses to go on unless the price is then within 2% of the curve's, and deposits (`deposit`). Its LP is
  then kept in the curve's own vault account, which no instruction of the program can move (burning it in a shared pool
  would hand the curve's share to the pool's other LP holders). SOL the deposit could not pair (only the gain from a badly
  priced pool) goes to the caller, like the unused reserve. The caller may pick any of the six Raydium configs with the same
  0.25% fee (index 0, 8, 9, 11, 20, 24), so a pool that cannot be fixed (for example one whose trading is locked for years)
  only means using another config. Pool creation one second before the migration is refused by Raydium until it opens; retry.

## Tron
`tron/` builds the same sources for TVM with tron-solc 0.8.24 (`cd tron && npm i && npm run build`), and deploys
with `npx tronbox migrate --network nile` (env: PRIVATE_KEY_NILE, FEE_WALLET, DEX_FACTORY, WTRX, VIRTUAL_NATIVE).

## TON (Tact)
`ton/` is the TON curve: `KxTonCurve` is the jetton master and the bonding curve, `KxTonWallet` is a standard TEP-74 wallet.
Same model: free creation, fixed 1% on buy, sell and migration to FEE_WALLET, no owner, no admin, no withdraw.
Every launch starts from the same state (only creator, nonce and metadata are init data), so the code hash proves a genuine curve:
- KxTonCurve code hash `ca2652d2151210b13050444e21766464eaad3e103a17b68e176093610b35708f`
- KxTonWallet code hash `bf183bcf98210085912c5de72c42054bff4ac686a11a74381d23a9a8d519521c`

Buy: send `Buy{amount, minOut}` with amount + 0.12 TON gas. Sell: transfer the jettons to the curve with forward payload
`OP_SELL (0x5e11a1e5) + minOut`; below minOut the tokens come back. Migration (anyone, once sold out, 1 TON gas): mints the pool
tokens to the STON.fi v2.2 router and sends the TON through its pTON wallet with provide_lp; LP goes to the zero address.

    cd ton && npm i && npm run build && npx jest                 # 10 local tests
    MIGRATE_FORK=1 npx jest migrate                              # migration against the real STON.fi contracts (mainnet state)

Network constants (fee wallet, router, pTON wallet, VIRTUAL_NATIVE) are in `ton/contracts/config.tact`; a testnet build needs its own values.

## Solana (native program, pinocchio)
`solana/` is the Solana curve. Same model: free creation (the creator pays only rent and the Metaplex cost), fixed 1% on buy,
sell and migration to `4HxrxgohJNxt97quiwRDVmJV5ra4w9Ruu5QaX7WGcJVN`, no owner or admin, mint authority revoked at creation,
no freeze authority, immutable metadata. Supply 1,000,000,000 (6 decimals): 793.1M on the curve, up to 206.9M to the pool,
the rest burned. Virtual SOL 30 (about 85 SOL raised at sell-out). Migration (anyone) creates a Raydium CPMM pool
(any 0.25% config; index 0 by default), burns all LP, and pays what is left of the 0.25 SOL reserve (Raydium's 0.15 SOL pool fee
+ rent) to the caller. If the pool already exists it joins it at the curve's price and locks its LP instead (see Security).
The migrate accounts end with the Token-2022 program (Raydium's `deposit` asks for it). The program must be deployed
immutable (no upgrade authority), as the locked LP relies on it.

Instructions: 0 Create(name, symbol, uri) · 1 Buy(sol_in, min_out) · 2 Sell(tokens_in, min_out) · 3 Migrate.
PDAs per mint: `curve`, `sol` (system-owned SOL vault), `tok` (token vault), `wsol`.

    cd solana
    cargo build --release --target sbpf-solana-solana      # Anza platform-tools (v1.58)
    npm i && npm run fixtures                              # real Raydium CPMM + Metaplex programs and Raydium accounts from mainnet
    KX_SO=target/sbpf-solana-solana/release/kx_sol_curve.so npm test

Before go-live: fund the Solana fee wallet with at least 0.001 SOL. Today it does not exist on-chain, and fees below the rent
minimum (about 0.00089 SOL) sent to a missing account fail, which would block small trades.
