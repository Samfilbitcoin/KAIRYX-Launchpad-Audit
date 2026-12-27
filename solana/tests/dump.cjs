const { Connection, PublicKey } = require('@solana/web3.js'); const fs = require('fs');
const c = new Connection('https://api.mainnet-beta.solana.com', 'confirmed');
(async () => {
  for (const [name, id] of [['raydium_cpmm','CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C'],['metaplex','metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s']]) {
    const p = await c.getAccountInfo(new PublicKey(id));
    const pd = new PublicKey(p.data.slice(4, 36));
    const d = await c.getAccountInfo(pd);
    fs.writeFileSync(__dirname + `/fixtures/${name}.so`, d.data.slice(45)); console.log(name, d.data.length);
  }
  for (const [name, id] of [['amm_config','D4FPEruKEHrG5TenZ2mpDGEfu1iUvTiqBxvpU8HLBvC2'],['amm_config_8','EUZHCdd8H7nueb2wLpxUqyuemdbe8TUxfCWcxVfARvgw'],['pool_fee','DNXgeM9EiiaAbaWvwjHj9fQQLAX5ZsfHyvmYUNRAdNC8'],['wsol_mint','So11111111111111111111111111111111111111112']]) {
    const a = await c.getAccountInfo(new PublicKey(id));
    fs.writeFileSync(__dirname + `/fixtures/${name}.json`, JSON.stringify({ owner: a.owner.toBase58(), lamports: a.lamports, data: a.data.toString('base64'), executable: a.executable }));
    console.log(name, a.owner.toBase58(), a.data.length, a.lamports);
  }
})();
