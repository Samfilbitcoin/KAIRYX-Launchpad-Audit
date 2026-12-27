/* TRON (TVM) build of the same KAIRYX Launchpad contracts. Compiled with tron-solc 0.8.24 (viaIR, paris).
   Source of truth stays in ../src; `npm run sync` copies it here before compiling.
   Nile testnet first; mainnet only after an external security review.
     PRIVATE_KEY_NILE=… FEE_WALLET=T… DEX_FACTORY=T… WTRX=T… VIRTUAL_NATIVE=<sun> npx tronbox migrate --network nile */
module.exports = {
  networks: {
    nile: { privateKey: process.env.PRIVATE_KEY_NILE, userFeePercentage: 100, feeLimit: 5000 * 1e6, fullHost: "https://nile.trongrid.io", network_id: "3" },
    mainnet: { privateKey: process.env.PRIVATE_KEY_MAINNET, userFeePercentage: 100, feeLimit: 5000 * 1e6, fullHost: "https://api.trongrid.io", network_id: "1" }
  },
  compilers: { solc: { version: "0.8.24", settings: { optimizer: { enabled: true, runs: 200 }, viaIR: true, evmVersion: "paris" } } }
};
