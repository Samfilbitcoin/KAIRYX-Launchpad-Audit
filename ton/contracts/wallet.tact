import "./messages";

const WALLET_MIN_STORAGE: Int = ton("0.01");
const WALLET_GAS: Int = ton("0.015");

// Standard TEP-74 jetton wallet. Only its owner can move or burn its balance.
contract KxTonWallet(owner: Address, master: Address, balance: Int as coins) {

    receive(msg: JettonTransfer) {
        require(sender() == self.owner, "not owner");
        require(msg.amount > 0 && msg.amount <= self.balance, "balance");
        let ctx = context();
        let fwdCount = msg.forwardTonAmount > 0 ? 2 : 1;
        require(ctx.value > msg.forwardTonAmount + fwdCount * ctx.readForwardFee() + 2 * WALLET_GAS + WALLET_MIN_STORAGE, "gas");
        self.balance -= msg.amount;
        let init = initOf KxTonWallet(msg.destination, self.master, 0);
        send(SendParameters{
            to: contractAddress(init),
            value: 0,
            mode: SendRemainingValue,
            bounce: true,
            body: JettonTransferInternal{
                queryId: msg.queryId,
                amount: msg.amount,
                sender: self.owner,
                responseDestination: msg.responseDestination,
                forwardTonAmount: msg.forwardTonAmount,
                forwardPayload: msg.forwardPayload,
            }.toCell(),
            code: init.code,
            data: init.data,
        });
    }

    receive(msg: JettonTransferInternal) {
        let s = sender();
        if (s != self.master) {
            require(s == contractAddress(initOf KxTonWallet(msg.sender, self.master, 0)), "bad sender");
        }
        self.balance += msg.amount;
        let ctx = context();
        if (msg.forwardTonAmount > 0) {
            send(SendParameters{
                to: self.owner,
                value: msg.forwardTonAmount,
                mode: SendPayGasSeparately,
                bounce: false,
                body: JettonNotification{ queryId: msg.queryId, amount: msg.amount, sender: msg.sender, forwardPayload: msg.forwardPayload }.toCell(),
            });
        }
        if (msg.responseDestination != null) {
            nativeReserve(WALLET_MIN_STORAGE, ReserveAtMost);
            send(SendParameters{
                to: msg.responseDestination!!,
                value: 0,
                mode: SendRemainingBalance | SendIgnoreErrors,
                bounce: false,
                body: JettonExcesses{ queryId: msg.queryId }.toCell(),
            });
        }
    }

    receive(msg: JettonBurn) {
        require(sender() == self.owner, "not owner");
        require(msg.amount > 0 && msg.amount <= self.balance, "balance");
        require(context().value > context().readForwardFee() + 2 * WALLET_GAS, "gas");
        self.balance -= msg.amount;
        send(SendParameters{
            to: self.master,
            value: 0,
            mode: SendRemainingValue,
            bounce: true,
            body: JettonBurnNotification{ queryId: msg.queryId, amount: msg.amount, sender: self.owner, responseDestination: msg.responseDestination }.toCell(),
        });
    }

    bounced(msg: bounced<JettonTransferInternal>) { self.balance += msg.amount; }
    bounced(msg: bounced<JettonBurnNotification>) { self.balance += msg.amount; }

    get fun get_wallet_data(): JettonWalletData {
        return JettonWalletData{ balance: self.balance, owner: self.owner, master: self.master, code: myCode() };
    }
}

struct JettonWalletData { balance: Int; owner: Address; master: Address; code: Cell; }
