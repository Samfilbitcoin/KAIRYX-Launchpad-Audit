// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {KxLaunchFactory} from "../src/KxLaunchFactory.sol";
import {KxBondingCurve} from "../src/KxBondingCurve.sol";
import {KxLaunchToken} from "../src/KxLaunchToken.sol";

interface Vm {
    function deal(address, uint256) external;
    function warp(uint256) external;
    function prank(address) external;
    function envOr(string calldata, address) external view returns (address);
    function envOr(string calldata, uint256) external view returns (uint256);
}
interface IPairX { function getReserves() external view returns (uint112, uint112, uint32); function totalSupply() external view returns (uint256); function balanceOf(address) external view returns (uint256); function token0() external view returns (address); }
interface IRouterX { function swapExactETHForTokensSupportingFeeOnTransferTokens(uint256, address[] calldata, address, uint256) external payable; }

/// Runs against a REAL V2 DEX on a forked chain (skipped when FORK_DEX is not set):
///   FORK_DEX=<factory> FORK_WETH=<wrapped native> FORK_ROUTER=<router> forge test --match-contract KxForkTest --fork-url <rpc>
contract KxForkTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function test_fullLifecycleOnRealDex() public {
        address dex = vm.envOr("FORK_DEX", address(0));
        if (dex == address(0)) return; // not a fork run
        address weth = vm.envOr("FORK_WETH", address(0));
        address router = vm.envOr("FORK_ROUTER", address(0));
        uint256 vn = vm.envOr("FORK_VN", uint256(30 ether));
        address fee = address(0xFEE0); address alice = address(0xA11CE); address bob = address(0xB0B);
        vm.deal(alice, 10_000 ether); vm.deal(bob, 10_000 ether);

        KxLaunchFactory f = new KxLaunchFactory(fee, dex, weth, vn);
        vm.prank(alice);
        (address ta, address ca) = f.create{value: 0}("Fork Cat", "FCAT", 0);
        vm.warp(block.timestamp + 61); // past the anti-snipe window
        KxLaunchToken t = KxLaunchToken(ta); KxBondingCurve c = KxBondingCurve(payable(ca));
        require(fee.balance == 0, "create is free");

        vm.prank(bob); c.buy{value: 1 ether}(0);
        require(fee.balance == 0.01 ether, "1% buy fee");
        // buy the rest of the curve (refund of the overpay goes back to bob)
        vm.prank(bob); c.buy{value: vn * 3}(0);
        require(c.complete(), "sold out");
        uint256 before = fee.balance; uint256 rn = c.realNative();
        c.migrate(); // anyone
        require(c.migrated(), "migrated");
        require(fee.balance - before == rn / 100, "1% migration fee");

        IPairX p = IPairX(t.pair());
        (uint112 r0, uint112 r1,) = p.getReserves();
        require(r0 > 0 && r1 > 0, "pool seeded");
        require(p.balanceOf(address(0xdEaD)) > 0, "LP burned to dead");
        require(p.balanceOf(address(c)) == 0 && p.balanceOf(fee) == 0, "nobody keeps LP");
        require(t.balanceOf(address(c)) == 0, "curve emptied");
        // trading on the DEX works after migration
        if (router != address(0)) {
            address[] memory path = new address[](2); path[0] = weth; path[1] = ta;
            uint256 b0 = t.balanceOf(bob);
            vm.prank(bob); IRouterX(router).swapExactETHForTokensSupportingFeeOnTransferTokens{value: 0.1 ether}(0, path, bob, block.timestamp + 60);
            require(t.balanceOf(bob) > b0, "dex swap");
        }
    }
}
