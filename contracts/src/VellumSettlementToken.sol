// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

interface IERC20Permit {
    function transferFrom(address from, address to, uint256 value) external returns (bool);
    function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s) external;
}

/// @title VellumSettlementToken
/// @notice Settles Vellum invoices on chains where USDC is an ERC-20 token
///         (Avalanche, for example). Same job as VellumSettlement on Arc: move the
///         payment straight to the payee and anchor it to the invoice on Walrus.
///         USDC goes from payer to payee directly, so this contract never holds it.
contract VellumSettlementToken {
    /// @dev invoiceId = keccak256 of the Vellum invoice code, e.g. "VLM-8K2Q-T7NA".
    event InvoicePaid(
        bytes32 indexed invoiceId,
        address indexed payer,
        address indexed payee,
        uint256 amount,
        string walrusBlobId,
        address token
    );

    /// The one token this deployment settles in. Fixed at deployment.
    address public immutable token;
    /// Total settled against each invoice, in the token's own decimals (6 for USDC).
    mapping(bytes32 => uint256) public settled;
    /// Number of payments made against each invoice.
    mapping(bytes32 => uint256) public payments;

    error ZeroAmount();
    error ZeroPayee();
    error InvalidPayee();
    error InvalidToken();
    error TransferFailed();
    error Reentrancy();

    uint256 private _lock = 1;

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrancy();
        _lock = 2;
        _;
        _lock = 1;
    }

    constructor(address token_) {
        if (token_.code.length == 0) revert InvalidToken();
        token = token_;
    }

    /// @notice Pay an invoice. The payer must have approved this contract for `amount` first.
    function pay(bytes32 invoiceId, address payee, uint256 amount, string calldata walrusBlobId) external nonReentrant {
        _pay(invoiceId, payee, amount, walrusBlobId);
    }

    /// @notice Pay an invoice in one transaction, using an EIP-2612 signature instead of an approval.
    /// @dev Anyone who sees the signature can submit it to the token first. That only sets the
    ///      same allowance, so a failed permit is ignored and the transfer decides the outcome.
    function payWithPermit(
        bytes32 invoiceId,
        address payee,
        uint256 amount,
        string calldata walrusBlobId,
        uint256 deadline,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external nonReentrant {
        try IERC20Permit(token).permit(msg.sender, address(this), amount, deadline, v, r, s) {} catch {}
        _pay(invoiceId, payee, amount, walrusBlobId);
    }

    function _pay(bytes32 invoiceId, address payee, uint256 amount, string calldata walrusBlobId) private {
        if (amount == 0) revert ZeroAmount();
        if (payee == address(0)) revert ZeroPayee();
        // Nothing can leave this contract, so it must never be the payee.
        if (payee == address(this)) revert InvalidPayee();
        settled[invoiceId] += amount;
        payments[invoiceId] += 1;
        // Accepts tokens that return nothing, rejects those that return false.
        (bool ok, bytes memory ret) =
            token.call(abi.encodeCall(IERC20Permit.transferFrom, (msg.sender, payee, amount)));
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) revert TransferFailed();
        emit InvoicePaid(invoiceId, msg.sender, payee, amount, walrusBlobId, token);
    }
}
