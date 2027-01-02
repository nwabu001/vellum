// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

interface IERC20Authorization {
    function transfer(address to, uint256 value) external returns (bool);
    function transferFrom(address from, address to, uint256 value) external returns (bool);
    function receiveWithAuthorization(
        address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s
    ) external;
}

/// @title VellumSettlementAgent
/// @notice Settles Vellum invoices in an ERC-20 USDC, for people and for AI agents.
///         People call `pay`: the full amount goes straight to the payee, with no fee.
///         Agents sign an EIP-3009 authorization and anyone may submit it with
///         `payWithAuthorization`. The payee receives the amount less a small fixed fee.
/// @dev There is no owner and no setter: the token, fee and fee recipient are fixed at deployment.
///      An agent payment passes through this contract inside one transaction and never stays.
contract VellumSettlementAgent {
    /// @dev invoiceId = keccak256 of the Vellum invoice code. `amount` is what the payer paid, before any fee.
    event InvoicePaid(
        bytes32 indexed invoiceId,
        address indexed payer,
        address indexed payee,
        uint256 amount,
        string walrusBlobId,
        address token
    );
    /// @dev Emitted next to InvoicePaid when an agent payment carried a fee.
    event AgentFeePaid(bytes32 indexed invoiceId, address indexed payer, address indexed recipient, uint256 fee);

    /// Highest fee a deployment can have: 1%.
    uint256 public constant MAX_FEE_BPS = 100;

    address public immutable token;
    address public immutable feeRecipient;
    /// Fee on agent payments in hundredths of a percent (50 = 0.5%).
    uint256 public immutable feeBps;
    /// Total paid against each invoice, in the token's own decimals, before fees.
    mapping(bytes32 => uint256) public settled;
    /// Number of payments made against each invoice.
    mapping(bytes32 => uint256) public payments;

    error ZeroAmount();
    error ZeroPayee();
    error InvalidPayee();
    error InvalidToken();
    error InvalidFee();
    error TransferFailed();
    error Reentrancy();

    uint256 private _lock = 1;

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrancy();
        _lock = 2;
        _;
        _lock = 1;
    }

    constructor(address token_, address feeRecipient_, uint256 feeBps_) {
        if (token_.code.length == 0) revert InvalidToken();
        if (feeBps_ > MAX_FEE_BPS || feeRecipient_ == address(0) || feeRecipient_ == address(this)) revert InvalidFee();
        token = token_;
        feeRecipient = feeRecipient_;
        feeBps = feeBps_;
    }

    /// @notice Pay an invoice yourself. The payer must have approved this contract for `amount`. No fee.
    function pay(bytes32 invoiceId, address payee, uint256 amount, string calldata walrusBlobId) external nonReentrant {
        _count(invoiceId, payee, amount);
        _call(abi.encodeCall(IERC20Authorization.transferFrom, (msg.sender, payee, amount)));
        emit InvoicePaid(invoiceId, msg.sender, payee, amount, walrusBlobId, token);
    }

    /// @notice The EIP-3009 nonce a payer must sign. It ties the signature to one invoice, payee and
    ///         document, so whoever submits it can't send the money anywhere else.
    function authorizationNonce(bytes32 invoiceId, address payee, string calldata walrusBlobId, bytes32 salt) public pure returns (bytes32) {
        return keccak256(abi.encode(invoiceId, payee, keccak256(bytes(walrusBlobId)), salt));
    }

    /// An agent's signed EIP-3009 payment.
    struct Authorization {
        address payer;
        uint256 amount;
        bytes32 salt;
        uint256 validAfter;
        uint256 validBefore;
        uint8 v;
        bytes32 r;
        bytes32 s;
    }

    /// @notice Submit an agent's signed payment. The token checks the signature, its dates and that it is unused.
    function payWithAuthorization(bytes32 invoiceId, address payee, string calldata walrusBlobId, Authorization calldata a) external nonReentrant {
        _count(invoiceId, payee, a.amount);
        IERC20Authorization(token).receiveWithAuthorization(
            a.payer, address(this), a.amount, a.validAfter, a.validBefore, authorizationNonce(invoiceId, payee, walrusBlobId, a.salt), a.v, a.r, a.s
        );
        uint256 fee = (a.amount * feeBps) / 10_000;
        _call(abi.encodeCall(IERC20Authorization.transfer, (payee, a.amount - fee)));
        emit InvoicePaid(invoiceId, a.payer, payee, a.amount, walrusBlobId, token);
        if (fee != 0) {
            _call(abi.encodeCall(IERC20Authorization.transfer, (feeRecipient, fee)));
            emit AgentFeePaid(invoiceId, a.payer, feeRecipient, fee);
        }
    }

    function _count(bytes32 invoiceId, address payee, uint256 amount) private {
        if (amount == 0) revert ZeroAmount();
        if (payee == address(0)) revert ZeroPayee();
        if (payee == address(this)) revert InvalidPayee();
        settled[invoiceId] += amount;
        payments[invoiceId] += 1;
    }

    /// @dev Accepts tokens that return nothing, rejects those that return false.
    function _call(bytes memory data) private {
        (bool ok, bytes memory ret) = token.call(data);
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) revert TransferFailed();
    }
}
