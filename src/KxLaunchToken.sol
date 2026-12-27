// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @title KAIRYX Launchpad token
/// @notice Fixed-supply ERC20. The whole supply is minted once, to its bonding curve.
///         No owner, no mint, no tax, no blacklist, no pause.
///         Until the curve migrates, nobody can send tokens to the DEX pair, so the pool
///         cannot be seeded at a fake price before the real liquidity arrives.
contract KxLaunchToken {
    string public name;
    string public symbol;
    uint8 public constant decimals = 18;
    uint256 public immutable totalSupply;
    address public immutable curve;
    address public pair;                // set once, right after deployment, by the factory
    address private immutable factory;

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    error PairLocked();
    error Balance();
    error Allowance();
    error PairSet();

    constructor(string memory n, string memory s, uint256 supply, address curve_, address dexFactory, address weth) {
        require(curve_ != address(0) && dexFactory != address(0) && weth != address(0), "cfg");
        name = n;
        symbol = s;
        totalSupply = supply;
        curve = curve_;
        factory = msg.sender;
        dex = dexFactory;
        wnative = weth;
        balanceOf[curve_] = supply;
        emit Transfer(address(0), curve_, supply);
    }

    address private immutable dex;
    address private immutable wnative;

    /// @notice Called once by the factory in the same transaction as the deployment. The pair is created
    ///         after the constructor because some V2 forks read the token (symbol/decimals) in createPair.
    function lockPair() external returns (address p) {
        if (msg.sender != factory || pair != address(0)) revert PairSet();
        p = IV2FactoryT(dex).getPair(address(this), wnative);
        if (p == address(0)) p = IV2FactoryT(dex).createPair(address(this), wnative);
        pair = p;
    }

    function approve(address spender, uint256 v) external returns (bool) {
        allowance[msg.sender][spender] = v;
        emit Approval(msg.sender, spender, v);
        return true;
    }

    function transfer(address to, uint256 v) external returns (bool) {
        _move(msg.sender, to, v);
        return true;
    }

    function transferFrom(address from, address to, uint256 v) external returns (bool) {
        uint256 a = allowance[from][msg.sender];
        if (a != type(uint256).max) {
            if (a < v) revert Allowance();
            unchecked { allowance[from][msg.sender] = a - v; }
        }
        _move(from, to, v);
        return true;
    }

    function _move(address from, address to, uint256 v) internal {
        if (to == pair && from != curve && !IKxCurveState(curve).migrated()) revert PairLocked();
        uint256 b = balanceOf[from];
        if (b < v) revert Balance();
        unchecked {
            balanceOf[from] = b - v;
            balanceOf[to] += v;
        }
        emit Transfer(from, to, v);
    }
}

interface IKxCurveState {
    function migrated() external view returns (bool);
}

interface IV2FactoryT {
    function getPair(address a, address b) external view returns (address);
    function createPair(address a, address b) external returns (address);
}
