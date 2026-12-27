//! KAIRYX Launchpad bonding curve on Solana.
//!
//! Same model as the EVM and TON curves:
//! - creation is free (the creator pays only Solana rent and the Metaplex metadata cost, no platform fee);
//! - a fixed 1% fee on every buy and every sell, paid to FEE_WALLET;
//! - once the curve is sold out, anyone can migrate it to Raydium CPMM: 1% of the SOL goes to FEE_WALLET,
//!   the rest (minus Raydium's pool-creation cost) and the matching tokens seed the pool, the LP tokens are
//!   burned and the unused tokens are burned;
//! - if someone created that Raydium pool first (to block the migration or to set a bad price), the migration joins
//!   the existing pool instead: it first trades the pool back to the curve's price (the curve gains what the bad price
//!   offered), then deposits, locks its LP in the curve for good (burning it there would hand the curve's share to the pool's other
//!   LP holders) and burns the unused tokens. It can also use any of the six Raydium configs with
//!   the same 0.25% fee, so one blocked pool never locks the SOL;
//! - no owner, no admin, no withdraw, mint authority revoked at creation, no freeze authority, metadata immutable.
#![allow(clippy::too_many_arguments)]

use pinocchio::{
    account_info::AccountInfo,
    cpi::slice_invoke_signed,
    entrypoint,
    instruction::{AccountMeta, Instruction, Seed, Signer},
    program_error::ProgramError,
    pubkey::{create_program_address, find_program_address, Pubkey},
    sysvars::{clock::Clock, rent::Rent, Sysvar},
    ProgramResult,
};
use pinocchio_pubkey::pubkey;
use pinocchio_system::instructions::{CreateAccount, Transfer as SolTransfer};
use pinocchio_token::instructions::{
    AuthorityType, Burn, CloseAccount, InitializeAccount3, InitializeMint2, MintTo, SetAuthority, Transfer as TokTransfer,
};

entrypoint!(process);

// ---------------------------------------------------------------- constants

pub const FEE_WALLET: Pubkey = pubkey!("4HxrxgohJNxt97quiwRDVmJV5ra4w9Ruu5QaX7WGcJVN");
pub const RAYDIUM_CPMM: Pubkey = pubkey!("CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C");
pub const RAYDIUM_AMM_CONFIG: Pubkey = pubkey!("D4FPEruKEHrG5TenZ2mpDGEfu1iUvTiqBxvpU8HLBvC2"); // index 0, 0.25%
/// every Raydium CPMM config with the same 0.25% trade fee (index 0, 8, 9, 11, 20, 24): any one of them may host the pool
pub const RAYDIUM_AMM_CONFIGS: [Pubkey; 6] = [
    pubkey!("D4FPEruKEHrG5TenZ2mpDGEfu1iUvTiqBxvpU8HLBvC2"),
    pubkey!("EUZHCdd8H7nueb2wLpxUqyuemdbe8TUxfCWcxVfARvgw"),
    pubkey!("LNmHRmMvk9kmtepfTSr98kqGLThd61kH1DPWf2cVRaC"),
    pubkey!("CRRS5ieQmBrZjWhcj99JuGrT5tyuWDaGAXLXLFjbAtjQ"),
    pubkey!("627Jx6eN61TrdgMFSQt1QxvAmYWHXmzVA8M9FsKFtdkX"),
    pubkey!("J8i7womMuz77H2TayV9bQ1FoxnD7nSDkaBNf5vjoBHjU"),
];
pub const TOKEN_2022: Pubkey = pubkey!("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
/// an existing pool is joined only once its price is within 0.3% of the curve's (after the corrective trade)
pub const JOIN_TOLERANCE_BPS: u128 = 30;
pub const RAYDIUM_POOL_FEE: Pubkey = pubkey!("DNXgeM9EiiaAbaWvwjHj9fQQLAX5ZsfHyvmYUNRAdNC8");
pub const METAPLEX: Pubkey = pubkey!("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
pub const TOKEN_PROGRAM: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
pub const ATA_PROGRAM: Pubkey = pubkey!("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
pub const SYSTEM_PROGRAM: Pubkey = [0u8; 32];
pub const WSOL_MINT: Pubkey = pubkey!("So11111111111111111111111111111111111111112");

pub const FEE_BPS: u128 = 100;
pub const BPS: u128 = 10_000;
pub const DECIMALS: u8 = 6;
pub const TOTAL_SUPPLY: u64 = 1_000_000_000_000_000; // 1,000,000,000 tokens
pub const CURVE_TOKENS: u64 = 793_100_000_000_000;
pub const LP_TOKENS: u64 = 206_900_000_000_000;
pub const VIRTUAL_TOKENS: u64 = 1_073_000_000_000_000;
pub const VIRTUAL_SOL: u64 = 30_000_000_000; // 30 SOL: start price and migration target (~85 SOL raised)
/// SOL kept back at migration to pay Raydium's 0.15 SOL pool fee and the rent of the pool accounts.
/// What is not used is paid to whoever runs the migration.
pub const MIGRATION_RESERVE: u64 = 250_000_000;

const CURVE_LEN: usize = 136;
/// anti-sniping: for the first 60 seconds the curve sells at most 1% of supply per slot and 10% in total (all buyers together)
pub const SNIPE_WINDOW: i64 = 60;
pub const WINDOW_MAX_PER_SLOT: u64 = 10_000_000_000_000;
pub const WINDOW_MAX_TOTAL: u64 = 100_000_000_000_000;
const MINT_LEN: usize = 82;
const TOKEN_ACCOUNT_LEN: usize = 165;

const IX_CREATE: u8 = 0;
const IX_BUY: u8 = 1;
const IX_SELL: u8 = 2;
const IX_MIGRATE: u8 = 3;

#[derive(Debug, Clone, Copy, PartialEq)]
#[repr(u32)]
pub enum KxError {
    BadAccount = 0x4b00,
    BadPda,
    Closed,
    Slippage,
    Zero,
    NotComplete,
    BadInput,
    Math,
    AntiSnipe,
}
impl From<KxError> for ProgramError {
    fn from(e: KxError) -> Self { ProgramError::Custom(e as u32) }
}

// ---------------------------------------------------------------- state

pub struct Curve {
    pub curve_bump: u8,
    pub sol_bump: u8,
    pub tok_bump: u8,
    pub complete: bool,
    pub migrated: bool,
    pub mint: Pubkey,
    pub creator: Pubkey,
    pub v_sol: u64,
    pub v_tok: u64,
    pub real_sol: u64,
    pub tokens_left: u64,
    pub launch_ts: i64,
    pub window_slot: u64,
    pub window_bought: u64,
    pub window_total: u64,
}

fn rd64(d: &[u8], o: usize) -> u64 { u64::from_le_bytes(d[o..o + 8].try_into().unwrap()) }

impl Curve {
    fn load(acc: &AccountInfo, program_id: &Pubkey) -> Result<Curve, ProgramError> {
        if !acc.is_owned_by(program_id) || acc.data_len() != CURVE_LEN { return Err(KxError::BadAccount.into()); }
        let d = acc.try_borrow_data()?;
        if d[0] != 1 { return Err(KxError::BadAccount.into()); }
        Ok(Curve {
            curve_bump: d[1], sol_bump: d[2], tok_bump: d[3], complete: d[4] == 1, migrated: d[5] == 1,
            mint: d[8..40].try_into().unwrap(), creator: d[40..72].try_into().unwrap(),
            v_sol: rd64(&d, 72), v_tok: rd64(&d, 80), real_sol: rd64(&d, 88), tokens_left: rd64(&d, 96),
            launch_ts: rd64(&d, 104) as i64, window_slot: rd64(&d, 112), window_bought: rd64(&d, 120), window_total: rd64(&d, 128),
        })
    }
    fn save(&self, acc: &AccountInfo) -> ProgramResult {
        let mut d = acc.try_borrow_mut_data()?;
        d[0] = 1; d[1] = self.curve_bump; d[2] = self.sol_bump; d[3] = self.tok_bump;
        d[4] = self.complete as u8; d[5] = self.migrated as u8;
        d[8..40].copy_from_slice(&self.mint); d[40..72].copy_from_slice(&self.creator);
        d[72..80].copy_from_slice(&self.v_sol.to_le_bytes()); d[80..88].copy_from_slice(&self.v_tok.to_le_bytes());
        d[88..96].copy_from_slice(&self.real_sol.to_le_bytes()); d[96..104].copy_from_slice(&self.tokens_left.to_le_bytes());
        d[104..112].copy_from_slice(&self.launch_ts.to_le_bytes()); d[112..120].copy_from_slice(&self.window_slot.to_le_bytes());
        d[120..128].copy_from_slice(&self.window_bought.to_le_bytes()); d[128..136].copy_from_slice(&self.window_total.to_le_bytes());
        Ok(())
    }
    /// checks the curve, SOL vault and token vault PDAs of this launch
    fn check(&self, program_id: &Pubkey, curve: &AccountInfo, sol: &AccountInfo, tok: &AccountInfo) -> ProgramResult {
        let c = create_program_address(&[b"curve", &self.mint, &[self.curve_bump]], program_id)?;
        let s = create_program_address(&[b"sol", &self.mint, &[self.sol_bump]], program_id)?;
        let t = create_program_address(&[b"tok", &self.mint, &[self.tok_bump]], program_id)?;
        if curve.key() != &c || sol.key() != &s || tok.key() != &t { return Err(KxError::BadPda.into()); }
        Ok(())
    }
}

// ---------------------------------------------------------------- math (identical to the EVM curve)

fn ceil_div(a: u128, b: u128) -> u128 { if a == 0 { 0 } else { (a - 1) / b + 1 } }

/// returns (tokens_out, fee, used) for a buy of `sol_in` lamports (used <= sol_in)
pub fn quote_buy(v_sol: u64, v_tok: u64, left: u64, sol_in: u64) -> (u64, u64, u64) {
    let (vs, vt, inp) = (v_sol as u128, v_tok as u128, sol_in as u128);
    let mut fee = inp * FEE_BPS / BPS;
    let net = inp - fee;
    let mut out = vt - (vs * vt) / (vs + net);
    let mut used = inp;
    if out >= left as u128 {
        out = left as u128;
        let net_needed = ceil_div(vs * vt, vt - out) - vs;
        fee = ceil_div(net_needed * FEE_BPS, BPS - FEE_BPS);
        used = net_needed + fee;
        if used > inp { used = inp; fee = inp - net_needed; }
    }
    (out as u64, fee as u64, used as u64)
}

/// returns (sol_out after fee, fee)
pub fn quote_sell(v_sol: u64, v_tok: u64, real: u64, tokens_in: u64) -> (u64, u64) {
    let (vs, vt) = (v_sol as u128, v_tok as u128);
    let mut gross = vs - (vs * vt) / (vt + tokens_in as u128);
    if gross > real as u128 { gross = real as u128; }
    let fee = gross * FEE_BPS / BPS;
    ((gross - fee) as u64, fee as u64)
}

// ---------------------------------------------------------------- entry

fn process(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let (tag, rest) = data.split_first().ok_or(ProgramError::InvalidInstructionData)?;
    match *tag {
        IX_CREATE => create(program_id, accounts, rest),
        IX_BUY => buy(program_id, accounts, rest),
        IX_SELL => sell(program_id, accounts, rest),
        IX_MIGRATE => migrate(program_id, accounts),
        _ => Err(ProgramError::InvalidInstructionData),
    }
}

fn read_str<'a>(d: &'a [u8], at: &mut usize, max: usize) -> Result<&'a [u8], ProgramError> {
    let n = *d.get(*at).ok_or(KxError::BadInput)? as usize;
    if n == 0 || n > max || d.len() < *at + 1 + n { return Err(KxError::BadInput.into()); }
    let s = &d[*at + 1..*at + 1 + n];
    *at += 1 + n;
    Ok(s)
}

fn key_is(a: &AccountInfo, k: &Pubkey) -> ProgramResult {
    if a.key() != k { return Err(KxError::BadAccount.into()); }
    Ok(())
}

// ---------------------------------------------------------------- create (free)

/// accounts: creator(s,w), mint(s,w), curve(w), sol_vault(w), tok_vault(w), metadata(w), token_program, system_program, metaplex, rent
/// data: name(u8 len + bytes, <=32), symbol(<=10), uri(<=200)
fn create(program_id: &Pubkey, a: &[AccountInfo], d: &[u8]) -> ProgramResult {
    let [creator, mint, curve, sol, tok, metadata, token_prog, system_prog, metaplex, rent_acc, ..] = a else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if !creator.is_signer() || !mint.is_signer() { return Err(ProgramError::MissingRequiredSignature); }
    key_is(token_prog, &TOKEN_PROGRAM)?; key_is(system_prog, &SYSTEM_PROGRAM)?; key_is(metaplex, &METAPLEX)?;
    let mut at = 0;
    let name = read_str(d, &mut at, 32)?;
    let symbol = read_str(d, &mut at, 10)?;
    let uri = read_str(d, &mut at, 200)?;

    let m = *mint.key();
    let (ck, cb) = find_program_address(&[b"curve", &m], program_id);
    let (sk, sb) = find_program_address(&[b"sol", &m], program_id);
    let (tk, tb) = find_program_address(&[b"tok", &m], program_id);
    if curve.key() != &ck || sol.key() != &sk || tok.key() != &tk { return Err(KxError::BadPda.into()); }
    if sol.lamports() != 0 || !curve.data_is_empty() { return Err(KxError::BadAccount.into()); }

    let rent = Rent::get()?;
    let cbump = [cb]; let sbump = [sb]; let tbump = [tb];
    let curve_seeds = [Seed::from(b"curve"), Seed::from(&m), Seed::from(&cbump)];
    let sol_seeds = [Seed::from(b"sol"), Seed::from(&m), Seed::from(&sbump)];
    let tok_seeds = [Seed::from(b"tok"), Seed::from(&m), Seed::from(&tbump)];

    CreateAccount { from: creator, to: curve, lamports: rent.minimum_balance(CURVE_LEN), space: CURVE_LEN as u64, owner: program_id }
        .invoke_signed(&[Signer::from(&curve_seeds)])?;
    CreateAccount { from: creator, to: mint, lamports: rent.minimum_balance(MINT_LEN), space: MINT_LEN as u64, owner: &TOKEN_PROGRAM }.invoke()?;
    InitializeMint2 { mint, decimals: DECIMALS, mint_authority: &sk, freeze_authority: None }.invoke()?;
    // the SOL vault is a plain system account owned by this launch; it starts rent-exempt
    SolTransfer { from: creator, to: sol, lamports: rent.minimum_balance(0) }.invoke()?;
    CreateAccount { from: creator, to: tok, lamports: rent.minimum_balance(TOKEN_ACCOUNT_LEN), space: TOKEN_ACCOUNT_LEN as u64, owner: &TOKEN_PROGRAM }
        .invoke_signed(&[Signer::from(&tok_seeds)])?;
    InitializeAccount3 { account: tok, mint, owner: &sk }.invoke()?;
    MintTo { mint, account: tok, mint_authority: sol, amount: TOTAL_SUPPLY }.invoke_signed(&[Signer::from(&sol_seeds)])?;

    // Metaplex CreateMetadataAccountV3, immutable, update authority = this launch's vault (which has no way to call it again)
    let mut md = [0u8; 1 + 4 + 32 + 4 + 10 + 4 + 200 + 2 + 1 + 1 + 1 + 1 + 1];
    let mut o = 0;
    md[o] = 33; o += 1;
    for s in [name, symbol, uri] {
        md[o..o + 4].copy_from_slice(&(s.len() as u32).to_le_bytes()); o += 4;
        md[o..o + s.len()].copy_from_slice(s); o += s.len();
    }
    o += 2; // seller_fee_basis_points = 0
    o += 1; // creators: None
    o += 1; // collection: None
    o += 1; // uses: None
    o += 1; // is_mutable = false
    o += 1; // collection_details: None
    let metas = [
        AccountMeta::writable(metadata.key()),
        AccountMeta::readonly(mint.key()),
        AccountMeta::readonly_signer(sol.key()),
        AccountMeta::writable_signer(creator.key()),
        AccountMeta::readonly_signer(sol.key()),
        AccountMeta::readonly(system_prog.key()),
        AccountMeta::readonly(rent_acc.key()),
    ];
    let ix = Instruction { program_id: &METAPLEX, accounts: &metas, data: &md[..o] };
    slice_invoke_signed(&ix, &[metadata, mint, sol, creator, sol, system_prog, rent_acc], &[Signer::from(&sol_seeds)])?;

    // fixed supply: nobody can ever mint again
    SetAuthority { account: mint, authority: sol, authority_type: AuthorityType::MintTokens, new_authority: None }
        .invoke_signed(&[Signer::from(&sol_seeds)])?;

    Curve { curve_bump: cb, sol_bump: sb, tok_bump: tb, complete: false, migrated: false, mint: m, creator: *creator.key(),
        v_sol: VIRTUAL_SOL, v_tok: VIRTUAL_TOKENS, real_sol: 0, tokens_left: CURVE_TOKENS,
        launch_ts: Clock::get()?.unix_timestamp, window_slot: 0, window_bought: 0, window_total: 0 }.save(curve)
}

// ---------------------------------------------------------------- buy / sell

/// accounts: buyer(s,w), curve(w), sol_vault(w), tok_vault(w), buyer_token(w), fee_wallet(w), token_program, system_program
/// data: sol_in u64, min_out u64
fn buy(program_id: &Pubkey, a: &[AccountInfo], d: &[u8]) -> ProgramResult {
    let [buyer, curve_acc, sol, tok, buyer_tok, fee_w, token_prog, system_prog, ..] = a else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if !buyer.is_signer() { return Err(ProgramError::MissingRequiredSignature); }
    key_is(fee_w, &FEE_WALLET)?; key_is(token_prog, &TOKEN_PROGRAM)?; key_is(system_prog, &SYSTEM_PROGRAM)?;
    if d.len() < 16 { return Err(ProgramError::InvalidInstructionData); }
    let (sol_in, min_out) = (rd64(d, 0), rd64(d, 8));
    let mut c = Curve::load(curve_acc, program_id)?;
    c.check(program_id, curve_acc, sol, tok)?;
    if c.complete { return Err(KxError::Closed.into()); }
    if sol_in == 0 { return Err(KxError::Zero.into()); }
    let (out, fee, used) = quote_buy(c.v_sol, c.v_tok, c.tokens_left, sol_in);
    if out == 0 || out < min_out { return Err(KxError::Slippage.into()); }
    let clock = Clock::get()?;
    if clock.unix_timestamp < c.launch_ts + SNIPE_WINDOW {
        if c.window_slot != clock.slot { c.window_slot = clock.slot; c.window_bought = 0; }
        c.window_bought = c.window_bought.checked_add(out).ok_or(KxError::Math)?;
        c.window_total = c.window_total.checked_add(out).ok_or(KxError::Math)?;
        if c.window_bought > WINDOW_MAX_PER_SLOT || c.window_total > WINDOW_MAX_TOTAL { return Err(KxError::AntiSnipe.into()); }
    }
    let net = used - fee;
    c.v_sol = c.v_sol.checked_add(net).ok_or(KxError::Math)?;
    c.v_tok -= out;
    c.real_sol = c.real_sol.checked_add(net).ok_or(KxError::Math)?;
    c.tokens_left -= out;
    if c.tokens_left == 0 { c.complete = true; }
    c.save(curve_acc)?;

    SolTransfer { from: buyer, to: sol, lamports: net }.invoke()?;
    if fee > 0 { SolTransfer { from: buyer, to: fee_w, lamports: fee }.invoke()?; }
    let sb = [c.sol_bump];
    let seeds = [Seed::from(b"sol"), Seed::from(&c.mint), Seed::from(&sb)];
    TokTransfer { from: tok, to: buyer_tok, authority: sol, amount: out }.invoke_signed(&[Signer::from(&seeds)])
}

/// accounts: seller(s,w), curve(w), sol_vault(w), tok_vault(w), seller_token(w), fee_wallet(w), token_program, system_program
/// data: tokens_in u64, min_out u64
fn sell(program_id: &Pubkey, a: &[AccountInfo], d: &[u8]) -> ProgramResult {
    let [seller, curve_acc, sol, tok, seller_tok, fee_w, token_prog, system_prog, ..] = a else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if !seller.is_signer() { return Err(ProgramError::MissingRequiredSignature); }
    key_is(fee_w, &FEE_WALLET)?; key_is(token_prog, &TOKEN_PROGRAM)?; key_is(system_prog, &SYSTEM_PROGRAM)?;
    if d.len() < 16 { return Err(ProgramError::InvalidInstructionData); }
    let (tokens_in, min_out) = (rd64(d, 0), rd64(d, 8));
    let mut c = Curve::load(curve_acc, program_id)?;
    c.check(program_id, curve_acc, sol, tok)?;
    if c.complete { return Err(KxError::Closed.into()); }
    if tokens_in == 0 { return Err(KxError::Zero.into()); }
    let (out, fee) = quote_sell(c.v_sol, c.v_tok, c.real_sol, tokens_in);
    if out == 0 || out < min_out { return Err(KxError::Slippage.into()); }
    let gross = out + fee;
    c.v_sol -= gross;
    c.v_tok = c.v_tok.checked_add(tokens_in).ok_or(KxError::Math)?;
    c.real_sol -= gross;
    c.tokens_left = c.tokens_left.checked_add(tokens_in).ok_or(KxError::Math)?;
    c.save(curve_acc)?;

    TokTransfer { from: seller_tok, to: tok, authority: seller, amount: tokens_in }.invoke()?;
    let sb = [c.sol_bump];
    let seeds = [Seed::from(b"sol"), Seed::from(&c.mint), Seed::from(&sb)];
    if fee > 0 { SolTransfer { from: sol, to: fee_w, lamports: fee }.invoke_signed(&[Signer::from(&seeds)])?; }
    SolTransfer { from: sol, to: seller, lamports: out }.invoke_signed(&[Signer::from(&seeds)])
}

// ---------------------------------------------------------------- migrate (anyone, once sold out)

/// amm_config is any of RAYDIUM_AMM_CONFIGS; pool_state is Raydium's pool for that config and the two mints: if it does
/// not exist yet it is created (initialize); if someone created it first, the migration joins it (see join_pool).
/// accounts: payer(s,w), curve(w), sol_vault(w), tok_vault(w), mint(w), wsol_acct(w), wsol_mint, fee_wallet(w),
///           amm_config, ray_authority, pool_state(w), lp_mint(w), lp_ata(w), vault0(w), vault1(w), create_pool_fee(w),
///           observation(w), token_program, ata_program, system_program, rent, raydium_program, token_2022_program
fn migrate(program_id: &Pubkey, a: &[AccountInfo]) -> ProgramResult {
    let [payer, curve_acc, sol, tok, mint, wsol, wsol_mint, fee_w, amm_config, ray_auth, pool_state, lp_mint, lp_ata, vault0,
        vault1, pool_fee, observation, token_prog, ata_prog, system_prog, rent_acc, raydium, token22, ..] = a else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if !payer.is_signer() { return Err(ProgramError::MissingRequiredSignature); }
    key_is(fee_w, &FEE_WALLET)?; key_is(token_prog, &TOKEN_PROGRAM)?; key_is(system_prog, &SYSTEM_PROGRAM)?;
    key_is(ata_prog, &ATA_PROGRAM)?; key_is(raydium, &RAYDIUM_CPMM)?; key_is(token22, &TOKEN_2022)?;
    if !RAYDIUM_AMM_CONFIGS.iter().any(|k| k == amm_config.key()) { return Err(KxError::BadAccount.into()); }
    if amm_config.owner() != &RAYDIUM_CPMM { return Err(KxError::BadAccount.into()); }
    key_is(pool_fee, &RAYDIUM_POOL_FEE)?; key_is(wsol_mint, &WSOL_MINT)?;
    let mut c = Curve::load(curve_acc, program_id)?;
    c.check(program_id, curve_acc, sol, tok)?;
    key_is(mint, &c.mint)?;
    if !c.complete || c.migrated { return Err(KxError::NotComplete.into()); }
    let (wk, wb) = find_program_address(&[b"wsol", &c.mint], program_id);
    key_is(wsol, &wk)?;

    let real = c.real_sol;
    let fee = ((real as u128) * FEE_BPS / BPS) as u64;
    let pool_sol = real.checked_sub(fee + MIGRATION_RESERVE).ok_or(KxError::Math)?;
    let mut pool_tok = ((pool_sol as u128) * (c.v_tok as u128) / (c.v_sol as u128)) as u64;
    if pool_tok > LP_TOKENS { pool_tok = LP_TOKENS; }
    c.migrated = true;
    c.real_sol = 0;
    c.save(curve_acc)?;

    let sb = [c.sol_bump];
    let sol_seeds = [Seed::from(b"sol"), Seed::from(&c.mint), Seed::from(&sb)];
    let wbb = [wb];
    let wsol_seeds = [Seed::from(b"wsol"), Seed::from(&c.mint), Seed::from(&wbb)];
    let rent = Rent::get()?;

    // 1% migration fee
    SolTransfer { from: sol, to: fee_w, lamports: fee }.invoke_signed(&[Signer::from(&sol_seeds)])?;
    // wrap the pool's SOL
    CreateAccount { from: sol, to: wsol, lamports: rent.minimum_balance(TOKEN_ACCOUNT_LEN) + pool_sol, space: TOKEN_ACCOUNT_LEN as u64, owner: &TOKEN_PROGRAM }
        .invoke_signed(&[Signer::from(&sol_seeds), Signer::from(&wsol_seeds)])?;
    InitializeAccount3 { account: wsol, mint: wsol_mint, owner: sol.key() }.invoke()?;

    // Raydium CPMM: token_0 < token_1
    let ours_first = c.mint < WSOL_MINT;
    let (m0, m1, t0, t1, a0, a1) = if ours_first { (mint, wsol_mint, tok, wsol, pool_tok, pool_sol) } else { (wsol_mint, mint, wsol, tok, pool_sol, pool_tok) };
    // only Raydium's own pool for this config and these two mints (never a pool account someone else picked)
    let (pk, _) = find_program_address(&[b"pool", amm_config.key(), m0.key(), m1.key()], &RAYDIUM_CPMM);
    key_is(pool_state, &pk)?;
    if pool_state.data_len() > 0 {
        if pool_state.owner() != &RAYDIUM_CPMM { return Err(KxError::BadAccount.into()); }
        join_pool(&c, payer, sol, tok, mint, wsol, amm_config, ray_auth, pool_state, lp_mint, lp_ata, vault0, vault1, observation,
            m0, m1, t0, t1, a0, a1, token_prog, token22, ata_prog, system_prog, &sol_seeds)?;
        return finish(payer, sol, tok, mint, wsol, lp_ata, lp_mint, &sol_seeds, &rent, false);
    }
    let mut ixd = [0u8; 32];
    ixd[..8].copy_from_slice(&[0xaf, 0xaf, 0x6d, 0x1f, 0x0d, 0x98, 0x9b, 0xed]); // sha256("global:initialize")[..8]
    ixd[8..16].copy_from_slice(&a0.to_le_bytes());
    ixd[16..24].copy_from_slice(&a1.to_le_bytes());
    // open_time = 0 (open now)
    let metas = [
        AccountMeta::writable_signer(sol.key()),
        AccountMeta::readonly(amm_config.key()),
        AccountMeta::readonly(ray_auth.key()),
        AccountMeta::writable(pool_state.key()),
        AccountMeta::readonly(m0.key()),
        AccountMeta::readonly(m1.key()),
        AccountMeta::writable(lp_mint.key()),
        AccountMeta::writable(t0.key()),
        AccountMeta::writable(t1.key()),
        AccountMeta::writable(lp_ata.key()),
        AccountMeta::writable(vault0.key()),
        AccountMeta::writable(vault1.key()),
        AccountMeta::writable(pool_fee.key()),
        AccountMeta::writable(observation.key()),
        AccountMeta::readonly(token_prog.key()),
        AccountMeta::readonly(token_prog.key()),
        AccountMeta::readonly(token_prog.key()),
        AccountMeta::readonly(ata_prog.key()),
        AccountMeta::readonly(system_prog.key()),
        AccountMeta::readonly(rent_acc.key()),
    ];
    let ix = Instruction { program_id: &RAYDIUM_CPMM, accounts: &metas, data: &ixd[..32] };
    slice_invoke_signed(&ix, &[sol, amm_config, ray_auth, pool_state, m0, m1, lp_mint, t0, t1, lp_ata, vault0, vault1, pool_fee,
        observation, token_prog, token_prog, token_prog, ata_prog, system_prog, rent_acc], &[Signer::from(&sol_seeds)])?;
    finish(payer, sol, tok, mint, wsol, lp_ata, lp_mint, &sol_seeds, &rent, true)
}

/// after the pool holds the liquidity: lock the LP for good, burn the unused tokens, unwrap what is left of the SOL, and
/// pay what the reserve did not use to the migrator.
/// burn_lp: in a pool the curve created it owns all the LP, so burning it locks the liquidity. In a pool someone else
/// created, burning would hand the curve's share to the other LP holders, so the LP stays in the curve's vault account
/// instead: this program has no instruction that can ever move it, so it is locked just the same.
fn finish(payer: &AccountInfo, sol: &AccountInfo, tok: &AccountInfo, mint: &AccountInfo, wsol: &AccountInfo, lp_ata: &AccountInfo,
    lp_mint: &AccountInfo, sol_seeds: &[Seed], rent: &Rent, burn_lp: bool) -> ProgramResult {
    let sol_seeds = sol_seeds;
    // burn every LP token the pool gave us: the liquidity can never be pulled
    let lp_amount = {
        let d = lp_ata.try_borrow_data()?;
        if d.len() < 72 || d[32..64] != *sol.key() || d[0..32] != *lp_mint.key() { return Err(KxError::BadAccount.into()); }
        rd64(&d, 64)
    };
    if lp_amount == 0 { return Err(KxError::Math.into()); }
    if burn_lp { Burn { account: lp_ata, mint: lp_mint, authority: sol, amount: lp_amount }.invoke_signed(&[Signer::from(sol_seeds)])?; }
    // burn the tokens the pool did not need
    let left = { let d = tok.try_borrow_data()?; rd64(&d, 64) };
    if left > 0 { Burn { account: tok, mint, authority: sol, amount: left }.invoke_signed(&[Signer::from(sol_seeds)])?; }
    // whatever the reserve did not use pays the migrator (the vault keeps its rent-exempt minimum)
    // SOL that could not be paired (only after joining a pool someone priced badly) comes back from the wrapped account
    let w_left = { let d = wsol.try_borrow_data()?; if d.len() >= 72 { rd64(&d, 64) } else { 0 } };
    if wsol.data_len() > 0 && w_left > 0 {
        CloseAccount { account: wsol, destination: sol, authority: sol }.invoke_signed(&[Signer::from(sol_seeds)])?;
    }
    // the migrator gets at most the unused part of MIGRATION_RESERVE; any SOL a joined pool could not pair stays
    // locked in the vault (this program has no instruction that can move it), so nobody can profit from a pre-made pool
    let keep = rent.minimum_balance(0);
    let mut spare = sol.lamports().saturating_sub(keep);
    if spare > MIGRATION_RESERVE { spare = MIGRATION_RESERVE; }
    if spare > 0 { SolTransfer { from: sol, to: payer, lamports: spare }.invoke_signed(&[Signer::from(sol_seeds)])?; }
    Ok(())
}

fn tok_amount(acc: &AccountInfo) -> Result<u64, ProgramError> {
    let d = acc.try_borrow_data()?;
    if d.len() < 72 { return Err(KxError::BadAccount.into()); }
    Ok(rd64(&d, 64))
}
fn isqrt(n: u128) -> u128 {
    if n < 2 { return n; }
    let mut x = n; let mut y = (x + 1) / 2;
    while y < x { x = y; y = (x + n / x) / 2; }
    x
}

/// Raydium pool reserves without the fees it holds for the protocol, the fund and the creator (PoolState layout)
fn pool_reserves(pool_state: &AccountInfo, vault0: &AccountInfo, vault1: &AccountInfo) -> Result<(u64, u64, u64), ProgramError> {
    let d = pool_state.try_borrow_data()?;
    if d.len() < 413 || d[72..104] != *vault0.key() || d[104..136] != *vault1.key() { return Err(KxError::BadAccount.into()); }
    let f0 = rd64(&d, 341) as u128 + rd64(&d, 357) as u128 + rd64(&d, 397) as u128;
    let f1 = rd64(&d, 349) as u128 + rd64(&d, 365) as u128 + rd64(&d, 405) as u128;
    let lp_supply = rd64(&d, 333);
    drop(d);
    let r0 = (tok_amount(vault0)? as u128).checked_sub(f0).ok_or(KxError::Math)? as u64;
    let r1 = (tok_amount(vault1)? as u128).checked_sub(f1).ok_or(KxError::Math)? as u64;
    Ok((r0, r1, lp_supply))
}
/// how far the pool's price r1/r0 is from the curve's a1/a0, in bps
fn price_gap_bps(r0: u64, r1: u64, a0: u64, a1: u64) -> u128 {
    let x = r1 as u128 * a0 as u128; let y = r0 as u128 * a1 as u128;
    let d = if x > y { x - y } else { y - x };
    if y == 0 { return u128::MAX; }
    d * BPS / y
}

/// Someone created the Raydium pool before the migration. Instead of failing (which would lock the SOL), trade the pool
/// back to the curve's price with the curve's own funds, then deposit at that price. A bad price only costs whoever set it.
fn join_pool(c: &Curve, _payer: &AccountInfo, sol: &AccountInfo, _tok: &AccountInfo, mint: &AccountInfo, wsol: &AccountInfo,
    amm_config: &AccountInfo, ray_auth: &AccountInfo, pool_state: &AccountInfo, lp_mint: &AccountInfo, lp_ata: &AccountInfo,
    vault0: &AccountInfo, vault1: &AccountInfo, observation: &AccountInfo, m0: &AccountInfo, m1: &AccountInfo,
    t0: &AccountInfo, t1: &AccountInfo, a0: u64, a1: u64, token_prog: &AccountInfo, token22: &AccountInfo, ata_prog: &AccountInfo,
    system_prog: &AccountInfo, sol_seeds: &[Seed]) -> ProgramResult {
    let _ = (c, mint, wsol);
    {
        let d = pool_state.try_borrow_data()?;
        if d.len() < 413 || d[8..40] != *amm_config.key() || d[136..168] != *lp_mint.key() || d[168..200] != *m0.key()
            || d[200..232] != *m1.key() || d[296..328] != *observation.key() { return Err(KxError::BadAccount.into()); }
    }
    let (r0, r1, _) = pool_reserves(pool_state, vault0, vault1)?;
    if r0 == 0 || r1 == 0 { return Err(KxError::Math.into()); }
    if price_gap_bps(r0, r1, a0, a1) > JOIN_TOLERANCE_BPS {
        // constant product: the reserve of the side we add must reach sqrt(k * a_in / a_out)
        let fee_rate = { let d = amm_config.try_borrow_data()?; if d.len() < 20 { return Err(KxError::BadAccount.into()); } rd64(&d, 12) as u128 };
        let k = r0 as u128 * r1 as u128;
        let zero_in = (r0 as u128) * (a1 as u128) < (r1 as u128) * (a0 as u128); // token_0 is too scarce in the pool: add token_0
        let (r_in, a_in, a_out) = if zero_in { (r0, a0, a1) } else { (r1, a1, a0) };
        let target = isqrt(k.checked_mul(a_in as u128).ok_or(KxError::Math)? / a_out as u128);
        let net = target.checked_sub(r_in as u128).ok_or(KxError::Math)?;
        let amount_in = (net * 1_000_000 / (1_000_000 - fee_rate) + 1) as u64;
        let (tin, tout, vin, vout, min_, mout) = if zero_in { (t0, t1, vault0, vault1, m0, m1) } else { (t1, t0, vault1, vault0, m1, m0) };
        if amount_in > tok_amount(tin)? { return Err(KxError::Math.into()); } // pool too big to correct: use another config
        let mut ixd = [0u8; 24];
        ixd[..8].copy_from_slice(&[0x8f, 0xbe, 0x5a, 0xda, 0xc4, 0x1e, 0x33, 0xde]); // sha256("global:swap_base_input")[..8]
        ixd[8..16].copy_from_slice(&amount_in.to_le_bytes());
        // minimum_amount_out 0: the price is checked right after, in the same transaction
        let metas = [
            AccountMeta::writable_signer(sol.key()), AccountMeta::readonly(ray_auth.key()), AccountMeta::readonly(amm_config.key()),
            AccountMeta::writable(pool_state.key()), AccountMeta::writable(tin.key()), AccountMeta::writable(tout.key()),
            AccountMeta::writable(vin.key()), AccountMeta::writable(vout.key()), AccountMeta::readonly(token_prog.key()),
            AccountMeta::readonly(token_prog.key()), AccountMeta::readonly(min_.key()), AccountMeta::readonly(mout.key()),
            AccountMeta::writable(observation.key()),
        ];
        let ix = Instruction { program_id: &RAYDIUM_CPMM, accounts: &metas, data: &ixd };
        slice_invoke_signed(&ix, &[sol, ray_auth, amm_config, pool_state, tin, tout, vin, vout, token_prog, token_prog, min_, mout, observation],
            &[Signer::from(sol_seeds)])?;
    }
    let (r0, r1, lp_supply) = pool_reserves(pool_state, vault0, vault1)?;
    if price_gap_bps(r0, r1, a0, a1) > JOIN_TOLERANCE_BPS { return Err(KxError::Slippage.into()); }
    // the LP account (Raydium only creates it in initialize)
    let ata_ix = Instruction { program_id: &ATA_PROGRAM, data: &[1u8], accounts: &[
        AccountMeta::writable_signer(sol.key()), AccountMeta::writable(lp_ata.key()), AccountMeta::readonly(sol.key()),
        AccountMeta::readonly(lp_mint.key()), AccountMeta::readonly(system_prog.key()), AccountMeta::readonly(token_prog.key())] };
    slice_invoke_signed(&ata_ix, &[sol, lp_ata, sol, lp_mint, system_prog, token_prog, ata_prog], &[Signer::from(sol_seeds)])?;
    // deposit everything the pool's price allows (Raydium rounds the amounts up, so one LP unit of margin)
    let h0 = tok_amount(t0)?; let h1 = tok_amount(t1)?;
    let l0 = h0 as u128 * lp_supply as u128 / r0 as u128; let l1 = h1 as u128 * lp_supply as u128 / r1 as u128;
    let lp = (if l0 < l1 { l0 } else { l1 }).saturating_sub(1) as u64;
    if lp == 0 { return Err(KxError::Math.into()); }
    let mut ixd = [0u8; 32];
    ixd[..8].copy_from_slice(&[0xf2, 0x23, 0xc6, 0x89, 0x52, 0xe1, 0xf2, 0xb6]); // sha256("global:deposit")[..8]
    ixd[8..16].copy_from_slice(&lp.to_le_bytes());
    ixd[16..24].copy_from_slice(&h0.to_le_bytes());
    ixd[24..32].copy_from_slice(&h1.to_le_bytes());
    let metas = [
        AccountMeta::writable_signer(sol.key()), AccountMeta::readonly(ray_auth.key()), AccountMeta::writable(pool_state.key()),
        AccountMeta::writable(lp_ata.key()), AccountMeta::writable(t0.key()), AccountMeta::writable(t1.key()),
        AccountMeta::writable(vault0.key()), AccountMeta::writable(vault1.key()), AccountMeta::readonly(token_prog.key()),
        AccountMeta::readonly(token22.key()), AccountMeta::readonly(m0.key()), AccountMeta::readonly(m1.key()), AccountMeta::writable(lp_mint.key()),
    ];
    let ix = Instruction { program_id: &RAYDIUM_CPMM, accounts: &metas, data: &ixd };
    slice_invoke_signed(&ix, &[sol, ray_auth, pool_state, lp_ata, t0, t1, vault0, vault1, token_prog, token22, m0, m1, lp_mint],
        &[Signer::from(sol_seeds)])?;
    Ok(())
}
