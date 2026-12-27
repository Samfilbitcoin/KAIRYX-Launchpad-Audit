// Network config baked into the code (so the code hash proves a genuine KAIRYX curve). Mainnet values.
// STON.fi v2.2 ConstantProduct router (pool creation enabled) and its pTON v2.1 wallet, from https://api.ston.fi/v1/routers
const FEE_WALLET: Address = address("UQBhW9b2BNOb8mA-WqsYTB3tcVCAXUK0bR2CqKor5Bp29UdX");
const STONFI_ROUTER: Address = address("EQAiv3IuxYA6ZGEunOgZSTuMBzbpjwRbWw09-WsE-iqKKMrK");
const STONFI_PTON_WALLET: Address = address("EQAgXtyQlqVF2V3F4mKlbvYzUijlGjUmJbPWkWuiFNdpzWL_");
const VIRTUAL_NATIVE: Int = ton("2200"); // starting virtual TON reserve (sets the start price and the migration target)
