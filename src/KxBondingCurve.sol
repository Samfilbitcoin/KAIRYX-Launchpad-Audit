// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IV2Pair, IWETH, IERC20Min} from "./interfaces.sol";

/// @title KAIRYX bonding curve (one per token)
/// @notice Constant-product curve on virtual reserves (pump.fun style).
///         - Fee is a constant 1% (100 bps) on every buy and every sell, and 1% of the
///           liquidity on migration. It is sent straight to FEE_WALLET, fixed at deploy.
///         - No owner, no admin, no withdraw, no mint. Users' funds can only leave through
///           sell() or migrate().
///         - When every curve token is sold, anyone can call migrate(): the native reserve
///           (minus 1%) and the reserved tokens are added to the V2 pair and the LP tokens
///           are minted to the dead address (burned forever).
///         - Anti-sniping: the creator's dev buy is capped at 3% of supply, and for the first
///           60 seconds after launch the curve sells at most 1% of supply per block and 10% in total
///           (all buyers together), so bots cannot grab the supply in the launch block.
contract KxBondingCurve {
    uint256 public constant FEE_BPS = 100; // 1%, cannot be changed
    uint256 private constant BPS = 10_000;
    address public constant DEAD = 0x000000000000000000000000000000000000dEaD;
    uint256 public constant SNIPE_WINDOW = 60;                     // seconds after launch
    uint256 public constant WINDOW_MAX_PER_BLOCK = 10_000_000e18;  // 1% of supply per block in the window
    uint256 public constant WINDOW_MAX_TOTAL = 100_000_000e18;    // 10% of supply in the whole window
    uint256 public constant DEV_BUY_MAX = 30_000_000e18;           // 3% of supply for the creator's buy

    address public immutable factory;
    address public immutable feeWallet;
    address public immutable weth;
    address public token;
    address public pair;

    uint256 public virtualNative;   // vN
    uint256 public virtualToken;    // vT
    uint256 public realNative;      // native held for traders
    uint256 public curveTokensLeft; // tokens still for sale on the curve
    uint256 public lpTokens;        // tokens reserved for the DEX pool
    bool public complete;           // curve sold out, waiting for migrate()
    bool public migrated;
    uint256 public launchTime;
    uint256 private windowBlock;
    uint256 private windowBought;
    uint256 public windowTotal;
    uint256 public pendingFee;      // fees the fee wallet refused; anyone can push them with flushFee()

    uint256 private lock = 1;

    event Trade(address indexed trader, bool isBuy, uint256 nativeAmount, uint256 tokenAmount, uint256 fee, uint256 vN, uint256 vT, uint256 realNative);
    event Complete(uint256 realNative);
    event FeeDeferred(uint256 amount, uint256 pendingFee);
    event Migrated(address indexed pair, uint256 nativeToPool, uint256 tokensToPool, uint256 fee, uint256 tokensBurned, uint256 liquidity);

    error Locked();
    error OnlyFactory();
    error Closed();
    error Slippage();
    error Zero();
    error NotComplete();
    error SendFailed();
    error AntiSnipe();
    error DevBuyTooBig();

    modifier nonReentrant() {
        if (lock != 1) revert Locked();
        lock = 2;
        _;
        lock = 1;
    }

    constructor(address feeWallet_, address weth_, uint256 vN, uint256 vT, uint256 curveTokens, uint256 lpTokens_) {
        require(feeWallet_ != address(0) && weth_ != address(0), "cfg");
        factory = msg.sender;
        feeWallet = feeWallet_;
        weth = weth_;
        virtualNative = vN;
        virtualToken = vT;
        curveTokensLeft = curveTokens;
        lpTokens = lpTokens_;
    }

    /// @dev called once by the factory, right after the token is deployed
    function init(address token_, address pair_) external {
        if (msg.sender != factory || token != address(0) || token_ == address(0) || pair_ == address(0)) revert OnlyFactory();
        token = token_;
        pair = pair_;
        launchTime = block.timestamp;
    }

    // ---------------- quotes ----------------

    /// @notice returns tokensOut, fee, used (gross incl. fee) and refund
    function quoteBuy(uint256 nativeIn) public view returns (uint256 tokensOut, uint256 fee, uint256 used, uint256 refund) {
        fee = nativeIn * FEE_BPS / BPS;
        uint256 net = nativeIn - fee;
        tokensOut = virtualToken - (virtualNative * virtualToken) / (virtualNative + net);
        used = nativeIn;
        if (tokensOut >= curveTokensLeft) {
            // last buy: take only what is left, refund the rest
            tokensOut = curveTokensLeft;
            uint256 netNeeded = _ceilDiv(virtualNative * virtualToken, virtualToken - tokensOut) - virtualNative;
            fee = _ceilDiv(netNeeded * FEE_BPS, BPS - FEE_BPS);
            used = netNeeded + fee;
            if (used > nativeIn) { used = nativeIn; fee = nativeIn - netNeeded; }
            refund = nativeIn - used;
        }
    }

    /// @notice returns nativeOut (after fee) and fee
    function quoteSell(uint256 tokensIn) public view returns (uint256 nativeOut, uint256 fee) {
        uint256 gross = virtualNative - (virtualNative * virtualToken) / (virtualToken + tokensIn);
        if (gross > realNative) gross = realNative;
        fee = gross * FEE_BPS / BPS;
        nativeOut = gross - fee;
    }

    // ---------------- trading ----------------

    function buy(uint256 minTokensOut) external payable returns (uint256) {
        return _buy(msg.sender, minTokensOut, false);
    }

    /// @dev used by the factory for the optional dev buy at creation
    function buyFor(address to, uint256 minTokensOut) external payable returns (uint256) {
        if (msg.sender != factory) revert OnlyFactory();
        return _buy(to, minTokensOut, true);
    }

    function _buy(address to, uint256 minOut, bool dev) internal nonReentrant returns (uint256 out) {
        if (complete) revert Closed();
        if (msg.value == 0) revert Zero();
        (uint256 o, uint256 fee, uint256 used, uint256 refund) = quoteBuy(msg.value);
        if (o == 0 || o < minOut) revert Slippage();
        if (dev) {
            if (o > DEV_BUY_MAX) revert DevBuyTooBig();
            windowTotal += o; // the creator's buy counts toward the 10% window cap
        } else if (block.timestamp < launchTime + SNIPE_WINDOW) {
            if (windowBlock != block.number) { windowBlock = block.number; windowBought = 0; }
            windowBought += o;
            windowTotal += o;
            if (windowBought > WINDOW_MAX_PER_BLOCK || windowTotal > WINDOW_MAX_TOTAL) revert AntiSnipe();
        }
        out = o;
        uint256 net = used - fee;
        virtualNative += net;
        virtualToken -= o;
        realNative += net;
        curveTokensLeft -= o;
        if (!IERC20Min(token).transfer(to, o)) revert SendFailed();
        _payFee(fee);
        if (refund > 0) _send(msg.sender, refund); // the factory forwards a dev-buy refund to the creator
        emit Trade(to, true, used, o, fee, virtualNative, virtualToken, realNative);
        if (curveTokensLeft == 0) { complete = true; emit Complete(realNative); }
    }

    function sell(uint256 tokensIn, uint256 minNativeOut) external nonReentrant returns (uint256 out) {
        if (complete) revert Closed();
        if (tokensIn == 0) revert Zero();
        (uint256 o, uint256 fee) = quoteSell(tokensIn);
        if (o == 0 || o < minNativeOut) revert Slippage();
        // pull tokens first (token has no hooks, no fee-on-transfer)
        uint256 before = IERC20Min(token).balanceOf(address(this));
        (bool ok, bytes memory r) = token.call(abi.encodeWithSignature("transferFrom(address,address,uint256)", msg.sender, address(this), tokensIn));
        if (!ok || (r.length > 0 && !abi.decode(r, (bool)))) revert SendFailed();
        if (IERC20Min(token).balanceOf(address(this)) - before != tokensIn) revert SendFailed();
        uint256 gross = o + fee;
        virtualNative -= gross;
        virtualToken += tokensIn;
        realNative -= gross;
        curveTokensLeft += tokensIn;
        out = o;
        _payFee(fee);
        _send(msg.sender, o);
        emit Trade(msg.sender, false, o, tokensIn, fee, virtualNative, virtualToken, realNative);
    }

    // ---------------- migration ----------------

    /// @notice Anyone can call once the curve is sold out.
    function migrate() external nonReentrant {
        if (!complete) revert NotComplete();
        if (migrated) revert Closed();
        migrated = true;

        uint256 nat = realNative;
        uint256 fee = nat * FEE_BPS / BPS;
        uint256 toPool = nat - fee;
        realNative = 0;

        // match the pool price to the curve's final price: tokens = native * vT / vN
        uint256 tPool = toPool * virtualToken / virtualNative;
        if (tPool > lpTokens) tPool = lpTokens;
        uint256 burn = lpTokens - tPool;
        lpTokens = 0;

        _payFee(fee);
        // Celo: the native coin is itself an ERC-20 (no wrapper), so it is sent as a token transfer
        if (block.chainid != 42220 && block.chainid != 11142220) IWETH(weth).deposit{value: toPool}();
        if (!IWETH(weth).transfer(pair, toPool)) revert SendFailed();
        if (!IERC20Min(token).transfer(pair, tPool)) revert SendFailed();
        if (burn > 0 && !IERC20Min(token).transfer(DEAD, burn)) revert SendFailed();
        // mint() only counts what was just sent; any WETH someone "donated" earlier stays in the
        // reserves untouched, so the pool cannot be blocked or skewed against holders.
        uint256 liq = IV2Pair(pair).mint(DEAD);
        emit Migrated(pair, toPool, tPool, fee, burn, liq);
    }

    // ---------------- utils ----------------

    /// @notice Sends fees the fee wallet refused earlier. Callable by anyone; trading never waits on it.
    function flushFee() external nonReentrant {
        uint256 v = pendingFee;
        pendingFee = 0;
        _send(feeWallet, v);
    }

    // A refusing fee wallet must never freeze trading or migration: keep the fee here instead.
    function _payFee(uint256 v) internal {
        if (v == 0) return;
        (bool ok,) = payable(feeWallet).call{value: v}("");
        if (!ok) { pendingFee += v; emit FeeDeferred(v, pendingFee); }
    }

    function _send(address to, uint256 v) internal {
        if (v == 0) return;
        (bool ok,) = payable(to).call{value: v}("");
        if (!ok) revert SendFailed();
    }

    function _ceilDiv(uint256 a, uint256 b) internal pure returns (uint256) {
        return a == 0 ? 0 : (a - 1) / b + 1;
    }

    receive() external payable { revert(); }
}
