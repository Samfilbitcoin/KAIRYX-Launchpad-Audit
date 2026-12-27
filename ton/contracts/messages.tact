// TEP-74 jetton messages
message(0x0f8a7ea5) JettonTransfer {
    queryId: Int as uint64;
    amount: Int as coins;
    destination: Address;
    responseDestination: Address?;
    customPayload: Cell?;
    forwardTonAmount: Int as coins;
    forwardPayload: Slice as remaining;
}
message(0x178d4519) JettonTransferInternal {
    queryId: Int as uint64;
    amount: Int as coins;
    sender: Address;
    responseDestination: Address?;
    forwardTonAmount: Int as coins;
    forwardPayload: Slice as remaining;
}
message(0x7362d09c) JettonNotification {
    queryId: Int as uint64;
    amount: Int as coins;
    sender: Address;
    forwardPayload: Slice as remaining;
}
message(0xd53276db) JettonExcesses { queryId: Int as uint64; }
message(0x595f07bc) JettonBurn {
    queryId: Int as uint64;
    amount: Int as coins;
    responseDestination: Address?;
    customPayload: Cell?;
}
message(0x7bdd97de) JettonBurnNotification {
    queryId: Int as uint64;
    amount: Int as coins;
    sender: Address;
    responseDestination: Address?;
}
message(0x2c76b973) ProvideWalletAddress { queryId: Int as uint64; ownerAddress: Address; includeAddress: Bool; }
message(0xd1735400) TakeWalletAddress { queryId: Int as uint64; walletAddress: Address; ownerAddress: Cell?; }

// KAIRYX curve messages
message(0x4b55f0e1) Buy { queryId: Int as uint64; amount: Int as coins; minOut: Int as coins; }
message(0x2d0f3a81) Migrate { queryId: Int as uint64; }
const OP_SELL: Int = 0x5e11a1e5; // forward payload of a jetton transfer to the curve: op(32) + minOut(coins)
message(0x5d1c3f2e) Recover { queryId: Int as uint64; lpAccount: Address; }
// STON.fi pTON v2 ton_transfer (what the router's pTON wallet sends when it pays TON out)
message(0x01f3835d) PtonTonTransfer { queryId: Int as uint64; tonAmount: Int as coins; refundAddress: Address; payload: Slice as remaining; }
