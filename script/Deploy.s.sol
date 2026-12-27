// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {KxLaunchFactory} from "../src/KxLaunchFactory.sol";

interface Vm {
    function envAddress(string calldata) external view returns (address);
    function envUint(string calldata) external view returns (uint256);
    function startBroadcast() external;
    function stopBroadcast() external;
}

/// Deploys one KxLaunchFactory. TESTNET FIRST; mainnet only after an external security review.
///   FEE_WALLET=0x00D0E58C1ec681b22896Db685B5BcEDFc628815f DEX_FACTORY=0x… WETH=0x… VIRTUAL_NATIVE=<wei> \
///   forge script script/Deploy.s.sol --rpc-url <testnet rpc> --broadcast --account <your keystore>
contract Deploy {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function run() external returns (KxLaunchFactory f) {
        address fee = vm.envAddress("FEE_WALLET");
        address dex = vm.envAddress("DEX_FACTORY");
        address weth = vm.envAddress("WETH");
        uint256 vn = vm.envUint("VIRTUAL_NATIVE");
        vm.startBroadcast();
        f = new KxLaunchFactory(fee, dex, weth, vn);
        vm.stopBroadcast();
    }
}
