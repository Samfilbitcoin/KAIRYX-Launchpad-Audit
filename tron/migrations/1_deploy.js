const KxLaunchFactory = artifacts.require("KxLaunchFactory");
module.exports = function (deployer) {
  const need = k => { const v = process.env[k]; if (!v) throw new Error("missing env " + k); return v };
  deployer.deploy(KxLaunchFactory, need("FEE_WALLET"), need("DEX_FACTORY"), need("WTRX"), need("VIRTUAL_NATIVE"));
};
