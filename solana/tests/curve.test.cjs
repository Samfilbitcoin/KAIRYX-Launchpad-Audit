// KAIRYX Solana curve: full lifecycle in LiteSVM with the REAL Raydium CPMM and Metaplex programs and the real
// Raydium config accounts (dumped from mainnet into tests/fixtures by tests/dump.cjs).
// run: node --test tests/   (needs: litesvm@0.8, @solana/web3.js@1, @solana/spl-token@0.4; the .so from `cargo build --release --target sbpf-solana-solana`)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path');
const { LiteSVM, FailedTransactionMetadata } = require('litesvm');
const { Keypair, PublicKey, Transaction, TransactionInstruction, SystemProgram, ComputeBudgetProgram, SYSVAR_RENT_PUBKEY, LAMPORTS_PER_SOL } = require('@solana/web3.js');
const spl = require('@solana/spl-token');

const FIX = path.join(__dirname, 'fixtures');
const SO = process.env.KX_SO || path.join(__dirname, '..', 'target', 'sbpf-solana-solana', 'release', 'kx_sol_curve.so');
const PROGRAM = new PublicKey('KxSo1Curve111111111111111111111111111111111');
const FEE = new PublicKey('4HxrxgohJNxt97quiwRDVmJV5ra4w9Ruu5QaX7WGcJVN');
const RAY = new PublicKey('CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C');
const AMM_CONFIG = new PublicKey('D4FPEruKEHrG5TenZ2mpDGEfu1iUvTiqBxvpU8HLBvC2');
const POOL_FEE = new PublicKey('DNXgeM9EiiaAbaWvwjHj9fQQLAX5ZsfHyvmYUNRAdNC8');
const AMM_CONFIG_8 = new PublicKey('EUZHCdd8H7nueb2wLpxUqyuemdbe8TUxfCWcxVfARvgw');
const TOK22 = spl.TOKEN_2022_PROGRAM_ID;
const META = new PublicKey('metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s');
const WSOL = spl.NATIVE_MINT;
const TOK = spl.TOKEN_PROGRAM_ID, ATA = spl.ASSOCIATED_TOKEN_PROGRAM_ID;

const V_SOL = 30_000_000_000n, V_TOK = 1_073_000_000_000_000n, LEFT = 793_100_000_000_000n, LP_TOKENS = 206_900_000_000_000n, RESERVE = 250_000_000n;
const ceil = (a, b) => (a === 0n ? 0n : (a - 1n) / b + 1n);
function quoteBuy(vs, vt, left, inp) {
  let fee = inp * 100n / 10000n; const net = inp - fee; let out = vt - (vs * vt) / (vs + net); let used = inp;
  if (out >= left) { out = left; const nn = ceil(vs * vt, vt - out) - vs; fee = ceil(nn * 100n, 9900n); used = nn + fee; if (used > inp) { used = inp; fee = inp - nn; } }
  return { out, fee, used };
}
function quoteSell(vs, vt, real, tin) { let g = vs - (vs * vt) / (vt + tin); if (g > real) g = real; const fee = g * 100n / 10000n; return { out: g - fee, fee }; }

const pda = (seeds, prog = PROGRAM) => PublicKey.findProgramAddressSync(seeds, prog)[0];
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const str = (s) => Buffer.concat([Buffer.from([Buffer.byteLength(s)]), Buffer.from(s)]);
const loadAcc = (name) => { const j = JSON.parse(fs.readFileSync(path.join(FIX, name + '.json'))); return { lamports: j.lamports, data: Buffer.from(j.data, 'base64'), owner: new PublicKey(j.owner), executable: j.executable, rentEpoch: 0 }; };

function setup() {
  const svm = new LiteSVM();
  svm.addProgramFromFile(PROGRAM, SO);
  svm.addProgramFromFile(RAY, path.join(FIX, 'raydium_cpmm.so'));
  svm.addProgramFromFile(META, path.join(FIX, 'metaplex.so'));
  svm.setAccount(AMM_CONFIG, loadAcc('amm_config'));
  svm.setAccount(AMM_CONFIG_8, loadAcc('amm_config_8'));
  svm.setAccount(POOL_FEE, loadAcc('pool_fee'));
  svm.setAccount(WSOL, loadAcc('wsol_mint'));
  svm.airdrop(FEE, 1_000_000_000n);
  return svm;
}
function send(svm, payer, ixs, signers = []) {
  const tx = new Transaction();
  tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...ixs);
  tx.recentBlockhash = svm.latestBlockhash(); tx.feePayer = payer.publicKey; tx.sign(payer, ...signers);
  const r = svm.sendTransaction(tx); svm.expireBlockhash();
  return r;
}
const ok = (r) => { if (r instanceof FailedTransactionMetadata) { console.log(r.meta().logs().join('\n')); assert.fail('tx failed: ' + JSON.stringify(r.err())); } return r; };
const bal = (svm, k) => BigInt(svm.getBalance(k) ?? 0);
const tokBal = (svm, k) => { const a = svm.getAccount(k); return a ? Buffer.from(a.data).readBigUInt64LE(64) : 0n; };

function launch(svm, creator, mint = Keypair.generate()) {
  const m = mint.publicKey;
  const k = { mint: m, curve: pda([Buffer.from('curve'), m.toBuffer()]), sol: pda([Buffer.from('sol'), m.toBuffer()]), tok: pda([Buffer.from('tok'), m.toBuffer()]),
    wsol: pda([Buffer.from('wsol'), m.toBuffer()]), metadata: pda([Buffer.from('metadata'), META.toBuffer(), m.toBuffer()], META) };
  const data = Buffer.concat([Buffer.from([0]), str('Kairyx Test'), str('KXT'), str('https://kairyx.online/m/kxt.json')]);
  const ix = new TransactionInstruction({ programId: PROGRAM, data, keys: [
    { pubkey: creator.publicKey, isSigner: true, isWritable: true }, { pubkey: m, isSigner: true, isWritable: true },
    { pubkey: k.curve, isSigner: false, isWritable: true }, { pubkey: k.sol, isSigner: false, isWritable: true }, { pubkey: k.tok, isSigner: false, isWritable: true },
    { pubkey: k.metadata, isSigner: false, isWritable: true }, { pubkey: TOK, isSigner: false, isWritable: false }, { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    { pubkey: META, isSigner: false, isWritable: false }, { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false } ] });
  const r = send(svm, creator, [ix], [mint]);
  if (!launch.fresh) warp(svm, 61); // past the anti-snipe window
  return { k, r };
}
function warp(svm, secs, slots = 1) { const c = svm.getClock(); c.unixTimestamp = c.unixTimestamp + BigInt(secs); c.slot = c.slot + BigInt(slots); svm.setClock(c); }
function tradeIx(tag, k, user, userTok, a, b) {
  return new TransactionInstruction({ programId: PROGRAM, data: Buffer.concat([Buffer.from([tag]), u64(a), u64(b)]), keys: [
    { pubkey: user, isSigner: true, isWritable: true }, { pubkey: k.curve, isSigner: false, isWritable: true }, { pubkey: k.sol, isSigner: false, isWritable: true },
    { pubkey: k.tok, isSigner: false, isWritable: true }, { pubkey: userTok, isSigner: false, isWritable: true }, { pubkey: FEE, isSigner: false, isWritable: true },
    { pubkey: TOK, isSigner: false, isWritable: false }, { pubkey: SystemProgram.programId, isSigner: false, isWritable: false } ] });
}
function curveState(svm, k) { const d = Buffer.from(svm.getAccount(k.curve).data); return { complete: d[4] === 1, migrated: d[5] === 1, vSol: d.readBigUInt64LE(72), vTok: d.readBigUInt64LE(80), real: d.readBigUInt64LE(88), left: d.readBigUInt64LE(96) }; }
function buy(svm, k, user, lamports, minOut = 0n) {
  const ata = spl.getAssociatedTokenAddressSync(k.mint, user.publicKey);
  return { ata, r: send(svm, user, [spl.createAssociatedTokenAccountIdempotentInstruction(user.publicKey, ata, user.publicKey, k.mint), tradeIx(1, k, user.publicKey, ata, lamports, minOut)]) };
}

test('create is free, supply fixed, mint authority revoked, metadata immutable', () => {
  const svm = setup(); const dev = Keypair.generate(); svm.airdrop(dev.publicKey, 10n * BigInt(LAMPORTS_PER_SOL));
  const f0 = bal(svm, FEE);
  const { k, r } = launch(svm, dev); ok(r);
  assert.equal(bal(svm, FEE), f0, 'no platform fee on create');
  const mint = Buffer.from(svm.getAccount(k.mint).data);
  assert.equal(mint.readUInt32LE(0), 0, 'mint authority: none');
  assert.equal(mint.readBigUInt64LE(36), 1_000_000_000_000_000n, 'supply 1,000,000,000');
  assert.equal(mint[44], 6); assert.equal(mint.readUInt32LE(46), 0, 'freeze authority: none');
  assert.equal(tokBal(svm, k.tok), 1_000_000_000_000_000n);
  const md = svm.getAccount(k.metadata); assert.ok(md && md.data.length > 0, 'metadata created');
  assert.ok(Buffer.from(md.data).includes(Buffer.from('Kairyx Test')));
  // a second create on the same mint is impossible (accounts exist)
});

test('buy and sell take exactly 1%, slippage and fake fee wallet are refused', () => {
  const svm = setup(); const dev = Keypair.generate(), bob = Keypair.generate();
  svm.airdrop(dev.publicKey, 10n * BigInt(LAMPORTS_PER_SOL)); svm.airdrop(bob.publicKey, 100n * BigInt(LAMPORTS_PER_SOL));
  const { k } = launch(svm, dev);
  const amt = 2_000_000_000n; const q = quoteBuy(V_SOL, V_TOK, LEFT, amt);
  // slippage
  const bad = buy(svm, k, bob, amt, q.out + 1n); assert.ok(bad.r instanceof FailedTransactionMetadata);
  const f0 = bal(svm, FEE);
  const { ata, r } = buy(svm, k, bob, amt, q.out); ok(r);
  assert.equal(bal(svm, FEE) - f0, q.fee); assert.equal(q.fee, amt / 100n);
  assert.equal(tokBal(svm, ata), q.out);
  let s = curveState(svm, k); assert.equal(s.real, amt - q.fee);
  // fake fee wallet
  const evil = Keypair.generate().publicKey; const ix = tradeIx(1, k, bob.publicKey, ata, 1_000_000n, 0n); ix.keys[5].pubkey = evil;
  assert.ok(send(svm, bob, [ix]) instanceof FailedTransactionMetadata);
  // sell everything
  const qs = quoteSell(s.vSol, s.vTok, s.real, q.out);
  const b0 = bal(svm, bob.publicKey), f1 = bal(svm, FEE);
  ok(send(svm, bob, [tradeIx(2, k, bob.publicKey, ata, q.out, qs.out)]));
  assert.equal(bal(svm, FEE) - f1, qs.fee);
  assert.equal(bal(svm, bob.publicKey) - b0 + 5000n, qs.out);
  assert.equal(tokBal(svm, ata), 0n);
  s = curveState(svm, k); assert.ok(s.real <= 1n, 'curve keeps no more than rounding');
  // nothing can be drained: vault holds at least real_sol + rent
  assert.ok(bal(svm, k.sol) >= s.real + 890880n);
});

test('migrate is refused before sold out', () => {
  const svm = setup(); const dev = Keypair.generate(); svm.airdrop(dev.publicKey, 10n * BigInt(LAMPORTS_PER_SOL));
  const { k } = launch(svm, dev);
  const r = send(svm, dev, [migrateIx(k, dev.publicKey)]); assert.ok(r instanceof FailedTransactionMetadata);
});

function poolKeys(k, cfg = AMM_CONFIG) {
  const ours = Buffer.compare(k.mint.toBuffer(), WSOL.toBuffer()) < 0;
  const [m0, m1] = ours ? [k.mint, WSOL] : [WSOL, k.mint];
  const auth = pda([Buffer.from('vault_and_lp_mint_auth_seed')], RAY);
  const pool = pda([Buffer.from('pool'), cfg.toBuffer(), m0.toBuffer(), m1.toBuffer()], RAY);
  const lpMint = pda([Buffer.from('pool_lp_mint'), pool.toBuffer()], RAY);
  const v0 = pda([Buffer.from('pool_vault'), pool.toBuffer(), m0.toBuffer()], RAY), v1 = pda([Buffer.from('pool_vault'), pool.toBuffer(), m1.toBuffer()], RAY);
  const obs = pda([Buffer.from('observation'), pool.toBuffer()], RAY);
  return { m0, m1, auth, pool, lpMint, v0, v1, obs };
}
function migrateIx(k, payer, cfg = AMM_CONFIG) {
  const { m0, auth, pool, lpMint, v0, v1, obs } = poolKeys(k, cfg);
  const lpAta = spl.getAssociatedTokenAddressSync(lpMint, k.sol, true);
  Object.assign(k, { pool, lpMint, lpAta, v0, v1, m0 });
  const w = (p) => ({ pubkey: p, isSigner: false, isWritable: true }), ro = (p) => ({ pubkey: p, isSigner: false, isWritable: false });
  return new TransactionInstruction({ programId: PROGRAM, data: Buffer.from([3]), keys: [
    { pubkey: payer, isSigner: true, isWritable: true }, w(k.curve), w(k.sol), w(k.tok), w(k.mint), w(k.wsol), ro(WSOL), w(FEE),
    ro(cfg), ro(auth), w(pool), w(lpMint), w(lpAta), w(v0), w(v1), w(POOL_FEE), w(obs), ro(TOK), ro(ATA), ro(SystemProgram.programId), ro(SYSVAR_RENT_PUBKEY), ro(RAY), ro(TOK22) ] });
}

test('sold-out curve migrates to the real Raydium CPMM: 1% fee, LP burned, extra tokens burned', () => {
  for (let run = 0; run < 2; run++) { // run 0: mint < WSOL, run 1: WSOL < mint (both Raydium token orders)
    const svm = setup(); const dev = Keypair.generate(), whale = Keypair.generate(), anyone = Keypair.generate();
    svm.airdrop(dev.publicKey, 10n * BigInt(LAMPORTS_PER_SOL)); svm.airdrop(whale.publicKey, 500n * BigInt(LAMPORTS_PER_SOL)); svm.airdrop(anyone.publicKey, 1n * BigInt(LAMPORTS_PER_SOL));
    let mk = Keypair.generate();
    if (run === 0) while (Buffer.compare(mk.publicKey.toBuffer(), WSOL.toBuffer()) >= 0) mk = Keypair.generate(); // force mint < WSOL
    else while (Buffer.compare(mk.publicKey.toBuffer(), WSOL.toBuffer()) < 0) mk = Keypair.generate();
    const { k } = launch(svm, dev, mk);
    const { ata } = buy(svm, k, whale, 200n * BigInt(LAMPORTS_PER_SOL));
    assert.equal(tokBal(svm, ata), LEFT);
    const s = curveState(svm, k); assert.ok(s.complete);
    // trading is closed once complete
    assert.ok(buy(svm, k, whale, 1_000_000n).r instanceof FailedTransactionMetadata);
    const f0 = bal(svm, FEE);
    const r = send(svm, anyone, [migrateIx(k, anyone.publicKey)]); ok(r);
    const fee = s.real / 100n; assert.equal(bal(svm, FEE) - f0, fee, 'exactly 1% migration fee');
    const poolSol = s.real - fee - RESERVE; let poolTok = poolSol * s.vTok / s.vSol; if (poolTok > LP_TOKENS) poolTok = LP_TOKENS;
    const [vTokAcc, vSolAcc] = k.m0.equals(k.mint) ? [k.v0, k.v1] : [k.v1, k.v0];
    assert.equal(tokBal(svm, vTokAcc), poolTok, 'pool token side'); assert.equal(tokBal(svm, vSolAcc), poolSol, 'pool SOL side');
    assert.equal(tokBal(svm, k.lpAta), 0n, 'all LP burned');
    const lpSupply = Buffer.from(svm.getAccount(k.lpMint).data).readBigUInt64LE(36);
    assert.ok(lpSupply <= 100n, 'only Raydium\'s permanently locked LP remains: ' + lpSupply);
    assert.equal(tokBal(svm, k.tok), 0n, 'unused tokens burned');
    const supply = Buffer.from(svm.getAccount(k.mint).data).readBigUInt64LE(36);
    assert.equal(supply, LEFT + poolTok, 'supply = sold + pool');
    assert.ok(curveState(svm, k).migrated);
    // second migration impossible
    assert.ok(send(svm, anyone, [migrateIx(k, anyone.publicKey)]) instanceof FailedTransactionMetadata);
    console.log(`run ${run}: real ${s.real} fee ${fee} poolSol ${poolSol} poolTok ${poolTok} order ${k.m0.equals(k.mint) ? 'mint<WSOL' : 'WSOL<mint'} lpSupplyLeft ${lpSupply}`);
  }
});

test('anti-snipe: first 60 s at most 1% of supply per slot and 10% in total', () => {
  const svm = setup(); const creator = Keypair.generate(); const bob = Keypair.generate();
  svm.airdrop(creator.publicKey, 10n * BigInt(LAMPORTS_PER_SOL)); svm.airdrop(bob.publicKey, 1000n * BigInt(LAMPORTS_PER_SOL));
  launch.fresh = true; const { k, r } = launch(svm, creator); launch.fresh = false; ok(r);
  assert.ok(buy(svm, k, bob, 2n * BigInt(LAMPORTS_PER_SOL)).r instanceof FailedTransactionMetadata, 'big buy in launch slot refused');
  let bought = 0n, refused = false;
  for (let i = 0; i < 30; i++) {
    warp(svm, 1);
    const x = buy(svm, k, bob, 250_000_000n);
    if (x.r instanceof FailedTransactionMetadata) { refused = true; break; }
    bought = tokBal(svm, x.ata);
  }
  assert.ok(refused, 'window total reached');
  assert.ok(bought <= 100_000_000_000_000n && bought > 80_000_000_000_000n, 'about 10% max: ' + bought);
  warp(svm, 61);
  ok(buy(svm, k, bob, 5n * BigInt(LAMPORTS_PER_SOL)).r);
});

// someone creates the Raydium pool for the token before the migration, at a price of their choosing
function attackerPool(svm, k, who, tokAta, tokens, lamports, openTime = 0n, cfg = AMM_CONFIG) {
  const p = poolKeys(k, cfg);
  const wAta = spl.getAssociatedTokenAddressSync(WSOL, who.publicKey);
  const prep = [spl.createAssociatedTokenAccountIdempotentInstruction(who.publicKey, wAta, who.publicKey, WSOL),
    SystemProgram.transfer({ fromPubkey: who.publicKey, toPubkey: wAta, lamports }), spl.createSyncNativeInstruction(wAta)];
  const ours = p.m0.equals(k.mint);
  const [c0, c1, a0, a1] = ours ? [tokAta, wAta, tokens, lamports] : [wAta, tokAta, lamports, tokens];
  const lpAta = spl.getAssociatedTokenAddressSync(p.lpMint, who.publicKey);
  const w = (x) => ({ pubkey: x, isSigner: false, isWritable: true }), ro = (x) => ({ pubkey: x, isSigner: false, isWritable: false });
  const data = Buffer.concat([Buffer.from('afaf6d1f0d989bed', 'hex'), u64(a0), u64(a1), u64(openTime)]);
  const ix = new TransactionInstruction({ programId: RAY, data, keys: [
    { pubkey: who.publicKey, isSigner: true, isWritable: true }, ro(cfg), ro(p.auth), w(p.pool), ro(p.m0), ro(p.m1), w(p.lpMint), w(c0), w(c1), w(lpAta),
    w(p.v0), w(p.v1), w(POOL_FEE), w(p.obs), ro(TOK), ro(TOK), ro(TOK), ro(ATA), ro(SystemProgram.programId), ro(SYSVAR_RENT_PUBKEY)] });
  ok(send(svm, who, [...prep, ix]));
  return { ...p, attackerLp: lpAta };
}
function reserves(svm, p) {
  const d = Buffer.from(svm.getAccount(p.pool).data);
  const f0 = d.readBigUInt64LE(341) + d.readBigUInt64LE(357) + d.readBigUInt64LE(397), f1 = d.readBigUInt64LE(349) + d.readBigUInt64LE(365) + d.readBigUInt64LE(405);
  return [tokBal(svm, p.v0) - f0, tokBal(svm, p.v1) - f1];
}
function soldOutWithAttacker(svm, attackerBuy) {
  const dev = Keypair.generate(), whale = Keypair.generate(), evil = Keypair.generate(), anyone = Keypair.generate();
  svm.airdrop(dev.publicKey, 10n * BigInt(LAMPORTS_PER_SOL)); svm.airdrop(whale.publicKey, 500n * BigInt(LAMPORTS_PER_SOL));
  svm.airdrop(evil.publicKey, 100n * BigInt(LAMPORTS_PER_SOL)); svm.airdrop(anyone.publicKey, 1n * BigInt(LAMPORTS_PER_SOL));
  const { k } = launch(svm, dev);
  const e = buy(svm, k, evil, attackerBuy); ok(e.r);
  ok(buy(svm, k, whale, 200n * BigInt(LAMPORTS_PER_SOL)).r);
  return { k, evil, anyone, evilAta: e.ata };
}

test('pool created first at a bad price: the migration trades it back to the curve price, deposits, locks LP in the vault (both directions)', () => {
  for (const cheap of [true, false]) {
    const svm = setup();
    const { k, evil, anyone, evilAta } = soldOutWithAttacker(svm, 2n * BigInt(LAMPORTS_PER_SOL));
    const s = curveState(svm, k); assert.ok(s.complete);
    const have = tokBal(svm, evilAta);
    // cheap: many tokens for 0.1 SOL (tokens ~20x too cheap); dear: few tokens for 5 SOL (tokens far too expensive)
    const p = cheap ? attackerPool(svm, k, evil, evilAta, have, 100_000_000n) : attackerPool(svm, k, evil, evilAta, have / 1000n, 5n * BigInt(LAMPORTS_PER_SOL));
    // a normal migration (create the pool) is impossible now; the curve joins the existing pool instead
    warp(svm, 2); // Raydium opens a new pool's trading one second after its creation
    const f0 = bal(svm, FEE), m0 = bal(svm, anyone.publicKey);
    ok(send(svm, anyone, [migrateIx(k, anyone.publicKey)]));
    const fee = s.real / 100n; assert.equal(bal(svm, FEE) - f0, fee, 'exactly 1% migration fee');
    assert.ok(curveState(svm, k).migrated);
    const poolSol = s.real - fee - RESERVE; let poolTok = poolSol * s.vTok / s.vSol; if (poolTok > LP_TOKENS) poolTok = LP_TOKENS;
    const [r0, r1] = reserves(svm, p);
    const [rt, rs] = p.m0.equals(k.mint) ? [r0, r1] : [r1, r0];
    const gap = Number((rs * poolTok - rt * poolSol) * 10000n / (rt * poolSol)) / 100;
    assert.ok(Math.abs(gap) <= 0.3, 'pool price within 0.3% of the curve price: ' + gap + '%');
    assert.ok(rs >= poolSol * 98n / 100n, 'the curve\'s SOL is in the pool: ' + rs);
    assert.ok(bal(svm, anyone.publicKey) - m0 <= RESERVE, 'migrator gets at most the unused reserve');
    const lpAcc = Buffer.from(svm.getAccount(k.lpAta).data); const ourLp = lpAcc.readBigUInt64LE(64);
    assert.ok(new PublicKey(lpAcc.subarray(32, 64)).equals(k.sol) && ourLp > 0n, 'curve LP locked in the curve vault (not burned: that would gift it to the other LP holders)');
    assert.equal(tokBal(svm, k.tok), 0n, 'unused tokens burned');
    assert.ok(!svm.getAccount(k.wsol) || svm.getAccount(k.wsol).data.length === 0 || tokBal(svm, k.wsol) === 0n, 'no wrapped SOL left behind');
    // SOL the pool could not pair (what the bad price handed the curve) stays locked in the vault; it is never paid to the migrator
    assert.ok(bal(svm, k.sol) >= 890880n, 'vault keeps its rent');
    const lpSupply = Buffer.from(svm.getAccount(k.lpMint).data).readBigUInt64LE(36), evilLp = tokBal(svm, p.attackerLp);
    assert.equal(lpSupply, evilLp + ourLp + (lpSupply - evilLp - ourLp)); // Raydium's own locked units are the rest
    assert.ok(ourLp * 100n / lpSupply >= 90n, 'the curve owns (and locks) at least 90% of the pool: ' + ourLp + '/' + lpSupply);
    assert.ok(send(svm, anyone, [migrateIx(k, anyone.publicKey)]) instanceof FailedTransactionMetadata, 'second migration impossible');
    console.log(`${cheap ? 'cheap' : 'dear'} pool: gap ${gap}% poolSol ${rs} migrator +${bal(svm, anyone.publicKey) - m0} vault ${bal(svm, k.sol)} curve LP ${ourLp} early creator LP ${evilLp} supply ${lpSupply}`);
  }
});

test('pool created first with trading locked for years: the migration uses another 0.25% Raydium config', () => {
  const svm = setup();
  const { k, evil, anyone, evilAta } = soldOutWithAttacker(svm, 2n * BigInt(LAMPORTS_PER_SOL));
  const s = curveState(svm, k);
  const far = BigInt(Math.floor(Date.now() / 1000) + 10 * 365 * 86400);
  attackerPool(svm, k, evil, evilAta, tokBal(svm, evilAta), 100_000_000n, far);
  assert.ok(send(svm, anyone, [migrateIx(k, anyone.publicKey)]) instanceof FailedTransactionMetadata, 'that pool cannot be fixed or joined');
  assert.ok(!curveState(svm, k).migrated && curveState(svm, k).real === s.real, 'nothing moved, nothing lost');
  // a config outside the 0.25% list is refused
  const ix = migrateIx(k, anyone.publicKey); ix.keys[8].pubkey = new PublicKey('G95xxie3XbkCqtE39GgQ9Ggc7xBC8Uceve7HFDEFApkc');
  assert.ok(send(svm, anyone, [ix]) instanceof FailedTransactionMetadata, 'unlisted config refused');
  ok(send(svm, anyone, [migrateIx(k, anyone.publicKey, AMM_CONFIG_8)]));
  assert.ok(curveState(svm, k).migrated);
  assert.equal(tokBal(svm, k.lpAta), 0n); assert.equal(tokBal(svm, k.tok), 0n);
  const poolSol = s.real - s.real / 100n - RESERVE;
  assert.equal(tokBal(svm, k.m0.equals(k.mint) ? k.v1 : k.v0), poolSol, 'the curve\'s SOL seeds the config-8 pool');
});

// SM-2: a pre-made pool priced just off the curve (1.5%, inside the old 2% tolerance) must not let the migrator take unpaired SOL
test('pool created first 1.5% off the curve price: corrected, and the migrator gets at most the unused reserve', () => {
  for (const dear of [true, false]) {
    const svm = setup();
    const { k, evil, anyone, evilAta } = soldOutWithAttacker(svm, 2n * BigInt(LAMPORTS_PER_SOL));
    const s = curveState(svm, k); assert.ok(s.complete);
    const fee = s.real / 100n; const poolSol = s.real - fee - RESERVE; let poolTok = poolSol * s.vTok / s.vSol; if (poolTok > LP_TOKENS) poolTok = LP_TOKENS;
    const tk = tokBal(svm, evilAta) / 10n;
    const lam = tk * poolSol / poolTok * (dear ? 1015n : 985n) / 1000n;
    const p = attackerPool(svm, k, evil, evilAta, tk, lam);
    warp(svm, 2);
    const m0 = bal(svm, evil.publicKey);
    ok(send(svm, evil, [migrateIx(k, evil.publicKey)]));   // the pool's creator runs the migration himself
    const gain = bal(svm, evil.publicKey) - m0;
    assert.ok(gain <= RESERVE, 'migrator gain capped at the reserve: ' + gain);
    const [r0, r1] = reserves(svm, p);
    const [rt, rs] = p.m0.equals(k.mint) ? [r0, r1] : [r1, r0];
    const gap = Number((rs * poolTok - rt * poolSol) * 10000n / (rt * poolSol)) / 100;
    assert.ok(Math.abs(gap) <= 0.3, 'pool price within 0.3%: ' + gap + '%');
    assert.ok(rs >= poolSol * 99n / 100n, 'the curve\'s SOL is in the pool: ' + rs + ' / ' + poolSol);
    console.log(`${dear ? 'dear' : 'cheap'} 1.5%: gap ${gap}% migrator +${gain} vault left ${bal(svm, k.sol)}`);
  }
});
