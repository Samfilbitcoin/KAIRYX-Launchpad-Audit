import { Blockchain, SandboxContract, TreasuryContract } from '@ton/sandbox';
import { Address, beginCell, toNano, Cell } from '@ton/core';
import { KxTonCurve } from '../build/KxTonCurve_KxTonCurve';
import { KxTonWallet } from '../build/KxTonCurve_KxTonWallet';

const FEE = Address.parse('UQBhW9b2BNOb8mA-WqsYTB3tcVCAXUK0bR2CqKor5Bp29UdX');
const OP_SELL = 0x5e11a1e5;

describe('KAIRYX TON curve', () => {
    let bc: Blockchain, dev: SandboxContract<TreasuryContract>, bob: SandboxContract<TreasuryContract>, curve: SandboxContract<KxTonCurve>;
    const content = beginCell().storeUint(1, 8).storeStringTail('https://kairyx.online/meta/test.json').endCell();

    const walletOf = async (owner: Address) => bc.openContract(KxTonWallet.fromAddress(await curve.getGetWalletAddress(owner)));
    const bal = async (owner: Address) => { try { return (await (await walletOf(owner)).getGetWalletData()).balance } catch { return 0n } };
    const feeBal = async () => (await bc.getContract(FEE)).balance;

    beforeEach(async () => {
        bc = await Blockchain.create();
        dev = await bc.treasury('dev'); bob = await bc.treasury('bob');
        bc.now = 1_800_000_000;
        curve = bc.openContract(await KxTonCurve.fromInit(dev.address, 1n, content));
        const r = await curve.send(dev.getSender(), { value: toNano('0.1') }, null);
        expect(r.transactions).toHaveTransaction({ to: curve.address, deploy: true, success: true });
        bc.now += 61; // past the anti-snipe window
    });

    it('anti-snipe: in the first 60 s at most 1% of supply per second', async () => {
        const c2 = bc.openContract(await KxTonCurve.fromInit(dev.address, 2n, content));
        await c2.send(dev.getSender(), { value: toNano('0.1') }, null);
        let r = await c2.send(bob.getSender(), { value: toNano('100.2') }, { $$type: 'Buy', queryId: 1n, amount: toNano('100'), minOut: 0n });
        expect(r.transactions).toHaveTransaction({ to: c2.address, success: false });
        r = await c2.send(bob.getSender(), { value: toNano('10.2') }, { $$type: 'Buy', queryId: 2n, amount: toNano('10'), minOut: 0n });
        expect(r.transactions).toHaveTransaction({ to: c2.address, success: true });
        r = await c2.send(dev.getSender(), { value: toNano('15.2') }, { $$type: 'Buy', queryId: 3n, amount: toNano('15'), minOut: 0n });
        expect(r.transactions).toHaveTransaction({ to: c2.address, success: false }); // shared cap in the same second
        bc.now = bc.now! + 61;
        r = await c2.send(bob.getSender(), { value: toNano('100.2') }, { $$type: 'Buy', queryId: 4n, amount: toNano('100'), minOut: 0n });
        expect(r.transactions).toHaveTransaction({ to: c2.address, success: true });
    });

    it('anti-snipe: at most 10% of supply in the whole first minute', async () => {
        const c2 = bc.openContract(await KxTonCurve.fromInit(dev.address, 3n, content));
        await c2.send(dev.getSender(), { value: toNano('0.1') }, null);
        let ok = 0, failedAt = -1;
        for (let i = 0; i < 20; i++) {
            bc.now = bc.now! + 2;
            const r = await c2.send(bob.getSender(), { value: toNano('20.2') }, { $$type: 'Buy', queryId: BigInt(10 + i), amount: toNano('20'), minOut: 0n });
            if (r.transactions.some((t: any) => t.inMessage?.info.dest?.equals?.(c2.address) && t.description.computePhase?.success === false)) { failedAt = i; break; }
            ok++;
        }
        const s = await c2.getCurveState();
        expect(failedAt).toBeGreaterThan(0);
        expect(s.totalSupply).toBeLessThanOrEqual(100_000_000_000_000_000n);
        expect(s.totalSupply).toBeGreaterThan(80_000_000_000_000_000n);
    });

    it('creation is free: no fee is sent on deploy', async () => {
        expect(await feeBal()).toBe(0n);
        const s = await curve.getCurveState();
        expect(s.feeBps).toBe(100n); expect(s.realNative).toBe(0n); expect(s.totalSupply).toBe(0n);
    });

    it('buy pays exactly 1% and mints the quoted tokens', async () => {
        const amt = toNano('10');
        const q = await curve.getQuoteBuy(amt);
        const r = await curve.send(bob.getSender(), { value: amt + toNano('0.2') }, { $$type: 'Buy', queryId: 1n, amount: amt, minOut: q.out });
        expect(r.transactions).toHaveTransaction({ from: curve.address, to: FEE, value: (v) => v === q.fee });
        expect(q.fee).toBe(amt / 100n);
        expect(await bal(bob.address)).toBe(q.out);
        const s = await curve.getCurveState();
        expect(s.realNative).toBe(amt - q.fee);
        expect((await bc.getContract(curve.address)).balance).toBeGreaterThanOrEqual(s.realNative);
    });

    it('slippage on buy is refused', async () => {
        const amt = toNano('1');
        const q = await curve.getQuoteBuy(amt);
        const r = await curve.send(bob.getSender(), { value: amt + toNano('0.2') }, { $$type: 'Buy', queryId: 1n, amount: amt, minOut: q.out + 1n });
        expect(r.transactions).toHaveTransaction({ to: curve.address, success: false });
        expect(await bal(bob.address)).toBe(0n);
    });

    it('sell pays 1%, returns TON and burns the tokens', async () => {
        const amt = toNano('20');
        await curve.send(bob.getSender(), { value: amt + toNano('0.2') }, { $$type: 'Buy', queryId: 1n, amount: amt, minOut: 0n });
        const got = await bal(bob.address);
        const q = await curve.getQuoteSell(got);
        const w = await walletOf(bob.address);
        const fee0 = await feeBal();
        const r = await w.send(bob.getSender(), { value: toNano('0.3') }, { $$type: 'JettonTransfer', queryId: 2n, amount: got, destination: curve.address, responseDestination: bob.address, customPayload: null, forwardTonAmount: toNano('0.15'),
            forwardPayload: beginCell().storeBit(false).storeUint(OP_SELL, 32).storeCoins(q.out).endCell().beginParse() });
        expect(r.transactions).toHaveTransaction({ from: curve.address, to: FEE, value: (v) => v === q.fee });
        expect(r.transactions).toHaveTransaction({ from: curve.address, to: bob.address, value: (v) => v >= q.out });
        expect(await feeBal() - fee0).toBe(q.fee);
        expect(await bal(bob.address)).toBe(0n);
        const s = await curve.getCurveState();
        expect(s.totalSupply).toBe(0n);
        expect(s.realNative).toBeLessThanOrEqual(2n);
    });

    it('sell below minOut gives the tokens back', async () => {
        await curve.send(bob.getSender(), { value: toNano('5.2') }, { $$type: 'Buy', queryId: 1n, amount: toNano('5'), minOut: 0n });
        const got = await bal(bob.address);
        const w = await walletOf(bob.address);
        await w.send(bob.getSender(), { value: toNano('0.3') }, { $$type: 'JettonTransfer', queryId: 2n, amount: got, destination: curve.address, responseDestination: bob.address, customPayload: null, forwardTonAmount: toNano('0.15'),
            forwardPayload: beginCell().storeBit(false).storeUint(OP_SELL, 32).storeCoins(toNano('1000')).endCell().beginParse() });
        expect(await bal(bob.address)).toBe(got);
    });

    it('a fake wallet cannot trigger a sell', async () => {
        const r = await curve.send(bob.getSender(), { value: toNano('1') }, { $$type: 'JettonNotification', queryId: 1n, amount: toNano('1000000'), sender: bob.address,
            forwardPayload: beginCell().storeBit(false).storeUint(OP_SELL, 32).storeCoins(0).endCell().beginParse() });
        expect(r.transactions).toHaveTransaction({ to: curve.address, success: false });
    });

    it('nobody can migrate before the curve is sold out', async () => {
        const r = await curve.send(bob.getSender(), { value: toNano('2') }, { $$type: 'Migrate', queryId: 1n });
        expect(r.transactions).toHaveTransaction({ to: curve.address, success: false });
    });

    it('last buy takes what is left, refunds the rest and completes the curve', async () => {
        const big = toNano('100000');
        const q = await curve.getQuoteBuy(big);
        expect(q.refund).toBeGreaterThan(0n);
        const b0 = (await bc.getContract(bob.address)).balance;
        await curve.send(bob.getSender(), { value: big + toNano('0.3') }, { $$type: 'Buy', queryId: 1n, amount: big, minOut: 0n });
        const s = await curve.getCurveState();
        expect(s.complete).toBe(true); expect(s.curveLeft).toBe(0n);
        expect(await bal(bob.address)).toBe(793_100_000n * 10n ** 9n);
        const spent = b0 - (await bc.getContract(bob.address)).balance;
        expect(spent).toBeLessThan(q.used + toNano('0.3'));
        expect(spent).toBeGreaterThanOrEqual(q.used);
    });
});
