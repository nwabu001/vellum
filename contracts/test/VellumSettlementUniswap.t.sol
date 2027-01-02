// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {VellumSettlementToken} from "../src/VellumSettlementToken.sol";
import {VellumSettlementUniswap, PoolKey} from "../src/VellumSettlementUniswap.sol";

interface Vm {
    function prank(address who) external;
    function deal(address who, uint256 v) external;
    function expectRevert(bytes4 sel) external;
    function expectRevert() external;
    function expectEmit(bool, bool, bool, bool, address) external;
    function envOr(string calldata name, string calldata fallback_) external returns (string memory);
    function createSelectFork(string calldata url) external returns (uint256);
    function skip(bool) external;
}

interface IERC20 {
    function approve(address, uint256) external returns (bool);
    function balanceOf(address) external view returns (uint256);
}

struct ModifyLiquidityParams { int24 tickLower; int24 tickUpper; int256 liquidityDelta; bytes32 salt; }

interface IManager {
    function initialize(PoolKey memory key, uint160 sqrtPriceX96) external returns (int24);
    function unlock(bytes calldata) external returns (bytes memory);
    function modifyLiquidity(PoolKey memory, ModifyLiquidityParams memory, bytes calldata) external returns (int256, int256);
    function sync(address) external;
    function settle() external payable returns (uint256);
}

contract TestToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    function mint(address to, uint256 v) external { balanceOf[to] += v; }
    function approve(address s, uint256 v) external returns (bool) { allowance[msg.sender][s] = v; return true; }
    function transfer(address to, uint256 v) external returns (bool) { balanceOf[msg.sender] -= v; balanceOf[to] += v; return true; }
    function transferFrom(address f, address to, uint256 v) external returns (bool) {
        allowance[f][msg.sender] -= v; balanceOf[f] -= v; balanceOf[to] += v; return true;
    }
}

/// Adds liquidity for a new pool, so the token route is tested in both directions.
contract Provider {
    IManager immutable m;
    constructor(IManager m_) { m = m_; }
    function add(PoolKey memory k) external { m.unlock(abi.encode(k)); }
    function unlockCallback(bytes calldata d) external returns (bytes memory) {
        PoolKey memory k = abi.decode(d, (PoolKey));
        (int256 delta,) = m.modifyLiquidity(k, ModifyLiquidityParams(-6000, 6000, 1e9, 0), "");
        _pay(k.currency0, int128(delta >> 128));
        _pay(k.currency1, int128(delta));
        return "";
    }
    function _pay(address c, int128 owed) private {
        m.sync(c);
        TestToken(c).transfer(address(m), uint256(-int256(owed)));
        m.settle();
    }
}

contract NoRefunds {
    function go(VellumSettlementUniswap s, PoolKey memory k, address payee) external payable {
        s.payWithSwap{value: msg.value}(bytes32("x"), payee, 1e6, "b", k, uint128(msg.value), block.timestamp);
    }
}

contract Reenters {
    VellumSettlementUniswap s; PoolKey k; bool public blocked;
    function go(VellumSettlementUniswap s_, PoolKey memory k_, address payee) external payable {
        (s, k) = (s_, k_);
        s_.payWithSwap{value: msg.value}(bytes32("x"), payee, 1e6, "b", k_, uint128(msg.value), block.timestamp);
    }
    receive() external payable {
        try s.payWithSwap{value: msg.value}(bytes32("x"), address(1), 1, "b", k, uint128(msg.value), block.timestamp) {}
        catch (bytes memory e) { blocked = bytes4(e) == VellumSettlementToken.Reentrancy.selector; }
    }
}

/// Runs against the real Uniswap v4 contracts and USDC on Unichain Sepolia.
///   UNICHAIN_RPC=https://sepolia.unichain.org forge test
contract VellumSettlementUniswapTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    IManager constant MANAGER = IManager(0x00B036B58a818B1BC34d502D3fE730Db729e62AC);
    address constant USDC = 0x31d0220469e10c4E71834a79b1f276d740d3768F;
    bytes32 constant ID = keccak256("VLM-TEST-0001");
    address payer = address(0xA11CE);
    address payee = address(0xB0B5);
    VellumSettlementUniswap s;
    PoolKey eth = PoolKey(address(0), USDC, 3000, 60, address(0));

    event InvoicePaid(bytes32 indexed invoiceId, address indexed payer, address indexed payee, uint256 amount, string walrusBlobId, address token);

    function setUp() public {
        string memory rpc = vm.envOr("UNICHAIN_RPC", "");
        if (bytes(rpc).length == 0) { vm.skip(true); return; }
        vm.createSelectFork(rpc);
        s = new VellumSettlementUniswap(USDC, address(MANAGER));
        vm.deal(payer, 1 ether);
    }

    function _eth(uint128 amount, uint128 max) private returns (uint256) {
        vm.prank(payer);
        return s.payWithSwap{value: max}(ID, payee, amount, "blob", eth, max, block.timestamp);
    }
    function _clean() private view {
        require(address(s).balance == 0 && IERC20(USDC).balanceOf(address(s)) == 0, "contract kept funds");
    }

    function test_eth_payer_payee_gets_exact_usdc_and_change_returns() public {
        uint256 before = IERC20(USDC).balanceOf(payee);
        vm.expectEmit(true, true, true, true, address(s));
        emit InvoicePaid(ID, payer, payee, 1_250_000, "blob", USDC);
        uint256 spent = _eth(1_250_000, 0.5 ether);
        require(IERC20(USDC).balanceOf(payee) - before == 1_250_000, "payee not exact");
        require(spent > 0 && spent < 0.5 ether && payer.balance == 1 ether - spent, "change wrong");
        require(s.settled(ID) == 1_250_000 && s.payments(ID) == 1, "totals");
        _clean();
    }
    function test_part_payments_add_up() public {
        _eth(500_000, 0.5 ether); _eth(750_000, 0.4 ether);
        require(s.settled(ID) == 1_250_000 && s.payments(ID) == 2, "totals");
        _clean();
    }
    function test_exact_limit_works_and_one_wei_less_reverts() public {
        uint256 spent = _eth(1_000_000, 0.5 ether);
        uint256 next = _eth(1_000_000, uint128(spent + spent / 100));
        vm.expectRevert(VellumSettlementUniswap.TooExpensive.selector);
        _eth(1_000_000, uint128(next - 1));
    }
    function test_a_dry_pool_never_underpays() public {
        vm.deal(payer, 1e30);
        uint256 before = IERC20(USDC).balanceOf(payee);
        vm.expectRevert(VellumSettlementUniswap.NotEnoughLiquidity.selector);
        _eth(1e15, 1e29);
        require(IERC20(USDC).balanceOf(payee) == before && s.settled(ID) == 0, "changed");
    }
    function test_token_payer_both_directions() public {
        for (uint256 i; i < 2; i++) {
            // Keep deploying until the test token sorts on the side we need.
            TestToken t = new TestToken();
            while ((address(t) < USDC) != (i == 0)) t = new TestToken();
            PoolKey memory k = i == 0 ? PoolKey(address(t), USDC, 500, 10, address(0)) : PoolKey(USDC, address(t), 500, 10, address(0));
            MANAGER.initialize(k, 79228162514264337593543950336);
            Provider p = new Provider(MANAGER);
            t.mint(address(p), 1e12);
            _eth(1_000_000, 0.5 ether);
            vm.prank(payer);
            s.payWithSwap{value: 0.4 ether}(ID, address(p), 400_000_000, "b", eth, 0.4 ether, block.timestamp);
            p.add(k);
            t.mint(payer, 10e6);
            vm.prank(payer); t.approve(address(s), 3e6);
            uint256 before = IERC20(USDC).balanceOf(payee);
            vm.prank(payer);
            uint256 spent = s.payWithSwap(ID, payee, 2e6, "b", k, 3e6, block.timestamp);
            require(IERC20(USDC).balanceOf(payee) - before == 2e6, "payee not exact");
            require(t.balanceOf(payer) == 10e6 - spent && spent <= 3e6, "spent wrong");
            require(t.balanceOf(address(s)) == 0, "kept tokens");
            vm.expectRevert(VellumSettlementUniswap.WrongValue.selector);
            vm.prank(payer);
            s.payWithSwap{value: 1}(ID, payee, 1e6, "b", k, 3e6, block.timestamp);
            vm.prank(payer); t.approve(address(s), 0);
            vm.expectRevert(VellumSettlementToken.TransferFailed.selector);
            vm.prank(payer);
            s.payWithSwap(ID, payee, 1e6, "b", k, 3e6, block.timestamp);
            vm.deal(payer, 1 ether);
        }
        _clean();
    }
    function test_bad_input_is_refused() public {
        vm.expectRevert(VellumSettlementToken.ZeroAmount.selector); _eth(0, 1);
        vm.expectRevert(VellumSettlementUniswap.WrongValue.selector);
        vm.prank(payer); s.payWithSwap{value: 1}(ID, payee, 1e6, "b", eth, 2, block.timestamp);
        vm.expectRevert(VellumSettlementUniswap.Expired.selector);
        s.payWithSwap(ID, payee, 1e6, "b", eth, 0, block.timestamp - 1);
        vm.expectRevert(VellumSettlementToken.ZeroPayee.selector);
        s.payWithSwap(ID, address(0), 1e6, "b", eth, 0, block.timestamp);
        vm.expectRevert(VellumSettlementToken.InvalidPayee.selector);
        s.payWithSwap(ID, address(s), 1e6, "b", eth, 0, block.timestamp);
        vm.expectRevert(VellumSettlementToken.InvalidPayee.selector);
        s.payWithSwap(ID, address(MANAGER), 1e6, "b", eth, 0, block.timestamp);
        PoolKey memory k = eth; k.hooks = address(0x1234);
        vm.expectRevert(VellumSettlementUniswap.WrongPool.selector);
        s.payWithSwap(ID, payee, 1e6, "b", k, 0, block.timestamp);
        k.hooks = address(0); k.currency1 = address(0x5678);
        vm.expectRevert(VellumSettlementUniswap.WrongPool.selector);
        s.payWithSwap(ID, payee, 1e6, "b", k, 0, block.timestamp);
        k = eth; k.fee = 1234; // no such pool
        vm.expectRevert();
        s.payWithSwap(ID, payee, 1e6, "b", k, 0, block.timestamp);
    }
    function test_only_uniswap_can_call_back() public {
        vm.expectRevert(VellumSettlementUniswap.OnlyPoolManager.selector);
        s.unlockCallback(abi.encode(eth, address(0), payer, payee, uint128(1e6), uint128(1 ether)));
    }
    function test_reentry_during_the_refund_is_blocked() public {
        Reenters r = new Reenters();
        vm.deal(address(this), 1 ether);
        r.go{value: 0.5 ether}(s, eth, payee);
        require(r.blocked() && s.payments(bytes32("x")) == 1, "reentered");
    }
    function test_a_payer_that_cannot_take_change_reverts() public {
        NoRefunds n = new NoRefunds();
        vm.deal(address(this), 1 ether);
        vm.expectRevert(VellumSettlementUniswap.RefundFailed.selector);
        n.go{value: 0.5 ether}(s, eth, payee);
    }
    function test_paying_in_usdc_still_works() public {
        vm.prank(payer);
        s.payWithSwap{value: 0.5 ether}(ID, payer, 3e6, "b", eth, 0.5 ether, block.timestamp);
        vm.prank(payer); IERC20(USDC).approve(address(s), 2e6);
        uint256 before = IERC20(USDC).balanceOf(payee);
        vm.prank(payer); s.pay(ID, payee, 2e6, "b");
        require(IERC20(USDC).balanceOf(payee) - before == 2e6, "usdc");
    }
}
