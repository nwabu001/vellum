// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {VellumSettlementToken, IERC20Permit} from "./VellumSettlementToken.sol";

/// @dev The parts of Uniswap v4 this contract uses. Types match v4-core's ABI.
struct PoolKey {
    address currency0; // the zero address means the chain's own coin (ETH)
    address currency1;
    uint24 fee;
    int24 tickSpacing;
    address hooks;
}

struct SwapParams {
    bool zeroForOne;
    int256 amountSpecified; // positive: exact output
    uint160 sqrtPriceLimitX96;
}

interface IPoolManager {
    function unlock(bytes calldata data) external returns (bytes memory);
    function swap(PoolKey memory key, SwapParams memory params, bytes calldata hookData) external returns (int256);
    function sync(address currency) external;
    function settle() external payable returns (uint256);
    function take(address currency, address to, uint256 amount) external;
}

/// @title VellumSettlementUniswap
/// @notice Pay a Vellum invoice with a token you already hold. Uniswap v4 swaps it, the
///         payee receives the exact USDC amount from the pool, and the payer gets back
///         whatever wasn't needed, all in one transaction.
///         Paying in USDC directly works as in VellumSettlementToken.
contract VellumSettlementUniswap is VellumSettlementToken {
    /// Emitted next to InvoicePaid when the payer paid in another token.
    event InvoiceSwapped(bytes32 indexed invoiceId, address indexed tokenIn, uint256 amountIn, uint256 amountOut);

    IPoolManager public immutable poolManager;

    error Expired();
    error WrongPool();
    error WrongValue();
    error TooExpensive();
    error NotEnoughLiquidity();
    error OnlyPoolManager();
    error RefundFailed();

    // v4's own price bounds. The real limit is maxAmountIn, checked after the swap.
    uint160 private constant MIN_PRICE = 4295128739 + 1;
    uint160 private constant MAX_PRICE = 1461446703485210103287273052203988822378723970342 - 1;

    constructor(address token_, address poolManager_) VellumSettlementToken(token_) {
        if (poolManager_.code.length == 0) revert WrongPool();
        poolManager = IPoolManager(poolManager_);
    }

    /// @notice Pay `amount` USDC on an invoice, spending at most `maxAmountIn` of the pool's other token.
    /// @dev For ETH, send `maxAmountIn` as the value. For a token, approve this contract first.
    ///      Only pools without hooks are accepted, so no third-party code runs during a payment.
    /// @return amountIn What the payer actually spent.
    function payWithSwap(
        bytes32 invoiceId,
        address payee,
        uint128 amount,
        string calldata walrusBlobId,
        PoolKey calldata key,
        uint128 maxAmountIn,
        uint256 deadline
    ) external payable nonReentrant returns (uint256 amountIn) {
        if (block.timestamp > deadline) revert Expired();
        if (amount == 0) revert ZeroAmount();
        if (payee == address(0)) revert ZeroPayee();
        // USDC sent to either contract would be lost or misread as part of the swap.
        if (payee == address(this) || payee == address(poolManager)) revert InvalidPayee();
        if (key.hooks != address(0) || (key.currency0 != token && key.currency1 != token)) revert WrongPool();
        address tokenIn = key.currency0 == token ? key.currency1 : key.currency0;
        if (msg.value != (tokenIn == address(0) ? maxAmountIn : 0)) revert WrongValue();

        settled[invoiceId] += amount;
        payments[invoiceId] += 1;
        amountIn = abi.decode(
            poolManager.unlock(abi.encode(key, tokenIn, msg.sender, payee, amount, maxAmountIn)), (uint256)
        );
        emit InvoicePaid(invoiceId, msg.sender, payee, amount, walrusBlobId, token);
        emit InvoiceSwapped(invoiceId, tokenIn, amountIn, amount);

        if (msg.value > amountIn) {
            (bool ok,) = msg.sender.call{value: msg.value - amountIn}("");
            if (!ok) revert RefundFailed();
        }
    }

    /// @dev Called back by Uniswap during `unlock`, and only ever for a payment started above.
    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(poolManager)) revert OnlyPoolManager();
        (PoolKey memory key, address tokenIn, address payer, address payee, uint128 amount, uint128 maxAmountIn) =
            abi.decode(data, (PoolKey, address, address, address, uint128, uint128));

        bool zeroForOne = key.currency1 == token;
        int256 delta = poolManager.swap(
            key, SwapParams(zeroForOne, int256(uint256(amount)), zeroForOne ? MIN_PRICE : MAX_PRICE), ""
        );
        // A BalanceDelta packs amount0 in the top half and amount1 in the bottom half.
        (int128 owed, int128 received) = (int128(delta >> 128), int128(delta));
        if (!zeroForOne) (owed, received) = (received, owed);
        // A pool that runs dry fills part of the order, which would underpay the invoice.
        if (received != int256(uint256(amount))) revert NotEnoughLiquidity();
        uint256 amountIn = uint256(-int256(owed));
        if (amountIn > maxAmountIn) revert TooExpensive();

        if (tokenIn == address(0)) {
            poolManager.settle{value: amountIn}();
        } else {
            poolManager.sync(tokenIn);
            (bool ok, bytes memory ret) =
                tokenIn.call(abi.encodeCall(IERC20Permit.transferFrom, (payer, address(poolManager), amountIn)));
            if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) revert TransferFailed();
            poolManager.settle();
        }
        poolManager.take(token, payee, amount);
        return abi.encode(amountIn);
    }
}
