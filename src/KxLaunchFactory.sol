// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {KxLaunchToken} from "./KxLaunchToken.sol";
import {KxBondingCurve} from "./KxBondingCurve.sol";

/// @title KAIRYX Launchpad factory (one per chain)
/// @notice Creating a token is free: no platform fee. The optional dev buy pays the normal 1% curve fee.
///         Every setting is immutable. There is no owner and no admin function.
contract KxLaunchFactory {
    uint256 public constant TOTAL_SUPPLY = 1_000_000_000e18;
    uint256 public constant CURVE_TOKENS = 793_100_000e18;
    uint256 public constant LP_TOKENS = 206_900_000e18;
    uint256 public constant VIRTUAL_TOKENS = 1_073_000_000e18;

    address public immutable feeWallet;
    address public immutable dexFactory;
    address public immutable weth;
    uint256 public immutable virtualNative;

    uint256 public tokenCount;

    event TokenCreated(address indexed token, address indexed curve, address indexed creator, address pair, string name, string symbol, uint256 devBuyTokens);

    error BadName();
    error SendFailed();

    constructor(address feeWallet_, address dexFactory_, address weth_, uint256 virtualNative_) {
        require(feeWallet_ != address(0) && dexFactory_ != address(0) && weth_ != address(0) && virtualNative_ > 0, "cfg");
        feeWallet = feeWallet_;
        dexFactory = dexFactory_;
        weth = weth_;
        virtualNative = virtualNative_;
    }

    /// @param minDevTokens slippage guard for the optional dev buy (send native with the call)
    function create(string calldata name, string calldata symbol, uint256 minDevTokens) external payable returns (address token, address curve) {
        uint256 nl = bytes(name).length;
        uint256 sl = bytes(symbol).length;
        if (nl == 0 || nl > 32 || sl == 0 || sl > 10) revert BadName();

        KxBondingCurve c = new KxBondingCurve(feeWallet, weth, virtualNative, VIRTUAL_TOKENS, CURVE_TOKENS, LP_TOKENS);
        KxLaunchToken t = new KxLaunchToken(name, symbol, TOTAL_SUPPLY, address(c), dexFactory, weth);
        address pair = t.lockPair();
        c.init(address(t), pair);
        token = address(t);
        curve = address(c);
        unchecked { tokenCount++; }

        uint256 got;
        if (msg.value > 0) {
            uint256 before = address(this).balance - msg.value; // anything already here is not the creator's
            got = c.buyFor{value: msg.value}(msg.sender, minDevTokens);
            uint256 bal = address(this).balance;
            uint256 back = bal > before ? bal - before : 0; // only this call's refund goes back
            if (back > 0) {
                (bool ok,) = payable(msg.sender).call{value: back}("");
                if (!ok) revert SendFailed();
            }
        }
        emit TokenCreated(token, curve, msg.sender, pair, name, symbol, got);
    }

    receive() external payable {}
}
