// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// Minimal Uniswap V2 pieces for local tests only.
contract MockWETH {
    mapping(address => uint256) public balanceOf;
    function deposit() external payable { balanceOf[msg.sender] += msg.value; }
    function transfer(address to, uint256 v) external returns (bool) { require(balanceOf[msg.sender] >= v); balanceOf[msg.sender] -= v; balanceOf[to] += v; return true; }
}

interface IBal { function balanceOf(address) external view returns (uint256); }

contract MockPair {
    address public token0; address public token1;
    uint256 public reserve0; uint256 public reserve1; uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    constructor(address a, address b) { token0 = a; token1 = b; }
    function sqrt(uint256 y) internal pure returns (uint256 z) { if (y > 3) { z = y; uint256 x = y / 2 + 1; while (x < z) { z = x; x = (y / x + x) / 2; } } else if (y != 0) z = 1; }
    function mint(address to) external returns (uint256 liq) {
        uint256 b0 = IBal(token0).balanceOf(address(this)); uint256 b1 = IBal(token1).balanceOf(address(this));
        uint256 a0 = b0 - reserve0; uint256 a1 = b1 - reserve1;
        require(totalSupply == 0, "test-only"); liq = sqrt(a0 * a1) - 1000; require(liq > 0, "liq");
        totalSupply = liq + 1000; balanceOf[to] += liq; reserve0 = b0; reserve1 = b1;
    }
    function sync() external { reserve0 = IBal(token0).balanceOf(address(this)); reserve1 = IBal(token1).balanceOf(address(this)); }
}

contract MockV2Factory {
    mapping(address => mapping(address => address)) public getPair;
    function createPair(address a, address b) external returns (address p) {
        p = address(new MockPair(a, b)); getPair[a][b] = p; getPair[b][a] = p;
    }
}

contract RejectEther { receive() external payable { revert(); } }

contract ToggleSink {
    bool public open;
    function setOpen(bool o) external { open = o; }
    receive() external payable { require(open, "closed"); }
}
