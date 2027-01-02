//! Settles Vellum invoices in USDC on Starknet.
//!
//! Same job as VellumSettlementToken on EVM chains: USDC moves from payer to payee
//! directly, and an event ties the payment to the invoice stored on Walrus. This contract
//! never holds USDC. A Starknet account sends `approve` and `pay` together in one
//! transaction, so the payer signs once.
use starknet::ContractAddress;

/// The only two ERC-20 calls used here and in the tests.
#[starknet::interface]
pub trait IERC20<TState> {
    fn transfer_from(
        ref self: TState, sender: ContractAddress, recipient: ContractAddress, amount: u256,
    ) -> bool;
    fn balance_of(self: @TState, account: ContractAddress) -> u256;
}

#[starknet::interface]
pub trait IVellumSettlement<TState> {
    /// Pays an invoice. The caller must have approved this contract for `amount`.
    /// `invoice_id` is keccak256 of the Vellum invoice code, e.g. "VLM-8K2Q-T7NA".
    fn pay(
        ref self: TState,
        invoice_id: u256,
        payee: ContractAddress,
        amount: u256,
        walrus_blob_id: ByteArray,
    );
    /// The one token this deployment settles in. Fixed at deployment.
    fn token(self: @TState) -> ContractAddress;
    /// Total settled against an invoice, in the token's own decimals (6 for USDC).
    fn settled(self: @TState, invoice_id: u256) -> u256;
    /// Number of payments made against an invoice.
    fn payments(self: @TState, invoice_id: u256) -> u64;
}

#[starknet::contract]
pub mod VellumSettlement {
    use core::num::traits::Zero;
    use starknet::storage::{
        Map, StoragePathEntry, StoragePointerReadAccess, StoragePointerWriteAccess,
    };
    use starknet::syscalls::get_class_hash_at_syscall;
    use starknet::{ContractAddress, SyscallResultTrait, get_caller_address, get_contract_address};
    use super::{IERC20Dispatcher, IERC20DispatcherTrait};

    #[storage]
    struct Storage {
        token: ContractAddress,
        settled: Map<u256, u256>,
        payments: Map<u256, u64>,
        locked: bool,
    }

    #[event]
    #[derive(Drop, starknet::Event)]
    pub enum Event {
        InvoicePaid: InvoicePaid,
    }

    #[derive(Drop, starknet::Event)]
    pub struct InvoicePaid {
        #[key]
        pub invoice_id: u256,
        #[key]
        pub payer: ContractAddress,
        #[key]
        pub payee: ContractAddress,
        pub amount: u256,
        pub walrus_blob_id: ByteArray,
        pub token: ContractAddress,
    }

    #[constructor]
    fn constructor(ref self: ContractState, token: ContractAddress) {
        assert(
            get_class_hash_at_syscall(token).unwrap_syscall().is_non_zero(),
            'Vellum: invalid token',
        );
        self.token.write(token);
    }

    #[abi(embed_v0)]
    impl VellumSettlementImpl of super::IVellumSettlement<ContractState> {
        fn pay(
            ref self: ContractState,
            invoice_id: u256,
            payee: ContractAddress,
            amount: u256,
            walrus_blob_id: ByteArray,
        ) {
            assert(!self.locked.read(), 'Vellum: reentrancy');
            self.locked.write(true);

            assert(amount.is_non_zero(), 'Vellum: zero amount');
            assert(payee.is_non_zero(), 'Vellum: zero payee');
            // Nothing can leave this contract, so it must never be the payee.
            assert(payee != get_contract_address(), 'Vellum: invalid payee');

            let payer = get_caller_address();
            let token = self.token.read();
            let settled = self.settled.entry(invoice_id);
            settled.write(settled.read() + amount);
            let payments = self.payments.entry(invoice_id);
            payments.write(payments.read() + 1);

            let moved = IERC20Dispatcher { contract_address: token }
                .transfer_from(payer, payee, amount);
            assert(moved, 'Vellum: transfer failed');

            self.emit(InvoicePaid { invoice_id, payer, payee, amount, walrus_blob_id, token });
            self.locked.write(false);
        }

        fn token(self: @ContractState) -> ContractAddress {
            self.token.read()
        }

        fn settled(self: @ContractState, invoice_id: u256) -> u256 {
            self.settled.entry(invoice_id).read()
        }

        fn payments(self: @ContractState, invoice_id: u256) -> u64 {
            self.payments.entry(invoice_id).read()
        }
    }
}
