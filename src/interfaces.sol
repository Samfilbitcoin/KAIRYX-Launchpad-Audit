// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IV2Factory {
    function getPair(address a, address b) external view returns (address);
    function createPair(address a, address b) external returns (address);
}

interface IV2Pair {
    function mint(address to) external returns (uint256);
    function sync() external;
}

interface IWETH {
    function deposit() external payable;
    function transfer(address to, uint256 v) external returns (bool);
}

interface IERC20Min {
    function transfer(address to, uint256 v) external returns (bool);
    function balanceOf(address a) external view returns (uint256);
}
