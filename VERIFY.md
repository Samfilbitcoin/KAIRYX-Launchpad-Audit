# Verify the KAIRYX Launchpad contracts yourself

You don't have to trust us. Every claim in the review reports can be checked with free, open-source tools,
and every contract we deploy can be matched byte for byte with the source in this folder.

## 1. Get the exact source

```
git clone https://github.com/Samfilbitcoin/KAIRYX-Launchpad-Audit.git
cd KAIRYX-Launchpad-Audit
git log -1 --format=%H -- src        # commit that last changed the contracts
sha256sum src/*.sol                  # compare with the table below
```

| File | sha256 (as of 2026-12-26) |
|---|---|
| `src/KxBondingCurve.sol` | `7ee5c57388eab43d1e9c7e7ea9ddcd291c686d11cbf197a81550eae02c718fa0` |
| `src/KxLaunchFactory.sol` | `b2e150a7a099add0d1fa60280019e3a51f040f98cf0b3af9318f3120b142159d` |
| `src/KxLaunchToken.sol` | `2f9adc14dda8dca6edc1efbea2d0747a28f6cb8d718e6f31ed3f7d54905b2e38` |
| `src/interfaces.sol` | `bbc18162f0e43821c8555ec919e05540241ebed24ca60490a713540e21752e27` |

If a hash differs, the contracts changed after this file was written: read the newer commits first.

## 2. Run the tests (no network, about a minute)

Install Foundry (https://book.getfoundry.sh), then:

```
forge test -vv
```

Expected: all 17 local tests pass (the fork test also shows; it only does real work with the `FORK_*` variables below), including the fuzz tests, fee-wallet refusal, slippage, sell-out, migration, LP burn,
pair lock and donation attack. The settings are pinned in `foundry.toml` (solc 0.8.24, optimizer 200, via-IR, EVM paris).

Real-DEX fork test (optional, needs an RPC URL):

```
FORK_DEX=<v2 factory> FORK_WETH=<wrapped native> FORK_ROUTER=0x0000000000000000000000000000000000000000 FORK_VN=<virtual native in wei> \
forge test --evm-version cancun --match-contract KxForkTest --fork-url <rpc>
```

DEX factory and wrapped-native addresses for each network are in `networks.json`.

## 3. Run the static analysis

```
pip install slither-analyzer solc-select
solc-select install 0.8.24 && solc-select use 0.8.24
slither . --filter-paths "test|script" --exclude-informational
```

Every result it prints is listed and explained in `AUDIT-EVM.md` (section I-5).

## 4. Check what the contracts can NOT do

Search the source yourself:

```
grep -nE "owner|onlyOwner|pause|blacklist|mint\(|upgrade|selfdestruct|delegatecall" src/*.sol
```

There is no owner, admin, pause, blacklist, extra mint, upgrade or withdraw function. The fee is the constant
`FEE_BPS = 100` (1%) and the fee wallet is immutable.

## 5. Match a deployed contract with this source

Every factory we deploy is listed in `TESTNET.md` (testnets) and on kairyx.online (mainnet),
and is verified on Sourcify and the network's block explorer. To check one yourself:

```
forge verify-bytecode <factory address> KxLaunchFactory --rpc-url <rpc> \
  --constructor-args $(cast abi-encode "constructor(address,address,address,uint256)" <feeWallet> <dexFactory> <weth> <virtualNative>)
```

or open the address on https://sourcify.dev and confirm "Exact match". Tokens and curves created by the factory
are deployed from the same verified code, so checking the factory covers them.

## 6. Found a problem?

Open an issue on the repository or write to the contact address on kairyx.online.
