// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {KxLaunchFactory} from "../src/KxLaunchFactory.sol";
import {KxBondingCurve} from "../src/KxBondingCurve.sol";
import {KxLaunchToken} from "../src/KxLaunchToken.sol";
import {MockWETH, MockV2Factory, MockPair, ToggleSink} from "./mocks.sol";

interface Vm {
    function deal(address, uint256) external;
    function prank(address) external;
    function startPrank(address) external;
    function stopPrank() external;
    function expectRevert(bytes4) external;
    function expectRevert() external;
    function warp(uint256) external;
    function roll(uint256) external;
}

contract KxLaunchTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    KxLaunchFactory f; MockWETH weth; MockV2Factory dex;
    address fee = address(0xFEE);
    address alice = address(0xA11CE);
    address bob = address(0xB0B);
    uint256 constant VN = 30 ether;

    function setUp() public {
        weth = new MockWETH(); dex = new MockV2Factory();
        f = new KxLaunchFactory(fee, address(dex), address(weth), VN);
        vm.deal(alice, 1000 ether); vm.deal(bob, 1000 ether);
    }

    function _new(uint256 dev) internal returns (KxLaunchToken t, KxBondingCurve c) {
        vm.prank(alice);
        (address a, address b) = f.create{value: dev}("Moon Cat", "MCAT", 0);
        t = KxLaunchToken(a); c = KxBondingCurve(payable(b));
        vm.warp(block.timestamp + 61); // past the anti-snipe window
    }

    function _newFresh() internal returns (KxBondingCurve c) {
        vm.prank(alice);
        (, address b) = f.create("Moon Cat", "MCAT", 0);
        c = KxBondingCurve(payable(b));
    }

    function test_antiSnipeCapsLaunchBlock() public {
        KxBondingCurve c = _newFresh();
        vm.prank(bob); vm.expectRevert(KxBondingCurve.AntiSnipe.selector); c.buy{value: 1 ether}(0);
        vm.prank(bob); c.buy{value: 0.005 ether}(0);           // small buy is fine
        vm.roll(block.number + 1); vm.warp(block.timestamp + 2);
        vm.prank(bob); c.buy{value: 0.005 ether}(0);           // next block, new allowance
        vm.warp(c.launchTime() + 60);
        vm.prank(bob); c.buy{value: 1 ether}(0);               // window over
    }

    function test_antiSnipeSharedAcrossBuyers() public {
        KxBondingCurve c = _newFresh();
        vm.prank(bob); c.buy{value: 0.2 ether}(0);   // ~7M tokens
        vm.prank(alice); vm.expectRevert(KxBondingCurve.AntiSnipe.selector); c.buy{value: 0.2 ether}(0); // together > 1%
    }

    function test_antiSnipeWindowTotal10pct() public {
        KxBondingCurve c = _newFresh();
        uint256 bought; uint256 bn = block.number; uint256 ts = block.timestamp;
        for (uint256 i = 0; i < 20; i++) {
            bn += 1; ts += 2; vm.roll(bn); vm.warp(ts);
            vm.prank(bob);
            try c.buy{value: 0.25 ether}(0) returns (uint256 o) { bought += o; } catch { break; }
        }
        require(bought <= 100_000_000e18, "over 10%"); require(bought > 80_000_000e18, "under 8%");
        vm.warp(c.launchTime() + 60);
        vm.prank(bob); c.buy{value: 5 ether}(0); // open after the window
    }

    function test_devBuyCapped() public {
        vm.prank(alice); vm.expectRevert(KxBondingCurve.DevBuyTooBig.selector); f.create{value: 5 ether}("Moon Cat", "MCAT", 0);
    }

    function eq(uint256 a, uint256 b, string memory m) internal pure { require(a == b, m); }

    function test_createIsFree() public {
        uint256 b0 = alice.balance;
        (KxLaunchToken t, KxBondingCurve c) = _new(0);
        eq(alice.balance, b0, "no fee on create");
        eq(fee.balance, 0, "fee wallet untouched");
        eq(t.balanceOf(address(c)), 1_000_000_000e18, "supply on curve");
        require(t.pair() != address(0), "pair");
        eq(c.FEE_BPS(), 100, "1%");
    }

    function test_devBuyPaysOnePercent() public {
        (KxLaunchToken t,) = _new(0.03 ether);
        eq(fee.balance, 0.0003 ether, "1% of dev buy");
        require(t.balanceOf(alice) > 0, "dev got tokens");
    }

    function test_buySellFees() public {
        (KxLaunchToken t, KxBondingCurve c) = _new(0);
        vm.prank(bob); uint256 got = c.buy{value: 2 ether}(0);
        eq(fee.balance, 0.02 ether, "buy fee 1%");
        eq(t.balanceOf(bob), got, "tokens");
        (uint256 q, uint256 qf) = c.quoteSell(got);
        vm.startPrank(bob); t.approve(address(c), got); uint256 out = c.sell(got, 0); vm.stopPrank();
        eq(out, q, "quote matches");
        eq(fee.balance, 0.02 ether + qf, "sell fee");
        require(qf * 100 >= (out + qf) * 1 - 1 && qf <= (out + qf) / 100 + 1, "sell fee is 1%");
        require(c.realNative() <= 1, "reserve back to ~0");
    }

    function test_slippage() public {
        (, KxBondingCurve c) = _new(0);
        vm.prank(bob); vm.expectRevert(KxBondingCurve.Slippage.selector); c.buy{value: 1 ether}(type(uint256).max);
    }

    function test_pairLockedBeforeMigration() public {
        (KxLaunchToken t, KxBondingCurve c) = _new(0);
        vm.prank(bob); c.buy{value: 1 ether}(0);
        address p = t.pair();
        vm.prank(bob); vm.expectRevert(KxLaunchToken.PairLocked.selector); t.transfer(p, 1);
    }

    function test_noMigrateBeforeComplete() public {
        (, KxBondingCurve c) = _new(0);
        vm.expectRevert(KxBondingCurve.NotComplete.selector); c.migrate();
    }

    /// M-1: a fee wallet that refuses native coin must not freeze buys, sells or migration
    function test_refusingFeeWalletDoesNotFreeze() public {
        ToggleSink sink = new ToggleSink();
        KxLaunchFactory g = new KxLaunchFactory(address(sink), address(dex), address(weth), VN);
        vm.prank(alice);
        (address a, address b) = g.create("Moon Cat", "MCAT", 0);
        KxLaunchToken t = KxLaunchToken(a); KxBondingCurve c = KxBondingCurve(payable(b));
        vm.warp(block.timestamp + 61);
        vm.prank(bob); c.buy{value: 1 ether}(0);
        uint256 p1 = c.pendingFee();
        require(p1 > 0, "fee deferred");
        uint256 bal = t.balanceOf(bob);
        vm.prank(bob); t.approve(address(c), bal / 2);
        vm.prank(bob); c.sell(bal / 2, 0);
        require(c.pendingFee() > p1, "sell fee deferred");
        eq(address(c).balance, c.realNative() + c.pendingFee(), "balance = traders + pending fee");
        vm.prank(bob); c.buy{value: 500 ether}(0);
        require(c.complete(), "complete");
        vm.prank(address(0xCAFE)); c.migrate();
        require(c.migrated(), "migrated while wallet refuses");
        uint256 pend = c.pendingFee();
        eq(address(c).balance, pend, "only pending fee left");
        vm.expectRevert(); c.flushFee();            // still refusing: flush reverts, nothing lost
        eq(c.pendingFee(), pend, "kept");
        sink.setOpen(true);
        vm.prank(address(0xCAFE)); c.flushFee();
        eq(c.pendingFee(), 0, "flushed");
        eq(address(sink).balance, pend, "fee wallet paid");
        eq(address(c).balance, 0, "curve empty");
    }

    function test_fullCurveAndMigration() public {
        (KxLaunchToken t, KxBondingCurve c) = _new(0);
        uint256 b0 = bob.balance;
        vm.prank(bob); c.buy{value: 500 ether}(0);
        require(c.complete(), "complete");
        eq(c.curveTokensLeft(), 0, "sold out");
        uint256 spent = b0 - bob.balance;
        require(spent < 500 ether, "refund of the excess");
        uint256 nat = c.realNative();
        uint256 feeBefore = fee.balance;
        // trading closes, anyone can migrate
        vm.prank(bob); vm.expectRevert(KxBondingCurve.Closed.selector); c.buy{value: 1 ether}(0);
        vm.prank(address(0xCAFE)); c.migrate();
        require(c.migrated(), "migrated");
        eq(fee.balance - feeBefore, nat / 100, "migration fee 1% of liquidity");
        MockPair p = MockPair(t.pair());
        eq(weth.balanceOf(address(p)), nat - nat / 100, "native to pool");
        require(p.balanceOf(c.DEAD()) > 0, "LP burned to dead");
        eq(address(c).balance, 0, "curve empty");
        eq(t.balanceOf(address(c)), 0, "no tokens left in curve");
        // after migration anyone can trade on the pair
        vm.prank(bob); t.transfer(address(p), 1);
        vm.expectRevert(KxBondingCurve.Closed.selector); c.migrate();
    }

    function test_donatedWethDoesNotBlockMigration() public {
        (KxLaunchToken t, KxBondingCurve c) = _new(0);
        address p = t.pair();
        vm.prank(bob); weth.deposit{value: 5 ether}();
        vm.prank(bob); weth.transfer(p, 5 ether);
        MockPair(p).sync();
        vm.prank(bob); c.buy{value: 500 ether}(0);
        c.migrate();
        require(c.migrated(), "migrated despite donation");
    }

    function test_noOwnerSurface() public {
        (, KxBondingCurve c) = _new(0);
        vm.prank(alice); vm.expectRevert(KxBondingCurve.OnlyFactory.selector); c.init(address(1), address(2));
        vm.prank(alice); vm.expectRevert(KxBondingCurve.OnlyFactory.selector); c.buyFor{value: 1 ether}(alice, 0);
    }

    function test_badName() public {
        vm.expectRevert(KxLaunchFactory.BadName.selector); f.create("", "X", 0);
        vm.expectRevert(KxLaunchFactory.BadName.selector); f.create("A", "TOOLONGSYMBOL", 0);
    }

    function testFuzz_buySellNeverDrainsMore(uint96 a) public {
        uint256 amt = uint256(a) % 100 ether + 1e9;
        (KxLaunchToken t, KxBondingCurve c) = _new(0);
        vm.prank(alice); c.buy{value: 50 ether}(0);
        uint256 cb = address(c).balance;
        vm.prank(bob); uint256 got = c.buy{value: amt}(0);
        if (c.complete()) return;
        vm.startPrank(bob); t.approve(address(c), got); uint256 out = c.sell(got, 0); vm.stopPrank();
        require(out <= amt, "round trip cannot profit");
        require(address(c).balance >= cb - 1e6, "other holders' native stays");
        require(address(c).balance == c.realNative(), "accounting");
    }

    /// buy of any size, including the one that sells out the curve: fee is exactly 1% of what was used,
    /// the overpay is refunded, and the contract balance always equals realNative
    function testFuzz_buyAnySize(uint96 a, uint96 pre) public {
        uint256 amt = uint256(a) % 200 ether + 1;
        uint256 p0 = uint256(pre) % 80 ether;
        (KxLaunchToken t, KxBondingCurve c) = _new(0);
        if (p0 > 0) { vm.prank(alice); c.buy{value: p0}(0); }
        uint256 fee0 = fee.balance; uint256 b0 = bob.balance; uint256 left0 = c.curveTokensLeft();
        (uint256 qOut, uint256 qFee, uint256 used, uint256 refund) = c.quoteBuy(amt);
        if (qOut == 0) return;
        vm.prank(bob); uint256 got = c.buy{value: amt}(0);
        eq(got, qOut, "quote = result");
        eq(t.balanceOf(bob), got, "tokens delivered");
        eq(fee.balance - fee0, qFee, "fee sent");
        require(qFee * 100 <= used + 99 && (qFee + 1) * 100 >= used, "fee is 1% of used (rounded up)");
        eq(used + refund, amt, "used + refund = paid");
        eq(b0 - bob.balance, used, "bob paid only used");
        require(got <= left0, "never more than the curve holds");
        eq(address(c).balance, c.realNative(), "accounting");
        if (got == left0) require(c.complete(), "sold out flag");
    }
}
