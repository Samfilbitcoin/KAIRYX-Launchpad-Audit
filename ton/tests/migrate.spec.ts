import { Blockchain, RemoteBlockchainStorage, internal } from '@ton/sandbox';
import { Cell } from '@ton/core';

// mainnet account state from toncenter (code + data + balance), fetched on first touch
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function tc(method: string, q: string) {
    for (let i = 0; i < 8; i++) {
        const r = await fetch(`https://toncenter.com/api/v2/${method}?${q}`);
        if (r.status === 429) { await sleep(1200); continue; }
        const j: any = await r.json(); if (j.ok) return j.result; await sleep(1200);
    }
    throw new Error('toncenter ' + method);
}
// library cells (STON.fi code is published as libraries): collected here and loaded into the sandbox
const libs = new Map<string, Cell>();
async function noteLibs(c: Cell) {
    const walk = async (x: Cell) => {
        if (x.isExotic && x.type === 2) {
            const h = x.bits.toString().slice(2).toLowerCase();
            if (!libs.has(h)) { const j: any = await (await fetch('https://tonapi.io/v2/blockchain/libraries/' + h)).json(); const lc = Cell.fromBoc(Buffer.from(j.boc, 'hex'))[0]; libs.set(h, lc); await walk(lc); }
        }
        for (const r of x.refs) await walk(r);
    };
    await walk(c);
}
const toncenterRemote = {
    getLastBlockSeqno: async () => (await tc('getMasterchainInfo', '')).last.seqno,
    getAccount: async (_seqno: number, address: Address) => {
        await sleep(1100);
        const a = await tc('getAddressInformation', 'address=' + address.toString());
        const active = a.state === 'active' && a.code;
        if (active) { await noteLibs(Cell.fromBase64(a.code)); if (a.data) await noteLibs(Cell.fromBase64(a.data)); }
        return {
            state: active ? { type: 'active', state: { code: Cell.fromBase64(a.code), data: a.data ? Cell.fromBase64(a.data) : undefined } } : { type: 'uninit' },
            balance: BigInt(a.balance),
            lastTransaction: a.last_transaction_id && a.last_transaction_id.lt !== '0' ? { lt: BigInt(a.last_transaction_id.lt), hash: Buffer.from(a.last_transaction_id.hash, 'base64') } : undefined,
        } as any;
    },
};
import { Address, beginCell, toNano, Dictionary } from '@ton/core';
import { KxTonCurve } from '../build/KxTonCurve_KxTonCurve';
import { KxTonWallet } from '../build/KxTonCurve_KxTonWallet';

// Full migration against the REAL STON.fi v2 router + pTON, read from TON mainnet state (run: MIGRATE_FORK=1 npx jest migrate)
const FEE = Address.parse('UQBhW9b2BNOb8mA-WqsYTB3tcVCAXUK0bR2CqKor5Bp29UdX');
const ROUTER = Address.parse('EQAiv3IuxYA6ZGEunOgZSTuMBzbpjwRbWw09-WsE-iqKKMrK');
const run = process.env.MIGRATE_FORK ? it : it.skip;

describe('KAIRYX TON curve migration (mainnet fork)', () => {
    run('sold-out curve migrates to STON.fi, takes 1%, LP goes to the zero address', async () => {
        const bc = await Blockchain.create({ storage: new RemoteBlockchainStorage(toncenterRemote as any) });
        // preload STON.fi accounts so their libraries are known, then publish them to the sandbox
        for (const a of ['EQAiv3IuxYA6ZGEunOgZSTuMBzbpjwRbWw09-WsE-iqKKMrK', 'EQAgXtyQlqVF2V3F4mKlbvYzUijlGjUmJbPWkWuiFNdpzWL_', 'EQBnGWMCf3-FZZq1W4IWcWiGAc3PHuZ0_H-7sad2oY00o83S']) await bc.getContract(Address.parse(a));
        const setLibs = () => { const d = Dictionary.empty(Dictionary.Keys.BigUint(256), Dictionary.Values.Cell()); for (const [h, c] of libs) d.set(BigInt('0x' + h), c); bc.libs = beginCell().storeDictDirect(d).endCell(); };
        setLibs();
        const dev = await bc.treasury('dev'); const bob = await bc.treasury('bob', { balance: toNano('1000000') }); const anyone = await bc.treasury('anyone');
        const curve = bc.openContract(await KxTonCurve.fromInit(dev.address, 7n, beginCell().storeUint(1, 8).storeStringTail('https://kairyx.online/m.json').endCell()));
        bc.now = Math.floor(Date.now() / 1000);
        await curve.send(dev.getSender(), { value: toNano('0.1') }, null);
        bc.now += 61; // past the anti-snipe window
        await curve.send(bob.getSender(), { value: toNano('100000.3') }, { $$type: 'Buy', queryId: 1n, amount: toNano('100000'), minOut: 0n });
        const s0 = await curve.getCurveState();
        expect(s0.complete).toBe(true);
                let r = await curve.send(anyone.getSender(), { value: toNano('1.5') }, { $$type: 'Migrate', queryId: 9n });
        setLibs(); // libraries of contracts first touched during the run (e.g. the new pool)
        const failed = r.transactions.filter((t: any) => t.description.type === 'generic' && ((t.description.computePhase.type === 'vm' && !t.description.computePhase.success) || (t.description.actionPhase && !t.description.actionPhase.success)));
        for (const t of failed) console.log('FAILED tx at', t.inMessage?.info.dest?.toString(), (t.description as any).computePhase?.exitCode, (t.description as any).actionPhase?.resultCode);
        expect(r.transactions).toHaveTransaction({ from: curve.address, to: FEE, value: (v) => v === s0.realNative / 100n });
        const s1 = await curve.getCurveState();
        expect(s1.migrated).toBe(true); expect(s1.realNative).toBe(0n);
        // the router received the jettons and the pTON, and a pool was created / LP minted
        const msgs = r.transactions.map((t: any) => t.inMessage?.info.dest?.toString()).filter(Boolean);
        console.log('tx count', r.transactions.length, 'failed', failed.length);
        expect(r.transactions).toHaveTransaction({ to: ROUTER, success: true });
        expect(failed.length).toBe(0);
        // a pool reported LP mint: an internal message carrying jetton internal transfer op to an LP wallet owned by the zero address
        const lpMint = r.transactions.find((t: any) => t.inMessage?.body && t.inMessage.body.beginParse().remainingBits >= 32 && t.inMessage.body.beginParse().loadUint(32) === 0x178d4519 && t.inMessage.info.src && !t.inMessage.info.src.equals(curve.address));
        expect(lpMint).toBeTruthy();
        const lpWallet = (lpMint as any).inMessage.info.dest as Address;
        const wd = await bc.runGetMethod(lpWallet, 'get_wallet_data');
        const lpBal = wd.stackReader.readBigNumber(); const lpOwner = wd.stackReader.readAddress();
        console.log('LP wallet', lpWallet.toString(), 'owner', lpOwner.toRawString(), 'LP', lpBal.toString());
        expect(lpOwner.toRawString()).toBe('0:' + '0'.repeat(64)); // LP held by the zero address = burned
        expect(lpBal).toBeGreaterThan(0n);
        // nothing left behind in the curve except its storage reserve
        expect((await bc.getContract(curve.address)).balance).toBeLessThan(toNano('0.2'));
        console.log('pool tx ok, msgs:', msgs.length);
    });
});

describe('KAIRYX TON curve migration recovery (mainnet fork)', () => {
    run('STON.fi refuses the liquidity: it comes back, Migrate runs again with no second fee, nothing is stuck', async () => {
        const bc = await Blockchain.create({ storage: new RemoteBlockchainStorage(toncenterRemote as any) });
        for (const a of ['EQAiv3IuxYA6ZGEunOgZSTuMBzbpjwRbWw09-WsE-iqKKMrK', 'EQAgXtyQlqVF2V3F4mKlbvYzUijlGjUmJbPWkWuiFNdpzWL_', 'EQBnGWMCf3-FZZq1W4IWcWiGAc3PHuZ0_H-7sad2oY00o83S']) await bc.getContract(Address.parse(a));
        const setLibs = () => { const d = Dictionary.empty(Dictionary.Keys.BigUint(256), Dictionary.Values.Cell()); for (const [h, c] of libs) d.set(BigInt('0x' + h), c); bc.libs = beginCell().storeDictDirect(d).endCell(); };
        setLibs();
        const dev = await bc.treasury('dev'); const bob = await bc.treasury('bob', { balance: toNano('1000000') }); const anyone = await bc.treasury('anyone');
        const curve = bc.openContract(await KxTonCurve.fromInit(dev.address, 8n, beginCell().storeUint(1, 8).storeStringTail('https://kairyx.online/m.json').endCell()));
        bc.now = Math.floor(Date.now() / 1000);
        await curve.send(dev.getSender(), { value: toNano('0.1') }, null);
        bc.now += 61;
        await curve.send(bob.getSender(), { value: toNano('100000.3') }, { $$type: 'Buy', queryId: 4n, amount: toNano('100000'), minOut: 0n });
        const s0 = await curve.getCurveState();
        expect(s0.complete).toBe(true);
        // case 1: the migration's messages reach STON.fi after its deadline (e.g. a congested network): STON.fi sends everything back
        const msg = internal({ from: anyone.address, to: curve.address, value: toNano('1.5'), body: beginCell().storeUint(0x2d0f3a81, 32).storeUint(9n, 64).endCell() });
        const txs: any[] = [];
        for await (const tx of await bc.sendMessageIter(msg)) { txs.push(tx); if (txs.length === 1) bc.now = bc.now! + 4000; }
        setLibs();
        const curveWallet = bc.openContract(KxTonWallet.fromAddress(await curve.getGetWalletAddress(curve.address)));
        const s1 = await curve.getCurveState();
        const toPool = s0.realNative - s0.realNative / 100n;
        expect(txs).toHaveTransaction({ from: curve.address, to: FEE, value: (v) => v === s0.realNative / 100n });
        expect(s1.migrated).toBe(false);                 // open again
        expect(s1.realNative).toBe(toPool);              // the TON is back, minus the 1% already paid
        expect((await curveWallet.getGetWalletData()).balance).toBeGreaterThan(0n); // the pool tokens are back in the curve's wallet
        const supply1 = (await curve.getGetJettonData()).totalSupply;
        // a fake ton_transfer (not from the router's pTON wallet) changes nothing
        let r = await bc.sendMessage(internal({ from: anyone.address, to: curve.address, value: toNano('1'), body: beginCell().storeUint(0x01f3835d, 32).storeUint(1, 64).storeCoins(toNano('1')).storeAddress(anyone.address).endCell() }));
        expect(r.transactions).toHaveTransaction({ to: curve.address, success: false });
        // case 2: the retry (tokens from the curve's wallet) is sent back too: still no second 1%, still nothing stuck
        const m2 = internal({ from: anyone.address, to: curve.address, value: toNano('1.5'), body: beginCell().storeUint(0x2d0f3a81, 32).storeUint(10n, 64).endCell() });
        const t2: any[] = [];
        for await (const tx of await bc.sendMessageIter(m2)) { t2.push(tx); if (t2.length === 1) bc.now = bc.now! + 4000; }
        setLibs();
        expect(t2).not.toHaveTransaction({ from: curve.address, to: FEE });
        const s2 = await curve.getCurveState();
        expect(s2.migrated).toBe(false); expect(s2.realNative).toBe(toPool);
        // case 3: a normal migration now: no fee again, the parked tokens leave the wallet, LP goes to the zero address
        bc.now = bc.now! + 10;
        r = await curve.send(anyone.getSender(), { value: toNano('1.5') }, { $$type: 'Migrate', queryId: 12n });
        setLibs();
        expect(r.transactions).not.toHaveTransaction({ from: curve.address, to: FEE });
        const s3 = await curve.getCurveState();
        expect(s3.migrated).toBe(true); expect(s3.realNative).toBe(0n);
        expect((await curveWallet.getGetWalletData()).balance).toBe(0n);
        expect((await curve.getGetJettonData()).totalSupply).toBe(supply1); // nothing minted twice
        const lpMint = (r.transactions as any[]).find(t => t.inMessage?.body && t.inMessage.body.beginParse().remainingBits >= 32 && t.inMessage.body.beginParse().loadUint(32) === 0x178d4519 && t.inMessage.info.src && t.inMessage.info.src.toString() !== ROUTER.toString() && !t.inMessage.info.src.equals(curve.address) && !t.inMessage.info.src.equals(curveWallet.address));
        expect(lpMint).toBeTruthy();
        const wd = (await bc.runGetMethod(lpMint.inMessage.info.dest, 'get_wallet_data')).stackReader;
        const lpBal = wd.readBigNumber(); expect(wd.readAddress().toRawString()).toBe('0:' + '0'.repeat(64)); expect(lpBal).toBeGreaterThan(0n);
        expect((await bc.getContract(curve.address)).balance).toBeLessThan(toNano('0.2'));
        // Recover is refused after a successful migration (only a failed one, retry=true, may ask the LP account back)
        r = await curve.send(anyone.getSender(), { value: toNano('1') }, { $$type: 'Recover', queryId: 13n, lpAccount: anyone.address });
        expect(r.transactions).toHaveTransaction({ to: curve.address, success: false });
        expect((await curve.getCurveState()).migrated).toBe(true);
    });
});

// TM-1: someone creates the STON.fi pool first, 1.5% off the curve price, with tokens bought cheaply on the curve
describe('KAIRYX TON curve migration with a pre-made pool (mainnet fork)', () => {
    run('pool made first 1.5% off the price: our liquidity is added, LP burned, and the pool creator gains nothing', async () => {
        const bc = await Blockchain.create({ storage: new RemoteBlockchainStorage(toncenterRemote as any) });
        const PTON = Address.parse('EQAgXtyQlqVF2V3F4mKlbvYzUijlGjUmJbPWkWuiFNdpzWL_');
        for (const a of [ROUTER.toString(), PTON.toString(), 'EQBnGWMCf3-FZZq1W4IWcWiGAc3PHuZ0_H-7sad2oY00o83S']) await bc.getContract(Address.parse(a));
        const setLibs = () => { const d = Dictionary.empty(Dictionary.Keys.BigUint(256), Dictionary.Values.Cell()); for (const [h, c] of libs) d.set(BigInt('0x' + h), c); bc.libs = beginCell().storeDictDirect(d).endCell(); };
        setLibs();
        const dev = await bc.treasury('dev'); const bob = await bc.treasury('bob', { balance: toNano('1000000') });
        const evil = await bc.treasury('evil', { balance: toNano('10000') }); const anyone = await bc.treasury('anyone');
        const curve = bc.openContract(await KxTonCurve.fromInit(dev.address, 11n, beginCell().storeUint(1, 8).storeStringTail('https://kairyx.online/m.json').endCell()));
        bc.now = Math.floor(Date.now() / 1000);
        await curve.send(dev.getSender(), { value: toNano('0.1') }, null);
        bc.now += 61;
        await curve.send(evil.getSender(), { value: toNano('50.3') }, { $$type: 'Buy', queryId: 1n, amount: toNano('50'), minOut: 0n });
        await curve.send(bob.getSender(), { value: toNano('100000.3') }, { $$type: 'Buy', queryId: 2n, amount: toNano('100000'), minOut: 0n });
        const s0 = await curve.getCurveState(); expect(s0.complete).toBe(true);
        const evilWallet = bc.openContract(KxTonWallet.fromAddress(await curve.getGetWalletAddress(evil.address)));
        const tk = (await evilWallet.getGetWalletData()).balance;
        const lam = tk * s0.virtualNative / s0.virtualToken * 1015n / 1000n; // 1.5% dearer than the curve
        const routerJw = await curve.getGetWalletAddress(ROUTER);
        const deadline = bc.now + 3600;
        const plp = (other: Address) => beginCell().storeUint(0x37c096df, 32).storeAddress(other).storeAddress(evil.address).storeAddress(evil.address).storeUint(deadline, 64)
            .storeRef(beginCell().storeCoins(1n).storeAddress(evil.address).storeUint(1, 1).storeCoins(0n).storeMaybeRef(null).endCell()).endCell();
        await evilWallet.send(evil.getSender(), { value: toNano('0.6') }, { $$type: 'JettonTransfer', queryId: 3n, amount: tk, destination: ROUTER, responseDestination: evil.address,
            customPayload: null, forwardTonAmount: toNano('0.3'), forwardPayload: beginCell().storeBit(true).storeRef(plp(PTON)).endCell().beginParse() });
        setLibs();
        const e2 = await evil.send({ to: PTON, value: lam + toNano('0.4'), body: beginCell().storeUint(0x01f3835d, 32).storeUint(4n, 64).storeCoins(lam).storeAddress(evil.address)
            .storeBit(true).storeRef(plp(routerJw)).endCell() });
        setLibs();
        const isMint = (t: any) => t.inMessage?.body && t.inMessage.body.beginParse().remainingBits >= 32 && t.inMessage.body.beginParse().loadUint(32) === 0x178d4519;
        const evilMint = (e2.transactions as any[]).find(t => isMint(t) && t.inMessage.info.src && !t.inMessage.info.src.equals(curve.address));
        expect(evilMint).toBeTruthy(); // the pool exists before the migration
        const pool = evilMint.inMessage.info.src as Address;
        bc.now += 5;
        const r = await curve.send(anyone.getSender(), { value: toNano('1.5') }, { $$type: 'Migrate', queryId: 9n });
        setLibs();
        expect(r.transactions).toHaveTransaction({ from: curve.address, to: FEE, value: (v) => v === s0.realNative / 100n });
        const s1 = await curve.getCurveState(); expect(s1.migrated).toBe(true); expect(s1.realNative).toBe(0n);
        const ourMint = (r.transactions as any[]).find(t => isMint(t) && t.inMessage.info.src?.equals(pool));
        expect(ourMint).toBeTruthy();
        const lpOf = async (a: Address) => { const w = (await bc.runGetMethod(a, 'get_wallet_data')).stackReader; return { bal: w.readBigNumber(), owner: w.readAddress() }; };
        const ours = await lpOf(ourMint.inMessage.info.dest); const theirs = await lpOf(evilMint.inMessage.info.dest);
        expect(ours.owner.toRawString()).toBe('0:' + '0'.repeat(64));              // our LP burned
        const st = (await bc.runGetMethod(pool, 'get_pool_data')).stack as any[];
        const supply = st[2].value as bigint, ra = st[3].value as bigint, rb = st[4].value as bigint; // reserves: [TON, token] or [token, TON]
        const [rTon, rTok] = ra < rb ? [ra, rb] : [rb, ra];
        const toPool = s0.realNative - s0.realNative / 100n; const tPool = toPool * s0.virtualToken / s0.virtualNative;
        const sqrtBig = (n: bigint) => { let x = BigInt(Math.floor(Math.sqrt(Number(n)))); while (x * x > n) x--; while ((x + 1n) * (x + 1n) <= n) x++; return x; };
        expect(ours.bal * 10000n).toBeGreaterThanOrEqual(sqrtBig(toPool * tPool) * 9800n); // full LP, nothing lost to the early pool
        // value at the final pool price, in TON: what the creator can withdraw vs what he put in
        const evilOut = theirs.bal * 2n * rTon / supply, evilIn = lam + tk * rTon / rTok;
        console.log('pre-made pool: our LP', ours.bal.toString(), 'creator out', evilOut.toString(), 'in', evilIn.toString(), 'pool TON', rTon.toString());
        expect(evilOut * 1000n).toBeLessThanOrEqual(evilIn * 1001n);                // the pool's creator gained nothing (≤ 0.1% rounding)
        expect((await bc.getContract(curve.address)).balance).toBeLessThan(toNano('0.2'));
    });
});
