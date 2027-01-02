// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {VellumSettlementToken} from "../src/VellumSettlementToken.sol";

interface Vm {
    function sign(uint256 key, bytes32 digest) external pure returns (uint8 v, bytes32 r, bytes32 s);
    function addr(uint256 key) external pure returns (address);
    function prank(address who) external;
    function expectRevert(bytes4 sel) external;
    function expectEmit(bool, bool, bool, bool, address) external;
    function envOr(string calldata name, string calldata fallback_) external returns (string memory);
    function createSelectFork(string calldata url) external returns (uint256);
    function store(address target, bytes32 slot, bytes32 value) external;
    function skip(bool) external;
}

interface IUSDC {
    function approve(address, uint256) external returns (bool);
    function permit(address, address, uint256, uint256, uint8, bytes32, bytes32) external;
    function balanceOf(address) external view returns (uint256);
    function allowance(address, address) external view returns (uint256);
    function nonces(address) external view returns (uint256);
    function DOMAIN_SEPARATOR() external view returns (bytes32);
}

/// A small USDC stand-in: 6 decimals, EIP-2612 permit, and a blocklist like the real one.
contract MockUSDC {
    bytes32 constant PERMIT = keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)");
    bytes32 public immutable DOMAIN_SEPARATOR;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    mapping(address => uint256) public nonces;
    mapping(address => bool) public blocked;
    bool public returnsFalse;
    address hook;

    constructor() {
        DOMAIN_SEPARATOR = keccak256(abi.encode(
            keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
            keccak256("USD Coin"), keccak256("2"), block.chainid, address(this)));
    }
    function mint(address to, uint256 v) external { balanceOf[to] += v; }
    function setBlocked(address a, bool b) external { blocked[a] = b; }
    function setReturnsFalse(bool b) external { returnsFalse = b; }
    function setHook(address h) external { hook = h; }
    function approve(address s, uint256 v) external returns (bool) { allowance[msg.sender][s] = v; return true; }
    function transferFrom(address from, address to, uint256 v) external returns (bool) {
        if (returnsFalse) return false;
        require(!blocked[from] && !blocked[to], "blocked");
        require(allowance[from][msg.sender] >= v, "allowance");
        require(balanceOf[from] >= v, "balance");
        allowance[from][msg.sender] -= v;
        balanceOf[from] -= v;
        balanceOf[to] += v;
        if (hook != address(0)) Reenterer(hook).poke();
        return true;
    }
    function permit(address o, address sp, uint256 v, uint256 d, uint8 vv, bytes32 r, bytes32 s) external {
        require(d >= block.timestamp, "expired");
        bytes32 h = keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR, keccak256(abi.encode(PERMIT, o, sp, v, nonces[o]++, d))));
        address got = ecrecover(h, vv, r, s);
        require(got != address(0) && got == o, "sig");
        allowance[o][sp] = v;
    }
}

contract Reenterer {
    VellumSettlementToken s;
    constructor(VellumSettlementToken _s) { s = _s; }
    function poke() external { s.pay(bytes32(uint256(9)), address(1), 1, "x"); }
}

contract VellumSettlementTokenTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address constant FUJI_USDC = 0x5425890298aed601595a70AB815c96711a31Bc65;
    bytes32 constant PERMIT = keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)");
    event InvoicePaid(bytes32 indexed invoiceId, address indexed payer, address indexed payee, uint256 amount, string walrusBlobId, address token);

    uint256 constant KEY = uint256(keccak256("vellum test payer"));
    address payer;
    address constant PAYEE = address(0xBEEF);
    bytes32 constant ID = keccak256("VLM-TEST-0001");
    MockUSDC usdc;
    VellumSettlementToken s;

    function setUp() public {
        payer = vm.addr(KEY);
        usdc = new MockUSDC();
        s = new VellumSettlementToken(address(usdc));
        usdc.mint(payer, 100e6);
    }

    function _approve(uint256 v) internal { vm.prank(payer); usdc.approve(address(s), v); }
    function _digest(IUSDC t, address spender, uint256 value, uint256 deadline) internal view returns (bytes32) {
        address o = vm.addr(KEY);
        bytes32 h = keccak256(abi.encode(PERMIT, o, spender, value, t.nonces(o), deadline));
        return keccak256(abi.encodePacked("\x19\x01", t.DOMAIN_SEPARATOR(), h));
    }
    function _sign(IUSDC t, uint256 key, address spender, uint256 value, uint256 deadline) internal view returns (uint8, bytes32, bytes32) {
        return vm.sign(key, _digest(t, spender, value, deadline));
    }
    function _untouched() internal view {
        require(usdc.balanceOf(payer) == 100e6 && usdc.balanceOf(PAYEE) == 0, "money moved");
        require(usdc.balanceOf(address(s)) == 0, "contract kept funds");
        require(s.settled(ID) == 0 && s.payments(ID) == 0, "recorded");
    }

    function test_payForwardsFullAmountAndRecords() public {
        _approve(2e6);
        vm.expectEmit(true, true, true, true, address(s));
        emit InvoicePaid(ID, payer, PAYEE, 1.5e6, "blob123", address(usdc));
        vm.prank(payer); s.pay(ID, PAYEE, 1.5e6, "blob123");
        vm.prank(payer); s.pay(ID, PAYEE, 0.5e6, "blob123");
        require(usdc.balanceOf(PAYEE) == 2e6, "payee not paid");
        require(usdc.balanceOf(address(s)) == 0, "contract kept funds");
        require(s.settled(ID) == 2e6 && s.payments(ID) == 2, "accumulate");
    }

    function test_payWithPermitNeedsNoApproval() public {
        (uint8 v, bytes32 r, bytes32 ss) = _sign(IUSDC(address(usdc)), KEY, address(s), 3e6, block.timestamp + 60);
        vm.expectEmit(true, true, true, true, address(s));
        emit InvoicePaid(ID, payer, PAYEE, 3e6, "blob", address(usdc));
        vm.prank(payer); s.payWithPermit(ID, PAYEE, 3e6, "blob", block.timestamp + 60, v, r, ss);
        require(usdc.balanceOf(PAYEE) == 3e6 && usdc.balanceOf(address(s)) == 0, "funds");
        require(usdc.allowance(payer, address(s)) == 0, "allowance left over");
    }

    function test_permitSubmittedEarlyByAnyoneStillPays() public {
        (uint8 v, bytes32 r, bytes32 ss) = _sign(IUSDC(address(usdc)), KEY, address(s), 3e6, block.timestamp + 60);
        usdc.permit(payer, address(s), 3e6, block.timestamp + 60, v, r, ss);
        vm.prank(payer); s.payWithPermit(ID, PAYEE, 3e6, "blob", block.timestamp + 60, v, r, ss);
        require(usdc.balanceOf(PAYEE) == 3e6, "payee not paid");
    }

    function test_someoneElseCannotSpendThePermit() public {
        (uint8 v, bytes32 r, bytes32 ss) = _sign(IUSDC(address(usdc)), KEY, address(s), 3e6, block.timestamp + 60);
        vm.expectRevert(VellumSettlementToken.TransferFailed.selector);
        s.payWithPermit(ID, address(0xBAD), 3e6, "blob", block.timestamp + 60, v, r, ss);
        _untouched();
    }

    function test_revertsOnExpiredPermit() public {
        (uint8 v, bytes32 r, bytes32 ss) = _sign(IUSDC(address(usdc)), KEY, address(s), 3e6, block.timestamp - 1);
        vm.expectRevert(VellumSettlementToken.TransferFailed.selector);
        vm.prank(payer); s.payWithPermit(ID, PAYEE, 3e6, "blob", block.timestamp - 1, v, r, ss);
        _untouched();
    }

    function test_revertsOnWrongPermitSigner() public {
        (uint8 v, bytes32 r, bytes32 ss) = _sign(IUSDC(address(usdc)), KEY + 1, address(s), 3e6, block.timestamp + 60);
        vm.expectRevert(VellumSettlementToken.TransferFailed.selector);
        vm.prank(payer); s.payWithPermit(ID, PAYEE, 3e6, "blob", block.timestamp + 60, v, r, ss);
        _untouched();
    }

    function test_revertsWithoutAllowance() public {
        vm.expectRevert(VellumSettlementToken.TransferFailed.selector);
        vm.prank(payer); s.pay(ID, PAYEE, 1e6, "b");
        _untouched();
    }

    function test_revertsOnZeroAmount() public {
        vm.expectRevert(VellumSettlementToken.ZeroAmount.selector);
        vm.prank(payer); s.pay(ID, PAYEE, 0, "b");
    }

    function test_revertsOnZeroPayee() public {
        _approve(1e6);
        vm.expectRevert(VellumSettlementToken.ZeroPayee.selector);
        vm.prank(payer); s.pay(ID, address(0), 1e6, "b");
        _untouched();
    }

    function test_revertsWhenPayeeIsTheContract() public {
        _approve(1e6);
        vm.expectRevert(VellumSettlementToken.InvalidPayee.selector);
        vm.prank(payer); s.pay(ID, address(s), 1e6, "b");
        _untouched();
    }

    function test_revertsWhenPayeeIsBlocked() public {
        _approve(1e6);
        usdc.setBlocked(PAYEE, true);
        vm.expectRevert(VellumSettlementToken.TransferFailed.selector);
        vm.prank(payer); s.pay(ID, PAYEE, 1e6, "b");
        _untouched();
    }

    function test_revertsWhenTokenReturnsFalse() public {
        _approve(1e6);
        usdc.setReturnsFalse(true);
        vm.expectRevert(VellumSettlementToken.TransferFailed.selector);
        vm.prank(payer); s.pay(ID, PAYEE, 1e6, "b");
        _untouched();
    }

    function test_blocksReentrancy() public {
        _approve(1e6);
        usdc.setHook(address(new Reenterer(s)));
        vm.expectRevert(VellumSettlementToken.TransferFailed.selector);
        vm.prank(payer); s.pay(ID, PAYEE, 1e6, "b");
        _untouched();
    }

    function test_rejectsTokenWithoutCode() public {
        vm.expectRevert(VellumSettlementToken.InvalidToken.selector);
        new VellumSettlementToken(address(0x1234));
    }

    function testFuzz_neverHoldsFunds(uint256 amount) public {
        amount = amount % 100e6 + 1;
        _approve(amount);
        vm.prank(payer); s.pay(ID, PAYEE, amount, "b");
        require(usdc.balanceOf(address(s)) == 0 && usdc.balanceOf(PAYEE) == amount, "funds");
    }

    /// Runs against Circle's real test USDC: FUJI_RPC_URL=https://... forge test
    function test_forkFujiUSDC() public {
        string memory url = vm.envOr("FUJI_RPC_URL", "");
        if (bytes(url).length == 0) { vm.skip(true); return; }
        vm.createSelectFork(url);
        IUSDC real = IUSDC(FUJI_USDC);
        VellumSettlementToken f = new VellumSettlementToken(FUJI_USDC);
        vm.store(FUJI_USDC, keccak256(abi.encode(payer, uint256(9))), bytes32(uint256(5e6)));
        require(real.balanceOf(payer) == 5e6, "balance slot");
        uint256 before = real.balanceOf(PAYEE);
        uint256 dl = block.timestamp + 600;
        (uint8 v, bytes32 r, bytes32 ss) = _sign(real, KEY, address(f), 2e6, dl);
        vm.prank(payer); f.payWithPermit(ID, PAYEE, 2e6, "blob", dl, v, r, ss);
        vm.prank(payer); real.approve(address(f), 3e6);
        vm.prank(payer); f.pay(ID, PAYEE, 3e6, "blob");
        require(real.balanceOf(PAYEE) - before == 5e6, "payee not paid");
        require(real.balanceOf(payer) == 0 && real.balanceOf(address(f)) == 0, "funds");
        require(f.settled(ID) == 5e6 && f.payments(ID) == 2, "recorded");
    }
}
