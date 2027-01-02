// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {VellumSettlementAgent} from "../src/VellumSettlementAgent.sol";

interface Vm {
    function sign(uint256 key, bytes32 digest) external pure returns (uint8 v, bytes32 r, bytes32 s);
    function addr(uint256 key) external pure returns (address);
    function prank(address who) external;
    function warp(uint256) external;
    function expectRevert() external;
    function expectRevert(bytes calldata) external;
    function expectRevert(bytes4) external;
    function expectEmit(bool, bool, bool, bool, address) external;
    function envOr(string calldata name, string calldata fallback_) external returns (string memory);
    function createSelectFork(string calldata url) external returns (uint256);
    function skip(bool) external;
    function assume(bool) external pure;
}

interface IToken {
    function balanceOf(address) external view returns (uint256);
    function approve(address, uint256) external returns (bool);
    function mint(address, uint256) external;
    function owner() external view returns (address);
}

/// USDC stand-in with the EIP-3009 call this contract uses.
contract MockUSDC3009 {
    bytes32 constant RECEIVE = keccak256(
        "ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    );
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    mapping(address => mapping(bytes32 => bool)) public authorizationState;
    mapping(address => bool) public blocked;
    bool public returnsFalse;
    address hook;

    function mint(address to, uint256 v) external { balanceOf[to] += v; }
    function setBlocked(address a, bool b) external { blocked[a] = b; }
    function setReturnsFalse(bool b) external { returnsFalse = b; }
    function setHook(address h) external { hook = h; }
    function approve(address sp, uint256 v) external returns (bool) { allowance[msg.sender][sp] = v; return true; }
    function transfer(address to, uint256 v) external returns (bool) { return _move(msg.sender, to, v); }
    function transferFrom(address from, address to, uint256 v) external returns (bool) {
        require(allowance[from][msg.sender] >= v, "allowance");
        allowance[from][msg.sender] -= v;
        return _move(from, to, v);
    }
    function receiveWithAuthorization(address from, address to, uint256 v, uint256 a, uint256 b, bytes32 n, uint8 vv, bytes32 r, bytes32 s) external {
        require(msg.sender == to, "caller");
        require(block.timestamp > a && block.timestamp < b, "time");
        require(!authorizationState[from][n], "used");
        bytes32 h = keccak256(abi.encodePacked("\x19\x01", Sig.domain(address(this)), keccak256(abi.encode(RECEIVE, from, to, v, a, b, n))));
        address got = ecrecover(h, vv, r, s);
        require(got != address(0) && got == from, "sig");
        authorizationState[from][n] = true;
        _move(from, to, v);
    }
    function _move(address from, address to, uint256 v) private returns (bool) {
        if (returnsFalse) return false;
        require(!blocked[from] && !blocked[to], "blocked");
        require(balanceOf[from] >= v, "balance");
        balanceOf[from] -= v;
        balanceOf[to] += v;
        if (hook != address(0)) Reenterer(hook).poke();
        return true;
    }
}

library Sig {
    /// Same name and version as the test USDC on GOAT Testnet3.
    function domain(address token) internal view returns (bytes32) {
        return keccak256(abi.encode(
            keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
            keccak256("USD Coin"), keccak256("1"), block.chainid, token));
    }
}

contract Reenterer {
    VellumSettlementAgent s;
    constructor(VellumSettlementAgent _s) { s = _s; }
    function poke() external { s.pay(bytes32(uint256(9)), address(1), 1, ""); }
}

contract VellumSettlementAgentTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    bytes32 constant RECEIVE = keccak256(
        "ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    );
    event InvoicePaid(bytes32 indexed invoiceId, address indexed payer, address indexed payee, uint256 amount, string walrusBlobId, address token);
    event AgentFeePaid(bytes32 indexed invoiceId, address indexed payer, address indexed recipient, uint256 fee);

    uint256 constant KEY = 0xA11CE;
    bytes32 constant ID = keccak256("VLM-TEST-0001");
    bytes32 constant SALT = bytes32(uint256(7));
    string constant BLOB = "blob-1";
    address agent = vm.addr(KEY);
    address payee = address(0xBEEF);
    address treasury = address(0xFEE);
    address relayer = address(0x4E1A);
    MockUSDC3009 usdc;
    VellumSettlementAgent s;

    struct Auth { address payer; address payee; uint256 amount; string blob; bytes32 salt; uint256 from; uint256 until; uint8 v; bytes32 r; bytes32 s; }

    function setUp() public {
        vm.warp(1_800_000_000);
        usdc = new MockUSDC3009();
        s = new VellumSettlementAgent(address(usdc), treasury, 50);
        usdc.mint(agent, 1_000_000_000);
    }

    function _sign(VellumSettlementAgent c, uint256 amount) internal view returns (Auth memory a) {
        a = Auth(agent, payee, amount, BLOB, SALT, 0, block.timestamp + 300, 0, 0, 0);
        bytes32 n = c.authorizationNonce(ID, payee, BLOB, SALT);
        bytes32 h = keccak256(abi.encode(RECEIVE, agent, address(c), amount, a.from, a.until, n));
        (a.v, a.r, a.s) = vm.sign(KEY, keccak256(abi.encodePacked("\x19\x01", Sig.domain(c.token()), h)));
    }
    function _send(VellumSettlementAgent c, bytes32 id, Auth memory a) internal {
        vm.prank(relayer);
        c.payWithAuthorization(id, a.payee, a.blob, VellumSettlementAgent.Authorization(a.payer, a.amount, a.salt, a.from, a.until, a.v, a.r, a.s));
    }
    function _eq(uint256 a, uint256 b) internal pure { require(a == b, "not equal"); }

    function test_agentPaymentSplitsTheFee() public {
        Auth memory a = _sign(s, 100_000_000);
        vm.expectEmit(true, true, true, true, address(s));
        emit InvoicePaid(ID, agent, payee, 100_000_000, BLOB, address(usdc));
        vm.expectEmit(true, true, true, true, address(s));
        emit AgentFeePaid(ID, agent, treasury, 500_000);
        _send(s, ID, a);
        _eq(usdc.balanceOf(payee), 99_500_000);
        _eq(usdc.balanceOf(treasury), 500_000);
        _eq(usdc.balanceOf(agent), 900_000_000);
        _eq(usdc.balanceOf(address(s)), 0);
        _eq(s.settled(ID), 100_000_000);
        _eq(s.payments(ID), 1);
    }
    function test_peoplePayNoFee() public {
        vm.prank(agent); usdc.approve(address(s), 100_000_000);
        vm.prank(agent); s.pay(ID, payee, 100_000_000, BLOB);
        _eq(usdc.balanceOf(payee), 100_000_000);
        _eq(usdc.balanceOf(treasury), 0);
        _eq(s.settled(ID), 100_000_000);
    }
    function testFuzz_nothingIsLostOrKept(uint64 raw) public {
        uint256 amount = uint256(raw) % 1_000_000_000 + 1;
        _send(s, ID, _sign(s, amount));
        _eq(usdc.balanceOf(payee) + usdc.balanceOf(treasury), amount);
        _eq(usdc.balanceOf(treasury), amount * 50 / 10_000);
        _eq(usdc.balanceOf(address(s)), 0);
    }
    function test_tinyPaymentHasNoFee() public {
        _send(s, ID, _sign(s, 199));
        _eq(usdc.balanceOf(payee), 199);
        _eq(usdc.balanceOf(treasury), 0);
    }

    // Whoever submits the signature can't change what it pays for.
    function _tampered(bytes32 id, Auth memory a) internal {
        vm.expectRevert(bytes("sig"));
        _send(s, id, a);
        _eq(s.settled(ID), 0);
        _eq(usdc.balanceOf(agent), 1_000_000_000);
    }
    function test_cannotRedirectThePayee() public { Auth memory a = _sign(s, 1e6); a.payee = relayer; _tampered(ID, a); }
    function test_cannotSwapTheInvoice() public { _tampered(keccak256("other"), _sign(s, 1e6)); }
    function test_cannotSwapTheDocument() public { Auth memory a = _sign(s, 1e6); a.blob = "blob-2"; _tampered(ID, a); }
    function test_cannotChangeTheAmount() public { Auth memory a = _sign(s, 1e6); a.amount = 2e6; _tampered(ID, a); }
    function test_cannotChangeTheSalt() public { Auth memory a = _sign(s, 1e6); a.salt = bytes32(uint256(8)); _tampered(ID, a); }
    function test_cannotChargeSomeoneElse() public { Auth memory a = _sign(s, 1e6); usdc.mint(relayer, 1e6); a.payer = relayer; _tampered(ID, a); }
    function test_cannotBeUsedOnAnotherDeployment() public {
        VellumSettlementAgent other = new VellumSettlementAgent(address(usdc), relayer, 100);
        Auth memory a = _sign(s, 1e6);
        vm.expectRevert(bytes("sig"));
        _send(other, ID, a);
    }
    function test_cannotBeReplayed() public {
        Auth memory a = _sign(s, 1e6);
        _send(s, ID, a);
        vm.expectRevert(bytes("used"));
        _send(s, ID, a);
        _eq(s.payments(ID), 1);
    }
    function test_expires() public {
        Auth memory a = _sign(s, 1e6);
        vm.warp(block.timestamp + 301);
        vm.expectRevert(bytes("time"));
        _send(s, ID, a);
    }

    function test_rejectsBadPayments() public {
        vm.expectRevert(VellumSettlementAgent.ZeroAmount.selector); s.pay(ID, payee, 0, BLOB);
        vm.expectRevert(VellumSettlementAgent.ZeroPayee.selector); s.pay(ID, address(0), 1, BLOB);
        vm.expectRevert(VellumSettlementAgent.InvalidPayee.selector); s.pay(ID, address(s), 1, BLOB);
        vm.expectRevert(VellumSettlementAgent.TransferFailed.selector); s.pay(ID, payee, 1, BLOB); // no approval
    }
    function test_blockedPayeeUndoesEverything() public {
        usdc.setBlocked(payee, true);
        Auth memory a = _sign(s, 1e6);
        vm.expectRevert(VellumSettlementAgent.TransferFailed.selector);
        _send(s, ID, a);
        _eq(usdc.balanceOf(agent), 1_000_000_000);
        _eq(s.payments(ID), 0);
    }
    function test_rejectsTokenReturningFalse() public {
        vm.prank(agent); usdc.approve(address(s), 1);
        usdc.setReturnsFalse(true);
        vm.prank(agent); vm.expectRevert(VellumSettlementAgent.TransferFailed.selector); s.pay(ID, payee, 1, BLOB);
    }
    function test_blocksReentrancy() public {
        Auth memory a = _sign(s, 1e6);
        usdc.setHook(address(new Reenterer(s)));
        vm.expectRevert(VellumSettlementAgent.Reentrancy.selector);
        _send(s, ID, a);
    }
    function test_deploymentLimits() public {
        vm.expectRevert(VellumSettlementAgent.InvalidFee.selector); new VellumSettlementAgent(address(usdc), treasury, 101);
        vm.expectRevert(VellumSettlementAgent.InvalidFee.selector); new VellumSettlementAgent(address(usdc), address(0), 50);
        vm.expectRevert(VellumSettlementAgent.InvalidToken.selector); new VellumSettlementAgent(address(1234), treasury, 50);
    }

    /// Real test USDC on GOAT Testnet3. Runs when GOAT_RPC is set.
    function test_fork_goatTestUSDC() public {
        string memory url = vm.envOr("GOAT_RPC", string(""));
        if (bytes(url).length == 0) { vm.skip(true); return; }
        vm.createSelectFork(url);
        IToken t = IToken(0x29D1Ee93e9ecf6E50F309f498e40a6b42D352Fa1);
        VellumSettlementAgent c = new VellumSettlementAgent(address(t), treasury, 50);
        address boss = t.owner();
        vm.prank(boss); t.mint(agent, 20e6);
        uint256 p0 = t.balanceOf(payee); uint256 f0 = t.balanceOf(treasury); uint256 a0 = t.balanceOf(agent);
        Auth memory a = _sign(c, 10e6);
        Auth memory stolen = _sign(c, 10e6); stolen.payee = relayer;
        vm.expectRevert(); _send(c, ID, stolen);
        _send(c, ID, a);
        _eq(t.balanceOf(payee) - p0, 9_950_000);
        _eq(t.balanceOf(treasury) - f0, 50_000);
        _eq(a0 - t.balanceOf(agent), 10e6);
        _eq(t.balanceOf(address(c)), 0);
        vm.expectRevert(); _send(c, ID, a);
    }
}
