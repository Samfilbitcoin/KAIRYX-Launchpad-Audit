import "./messages";
import "./wallet";
import "./config";

// KAIRYX Launchpad bonding curve on TON. The curve is also the jetton master.
// No owner, no admin, no withdraw. Fee is a fixed 1% on buy, sell and migration, paid to FEE_WALLET.
// Supply is capped at 1,000,000,000 (9 decimals): 793.1M are sold on the curve, up to 206.9M go to the STON.fi pool
// at migration, and whatever is not needed is never minted. LP tokens go to the zero address (burned).

const FEE_BPS: Int = 100;
const BPS: Int = 10000;
const CURVE_TOKENS: Int = 793_100_000_000_000_000;
const LP_TOKENS: Int = 206_900_000_000_000_000;
const VIRTUAL_TOKENS: Int = 1_073_000_000_000_000_000;
const STORAGE: Int = ton("0.05");
const MIN_BUY_GAS: Int = ton("0.12");
const MIN_SELL_GAS: Int = ton("0.1");
const MINT_VALUE: Int = ton("0.06");
const BURN_VALUE: Int = ton("0.05");
const MIGRATE_GAS: Int = ton("1");
const PROVIDE_LP: Int = 0x37c096df;    // STON.fi v2 provide_lp
const PTON_TON_TRANSFER: Int = 0x01f3835d; // pTON v2 ton_transfer
// anti-sniping: for the first 60 seconds the curve sells at most 1% of supply per second and 10% in total (all buyers together)
const SNIPE_WINDOW: Int = 60;
const WINDOW_MAX_PER_SEC: Int = 10_000_000_000_000_000;   // 1% of supply
const WINDOW_MAX_TOTAL: Int = 100_000_000_000_000_000;    // 10% of supply in the whole window
// migration: the LP minted must be at least 98% of what a fresh pool gives, or STON.fi refunds instead of
// adding liquidity at a price someone skewed in advance
const LP_TOLERANCE_BPS: Int = 9800;
const REFUND_ME: Int = 0x132b9a2c;     // STON.fi v2 LP account refund_me

contract KxTonCurve {
    creator: Address;
    nonce: Int as uint64;
    content: Cell;
    // every launch starts from the same state: the address (code + init data) proves it
    virtualNative: Int as coins = VIRTUAL_NATIVE;
    virtualToken: Int as coins = VIRTUAL_TOKENS;
    realNative: Int as coins = 0;
    curveLeft: Int as coins = CURVE_TOKENS;
    totalSupply: Int as coins = 0;
    complete: Bool = false;
    migrated: Bool = false;
    launchTime: Int as uint32;
    windowSec: Int as uint32 = 0;
    windowBought: Int as coins = 0;
    windowTotal: Int as coins = 0;
    // migration recovery: if STON.fi sends the liquidity back (or keeps it in our LP account, see Recover), the TON comes
    // back here, the pool tokens come back to the curve's own wallet, and Migrate can run again with the same amounts and no second fee.
    poolNative: Int as coins = 0;   // TON sent to the pool by the last migration
    poolTokens: Int as coins = 0;   // tokens sent to the pool by the last migration (minted once, never again)
    retry: Bool = false;            // true after a refund: the next Migrate sends the parked tokens from the curve's wallet

    init(creator: Address, nonce: Int, content: Cell) {
        self.creator = creator;
        self.nonce = nonce;
        self.content = content;
        self.launchTime = now();
    }

    // plain TON sent to the curve (e.g. the deploy message) is returned, minus the storage reserve
    receive() { self.keep(sender()); }

    receive(msg: Buy) {
        require(!self.complete, "closed");
        let ctx = context();
        require(msg.amount > 0 && ctx.value >= msg.amount + MIN_BUY_GAS, "value");
        let q = self.quoteBuy(msg.amount);
        let out = q.out;
        require(out > 0 && out >= msg.minOut, "slippage");
        if (now() < self.launchTime + SNIPE_WINDOW) {
            if (self.windowSec != now()) { self.windowSec = now(); self.windowBought = 0; }
            self.windowBought += out;
            self.windowTotal += out;
            require(self.windowBought <= WINDOW_MAX_PER_SEC && self.windowTotal <= WINDOW_MAX_TOTAL, "anti-snipe");
        }
        let net = q.used - q.fee;
        self.virtualNative += net;
        self.virtualToken -= out;
        self.realNative += net;
        self.curveLeft -= out;
        self.totalSupply += out;
        if (self.curveLeft == 0) { self.complete = true; }

        nativeReserve(self.realNative + STORAGE, ReserveExact);
        self.payFee(q.fee);
        // mint to the buyer; the refund (last buy) and unused gas come back as jetton excesses
        let init = initOf KxTonWallet(sender(), myAddress(), 0);
        send(SendParameters{
            to: contractAddress(init), value: 0, mode: SendRemainingBalance, bounce: false,
            body: JettonTransferInternal{ queryId: msg.queryId, amount: out, sender: myAddress(), responseDestination: sender(), forwardTonAmount: 0, forwardPayload: emptySlice() }.toCell(),
            code: init.code, data: init.data,
        });
    }

    // sell: the holder transfers jettons to the curve with forward payload OP_SELL + minOut
    receive(msg: JettonNotification) {
        require(sender() == self.myWallet(), "not my wallet");
        let p = msg.forwardPayload;
        let ok = false;
        let minOut = 0;
        if (p.bits() >= 1) {
            // TEP-74 Either: 0 = inline, 1 = ref
            if (p.loadBit()) { p = p.loadRef().beginParse(); }
            if (p.bits() >= 32 && p.loadUint(32) == OP_SELL) { minOut = p.loadCoins(); ok = true; }
        }
        let q = self.quoteSell(msg.amount);
        if (!ok || self.complete || q.out == 0 || q.out < minOut || context().value < MIN_SELL_GAS) {
            // give the tokens back
            self.sendFromMyWallet(msg.queryId, msg.amount, msg.sender, msg.sender, 0, emptySlice(), 0, SendRemainingValue);
            return;
        }
        let gross = q.out + q.fee;
        self.virtualNative -= gross;
        self.virtualToken += msg.amount;
        self.realNative -= gross;
        self.curveLeft += msg.amount;

        nativeReserve(self.realNative + STORAGE, ReserveExact);
        self.payFee(q.fee);
        // the sold tokens are burned from the curve's own wallet (supply goes down; they can be minted again later)
        send(SendParameters{ to: self.myWallet(), value: BURN_VALUE, mode: SendPayGasSeparately, bounce: true,
            body: JettonBurn{ queryId: msg.queryId, amount: msg.amount, responseDestination: null, customPayload: null }.toCell() });
        send(SendParameters{ to: msg.sender, value: 0, mode: SendRemainingBalance, bounce: false, body: "KAIRYX sell".asComment() });
    }

    receive(msg: JettonBurnNotification) {
        require(sender() == contractAddress(initOf KxTonWallet(msg.sender, myAddress(), 0)), "bad burn");
        self.totalSupply -= msg.amount;
        if (msg.responseDestination != null) {
            send(SendParameters{ to: msg.responseDestination!!, value: 0, mode: SendRemainingValue | SendIgnoreErrors, bounce: false, body: JettonExcesses{ queryId: msg.queryId }.toCell() });
        }
    }

    // anyone can migrate once the curve is sold out (and again after a refund, see Recover)
    receive(msg: Migrate) {
        require(self.complete && !self.migrated, "not ready");
        require(context().value >= MIGRATE_GAS, "gas");
        self.migrated = true;
        let toPool = 0;
        let tPool = 0;
        let again = self.retry;
        if (!again) {
            let nat = self.realNative;
            let fee = nat * FEE_BPS / BPS;
            toPool = nat - fee;
            tPool = toPool * self.virtualToken / self.virtualNative;
            if (tPool > LP_TOKENS) { tPool = LP_TOKENS; }
            self.totalSupply += tPool;
            self.poolTokens = tPool;
            nativeReserve(STORAGE, ReserveExact);
            self.payFee(fee);
        } else {
            // second try: the 1% was already paid, the tokens are already minted and sit in the curve's wallet
            toPool = self.realNative;
            tPool = self.poolTokens;
            self.retry = false;
            nativeReserve(STORAGE, ReserveExact);
        }
        self.realNative = 0;
        self.poolNative = toPool;
        let deadline = now() + 3600;
        let minLp = sqrt(toPool * tPool) * LP_TOLERANCE_BPS / BPS;
        let routerJettonWallet = contractAddress(initOf KxTonWallet(STONFI_ROUTER, myAddress(), 0));
        let lpPayload = beginCell().storeBit(true).storeRef(self.provideLp(STONFI_PTON_WALLET, deadline, sender(), minLp)).endCell().beginParse();
        // 1) the pool's tokens go to the router's wallet, with provide_lp
        if (!again) {
            let init = initOf KxTonWallet(STONFI_ROUTER, myAddress(), 0);
            send(SendParameters{
                to: routerJettonWallet, value: ton("0.3"), mode: SendPayGasSeparately, bounce: false,
                body: JettonTransferInternal{ queryId: msg.queryId, amount: tPool, sender: myAddress(), responseDestination: sender(), forwardTonAmount: ton("0.235"),
                    forwardPayload: lpPayload }.toCell(),
                code: init.code, data: init.data,
            });
        } else {
            send(SendParameters{ to: self.myWallet(), value: ton("0.3"), mode: SendPayGasSeparately, bounce: false,
                body: JettonTransfer{ queryId: msg.queryId, amount: tPool, destination: STONFI_ROUTER, responseDestination: sender(), customPayload: null,
                    forwardTonAmount: ton("0.235"), forwardPayload: lpPayload }.toCell() });
        }
        // 2) the TON side through the router's pTON wallet
        send(SendParameters{
            to: STONFI_PTON_WALLET, value: toPool + ton("0.31"), mode: SendPayGasSeparately, bounce: true,
            body: beginCell().storeUint(PTON_TON_TRANSFER, 32).storeUint(msg.queryId, 64).storeCoins(toPool).storeAddress(myAddress())
                .storeBit(true).storeRef(self.provideLp(routerJettonWallet, deadline, sender(), minLp)).endCell(),
        });
        send(SendParameters{ to: sender(), value: 0, mode: SendRemainingBalance | SendIgnoreErrors, bounce: false, body: "KAIRYX migrated".asComment() });
    }

    // anyone, but only after a failed migration (the pTON refund set retry): ask the curve's STON.fi LP account to
    // give back liquidity that was not added (min_lp_out not met). Never after a successful migration, so the
    // burned LP can never be asked back. lpAccount is the address STON.fi reports for (pool, this curve); a wrong
    // address only wastes the caller's gas.
    receive(msg: Recover) {
        require(self.retry && self.poolTokens > 0, "nothing to recover");
        require(context().value >= ton("0.6"), "gas");
        send(SendParameters{ to: msg.lpAccount, value: 0, mode: SendRemainingValue, bounce: true,
            body: beginCell().storeUint(REFUND_ME, 32).storeUint(msg.queryId, 64).storeMaybeRef(null).storeMaybeRef(null).endCell() });
    }

    // the TON side of a STON.fi refund: the router's pTON wallet pays it back with ton_transfer.
    // Only the exact amount the last migration sent re-opens the migration.
    receive(msg: PtonTonTransfer) {
        require(sender() == STONFI_PTON_WALLET, "not pTON");
        if (self.migrated && !self.retry && msg.tonAmount == self.poolNative && context().value >= msg.tonAmount) {
            self.realNative = msg.tonAmount;
            self.migrated = false;
            self.retry = true;
        }
    }

    receive(msg: ProvideWalletAddress) {
        require(context().value >= ton("0.0061"), "gas");
        let owner: Cell? = msg.includeAddress ? beginCell().storeAddress(msg.ownerAddress).endCell() : null;
        send(SendParameters{ to: sender(), value: 0, mode: SendRemainingValue, bounce: false,
            body: TakeWalletAddress{ queryId: msg.queryId, walletAddress: contractAddress(initOf KxTonWallet(msg.ownerAddress, myAddress(), 0)), ownerAddress: owner }.toCell() });
    }

    receive(msg: JettonExcesses) { } // gas left over from our own wallet operations stays in the curve's storage reserve

    // ---------------- internals ----------------

    fun keep(to: Address) {
        nativeReserve(self.realNative + STORAGE, ReserveExact);
        send(SendParameters{ to: to, value: 0, mode: SendRemainingBalance | SendIgnoreErrors, bounce: false });
    }

    fun payFee(fee: Int) {
        if (fee > 0) { send(SendParameters{ to: FEE_WALLET, value: fee, mode: SendPayGasSeparately, bounce: false, body: "KAIRYX fee".asComment() }); }
    }

    fun myWallet(): Address { return contractAddress(initOf KxTonWallet(myAddress(), myAddress(), 0)); }

    fun sendFromMyWallet(q: Int, amount: Int, to: Address, resp: Address, fwd: Int, payload: Slice, value: Int, mode: Int) {
        send(SendParameters{ to: self.myWallet(), value: value, mode: mode, bounce: false,
            body: JettonTransfer{ queryId: q, amount: amount, destination: to, responseDestination: resp, customPayload: null, forwardTonAmount: fwd, forwardPayload: beginCell().storeBit(false).endCell().beginParse() }.toCell() });
    }

    // refunds (if the pool ever rejects) come back to the curve; leftover gas goes to whoever paid for the migration
    fun provideLp(otherWallet: Address, deadline: Int, excess: Address, minLp: Int): Cell {
        return beginCell().storeUint(PROVIDE_LP, 32).storeAddress(otherWallet).storeAddress(myAddress()).storeAddress(excess).storeUint(deadline, 64)
            .storeRef(beginCell().storeCoins(minLp).storeAddress(newAddress(0, 0)).storeUint(1, 1).storeCoins(0).storeMaybeRef(null).endCell())
            .endCell();
    }

    fun ceilDiv(a: Int, b: Int): Int { return a == 0 ? 0 : (a - 1) / b + 1; }

    // ---------------- quotes (same math as the EVM curve) ----------------

    get fun quoteBuy(nativeIn: Int): BuyQuote {
        let fee = nativeIn * FEE_BPS / BPS;
        let net = nativeIn - fee;
        let out = self.virtualToken - (self.virtualNative * self.virtualToken) / (self.virtualNative + net);
        let used = nativeIn;
        let refund = 0;
        if (out >= self.curveLeft) {
            out = self.curveLeft;
            let netNeeded = self.ceilDiv(self.virtualNative * self.virtualToken, self.virtualToken - out) - self.virtualNative;
            fee = self.ceilDiv(netNeeded * FEE_BPS, BPS - FEE_BPS);
            used = netNeeded + fee;
            if (used > nativeIn) { used = nativeIn; fee = nativeIn - netNeeded; }
            refund = nativeIn - used;
        }
        return BuyQuote{ out: out, fee: fee, used: used, refund: refund };
    }

    get fun quoteSell(tokensIn: Int): SellQuote {
        let gross = self.virtualNative - (self.virtualNative * self.virtualToken) / (self.virtualToken + tokensIn);
        if (gross > self.realNative) { gross = self.realNative; }
        let fee = gross * FEE_BPS / BPS;
        return SellQuote{ out: gross - fee, fee: fee };
    }

    get fun curveState(): CurveState {
        return CurveState{ virtualNative: self.virtualNative, virtualToken: self.virtualToken, realNative: self.realNative, curveLeft: self.curveLeft,
            totalSupply: self.totalSupply, complete: self.complete, migrated: self.migrated, creator: self.creator, feeBps: FEE_BPS, feeWallet: FEE_WALLET };
    }

    get fun get_jetton_data(): JettonData {
        return JettonData{ totalSupply: self.totalSupply, mintable: !self.migrated, adminAddress: null, content: self.content, walletCode: codeOf KxTonWallet };
    }

    get fun get_wallet_address(owner: Address): Address { return contractAddress(initOf KxTonWallet(owner, myAddress(), 0)); }
}

struct BuyQuote { out: Int; fee: Int; used: Int; refund: Int; }
struct SellQuote { out: Int; fee: Int; }
struct CurveState { virtualNative: Int; virtualToken: Int; realNative: Int; curveLeft: Int; totalSupply: Int; complete: Bool; migrated: Bool; creator: Address; feeBps: Int; feeWallet: Address; }
struct JettonData { totalSupply: Int; mintable: Bool; adminAddress: Address?; content: Cell; walletCode: Cell; }
