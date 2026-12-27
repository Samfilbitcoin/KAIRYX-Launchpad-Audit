# KAIRYX Launchpad — testnet runs

Full lifecycle on public testnets with the code on `main`: deploy factory → create token → buy → sell → buy to sell-out → migrate.
Testnet factories use a small `VIRTUAL_NATIVE` so a sell-out fits test funds; mainnet uses the values in `networks.json`.
Fee wallet = the real platform fee wallet of each chain. Deployer = a testnet-only wallet.

## BNB Smart Chain testnet (chainId 97) — PASSED 2026-12-20
- Factory `0x9001e58FA79C8C37FB00AecB0548936289daD34F` (PancakeSwap V2 testnet, WBNB `0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd`, VIRTUAL_NATIVE 0.01 tBNB)
- Token `0x97E2900a76b5C53e0fb5dB6D41C491edbF1144C3`, curve `0x6ab8c768CeCfdbED1CD35BB7fCC4ddFd2452c6b1`, pair `0x1d8Ab0610b158D11ca04A6Fc2E4b5427827163Ad`
- Gas: factory 2,642,441 · create 3,985,919 · buy 116,738 · sell 90,206 · migrate 293,236
- After migration: pool holds 204,817,151 tokens + 0.02805 tBNB; LP at `0x…dEaD` (only Uniswap's 1,000 units at `0x0`);
  fee wallet received 0.000629 tBNB (1% of each buy, sell and the migration); `pendingFee` 0; curve balance 0.
- Txs: create `0x2f3f3993…9e9369`, buy `0x948dcedc…72c941`, sell `0xfdf92ff3…0e5503`, sell-out `0xbb640784…500f4a`, migrate `0x0b2c7019…185303`

## TRON Nile — PASSED 2026-12-20
- Factory `TUQxRDxnLX7BqV6T7K7yhtZjBpwKNFw8CP` (SunSwap V2 Nile `THomLGMLhAjMecQf9FQjbZ8a1RtwsZLrGE`, WTRX `TYsbWxNnyTgsZaTFaue9hqpxkU3Fkco94a`, VIRTUAL_NATIVE 50 TRX)
- Token `TP4MQb5fBuYTxyTxGeU531TTMKnkfeCB64`, curve `TEt9bawz6eMdeDHi6Px1Ez27hPVWLitsRu`, pair `TBnotSy4jgBcU4bWFu1hR1FtGutfeAvPZ8`
- Energy: create 3,964,466 (396.4 TRX at 100 sun/energy) · buy 85,690 (8.9 TRX) · sell 69,699 (7.3 TRX)
- After migration: pool 204,817,151 tokens + 140.26 TRX; LP burned (all but SunSwap's 1,000 units); curve 0 TRX; `pendingFee` 0.
- Note: on TRON mainnet energy is also 100 sun, so creating a token costs the creator ≈ 396 TRX in burned energy unless they
  hold or rent energy. None of it goes to the platform. Cheaper creation would need minimal-proxy clones (code change).

## Not run yet
- Base Sepolia (deployer not funded yet).
- Solana devnet and TON testnet: need builds with the devnet/testnet DEX addresses. Both were tested locally against the real
  mainnet Raydium CPMM (LiteSVM, 8/8) and STON.fi v2 (sandbox fork, 3/3); see AUDIT-SOLANA.md and AUDIT-TON.md.
