// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title VellumSettlement
/// @notice Settles Vellum invoices in native USDC on Arc and anchors each
///         payment to the invoice document stored on Walrus (via Morse).
///         On Arc, USDC is the native gas token, so a payment is a single
///         transaction: no approve, no allowance, no wrapped token.
contract VellumSettlement {
    /// @dev invoiceId = keccak256 of the Vellum invoice code, e.g. "VLM-8K2Q-T7NA".
    event InvoicePaid(
        bytes32 indexed invoiceId,
        address indexed payer,
        address indexed payee,
        uint256 amount,
        string walrusBlobId
    );

    /// Total native USDC (18 decimals) settled against each invoice.
    mapping(bytes32 => uint256) public settled;
    /// Number of payments made against each invoice.
    mapping(bytes32 => uint256) public payments;

    error ZeroAmount();
    error ZeroPayee();
    error TransferFailed();
    error Reentrancy();

    uint256 private _lock = 1;

    /// @notice Pay an invoice. The full msg.value is forwarded to `payee` in the same call.
    function pay(bytes32 invoiceId, address payable payee, string calldata walrusBlobId) external payable {
        if (_lock != 1) revert Reentrancy();
        _lock = 2;
        if (msg.value == 0) revert ZeroAmount();
        if (payee == address(0)) revert ZeroPayee();
        settled[invoiceId] += msg.value;
        payments[invoiceId] += 1;
        (bool ok, ) = payee.call{value: msg.value}("");
        if (!ok) revert TransferFailed();
        emit InvoicePaid(invoiceId, msg.sender, payee, msg.value, walrusBlobId);
        _lock = 1;
    }
}
