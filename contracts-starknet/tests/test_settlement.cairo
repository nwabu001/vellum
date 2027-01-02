use core::num::traits::Zero;
use snforge_std::{
    ContractClassTrait, DeclareResultTrait, EventSpyAssertionsTrait, declare, spy_events,
    start_cheat_caller_address, stop_cheat_caller_address,
};
use starknet::ContractAddress;
use vellum_settlement::VellumSettlement::{Event, InvoicePaid};
use vellum_settlement::{
    IVellumSettlementDispatcher, IVellumSettlementDispatcherTrait, IVellumSettlementSafeDispatcher,
    IVellumSettlementSafeDispatcherTrait,
};

const USDC_SEPOLIA: felt252 = 0x0512feac6339ff7889822cb5aa2a86c848e9d392bb0e3e237c008674feed8343;
// Invoice ids are keccak256 hashes, so they fill more than one felt.
const INVOICE: u256 = 0xf21bd8a1c5a0e1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f607182930;
const ONE_USDC: u256 = 1_000_000;

/// A small USDC stand-in with switches for the ways a token can misbehave.
#[starknet::interface]
trait IMockUSDC<T> {
    fn mint(ref self: T, to: ContractAddress, amount: u256);
    fn approve(ref self: T, spender: ContractAddress, amount: u256) -> bool;
    fn allowance(self: @T, owner: ContractAddress, spender: ContractAddress) -> u256;
    fn balance_of(self: @T, account: ContractAddress) -> u256;
    fn transfer_from(
        ref self: T, sender: ContractAddress, recipient: ContractAddress, amount: u256,
    ) -> bool;
    fn set_returns_false(ref self: T, on: bool);
    fn set_reenter(ref self: T, target: ContractAddress);
}

#[starknet::contract]
mod MockUSDC {
    use core::num::traits::Zero;
    use starknet::storage::{
        Map, StoragePathEntry, StoragePointerReadAccess, StoragePointerWriteAccess,
    };
    use starknet::{ContractAddress, get_caller_address};
    use vellum_settlement::{IVellumSettlementDispatcher, IVellumSettlementDispatcherTrait};

    #[storage]
    struct Storage {
        balances: Map<ContractAddress, u256>,
        allowances: Map<(ContractAddress, ContractAddress), u256>,
        returns_false: bool,
        reenter: ContractAddress,
    }

    #[abi(embed_v0)]
    impl Impl of super::IMockUSDC<ContractState> {
        fn mint(ref self: ContractState, to: ContractAddress, amount: u256) {
            let b = self.balances.entry(to);
            b.write(b.read() + amount);
        }
        fn approve(ref self: ContractState, spender: ContractAddress, amount: u256) -> bool {
            self.allowances.entry((get_caller_address(), spender)).write(amount);
            true
        }
        fn allowance(
            self: @ContractState, owner: ContractAddress, spender: ContractAddress,
        ) -> u256 {
            self.allowances.entry((owner, spender)).read()
        }
        fn balance_of(self: @ContractState, account: ContractAddress) -> u256 {
            self.balances.entry(account).read()
        }
        fn transfer_from(
            ref self: ContractState,
            sender: ContractAddress,
            recipient: ContractAddress,
            amount: u256,
        ) -> bool {
            if self.returns_false.read() {
                return false;
            }
            let target = self.reenter.read();
            if target.is_non_zero() {
                IVellumSettlementDispatcher { contract_address: target }
                    .pay(1, recipient, amount, "again");
            }
            let allowed = self.allowances.entry((sender, get_caller_address()));
            assert(allowed.read() >= amount, 'allowance');
            let from = self.balances.entry(sender);
            assert(from.read() >= amount, 'balance');
            allowed.write(allowed.read() - amount);
            from.write(from.read() - amount);
            let to = self.balances.entry(recipient);
            to.write(to.read() + amount);
            true
        }
        fn set_returns_false(ref self: ContractState, on: bool) {
            self.returns_false.write(on);
        }
        fn set_reenter(ref self: ContractState, target: ContractAddress) {
            self.reenter.write(target);
        }
    }
}

fn payer() -> ContractAddress {
    'payer'.try_into().unwrap()
}
fn payee() -> ContractAddress {
    'payee'.try_into().unwrap()
}

fn deploy_settlement(token: ContractAddress) -> ContractAddress {
    let class = declare("VellumSettlement").unwrap().contract_class();
    let (address, _) = class.deploy(@array![token.into()]).unwrap();
    address
}

/// A funded payer that has approved `approved`, ready to call `pay`.
fn setup(approved: u256) -> (IMockUSDCDispatcher, ContractAddress) {
    let (token, _) = declare("MockUSDC").unwrap().contract_class().deploy(@array![]).unwrap();
    let usdc = IMockUSDCDispatcher { contract_address: token };
    let settlement = deploy_settlement(token);
    usdc.mint(payer(), 100 * ONE_USDC);
    start_cheat_caller_address(token, payer());
    usdc.approve(settlement, approved);
    stop_cheat_caller_address(token);
    start_cheat_caller_address(settlement, payer());
    (usdc, settlement)
}

/// Runs a payment that must fail, and checks the reason and that nothing moved.
fn refused(
    usdc: IMockUSDCDispatcher,
    settlement: ContractAddress,
    to: ContractAddress,
    amount: u256,
    reason: felt252,
) {
    let safe = IVellumSettlementSafeDispatcher { contract_address: settlement };
    #[feature("safe_dispatcher")]
    match safe.pay(INVOICE, to, amount, "blob") {
        Result::Ok(_) => core::panic_with_felt252('should have failed'),
        Result::Err(data) => assert(*data.at(0) == reason, *data.at(0)),
    }
    assert(usdc.balance_of(payer()) == 100 * ONE_USDC, 'payer lost money');
}

#[test]
fn pays_the_payee_directly_and_records_it() {
    let (usdc, address) = setup(5 * ONE_USDC);
    let settlement = IVellumSettlementDispatcher { contract_address: address };
    let mut spy = spy_events();

    settlement.pay(INVOICE, payee(), 5 * ONE_USDC, "PJvjObdEqhjyOnJ6ATLc3G4i7dxBRtvVH_BfQW2V37Q");

    assert(usdc.balance_of(payee()) == 5 * ONE_USDC, 'payee amount');
    assert(usdc.balance_of(payer()) == 95 * ONE_USDC, 'payer amount');
    assert(usdc.balance_of(address) == 0, 'contract holds money');
    assert(usdc.allowance(payer(), address) == 0, 'allowance left');
    assert(settlement.settled(INVOICE) == 5 * ONE_USDC, 'settled');
    assert(settlement.payments(INVOICE) == 1, 'payments');
    assert(settlement.token() == usdc.contract_address, 'token');
    spy
        .assert_emitted(
            @array![
                (
                    address,
                    Event::InvoicePaid(
                        InvoicePaid {
                            invoice_id: INVOICE,
                            payer: payer(),
                            payee: payee(),
                            amount: 5 * ONE_USDC,
                            walrus_blob_id: "PJvjObdEqhjyOnJ6ATLc3G4i7dxBRtvVH_BfQW2V37Q",
                            token: usdc.contract_address,
                        },
                    ),
                ),
            ],
        );
}

#[test]
fn part_payments_add_up_and_invoices_stay_apart() {
    let (_, address) = setup(10 * ONE_USDC);
    let settlement = IVellumSettlementDispatcher { contract_address: address };
    settlement.pay(INVOICE, payee(), 2 * ONE_USDC, "a");
    settlement.pay(INVOICE, payee(), 3 * ONE_USDC, "b");
    settlement.pay(7, payee(), ONE_USDC, "c");
    assert(settlement.settled(INVOICE) == 5 * ONE_USDC, 'settled');
    assert(settlement.payments(INVOICE) == 2, 'payments');
    assert(settlement.settled(7) == ONE_USDC, 'other invoice');
    assert(settlement.payments(7) == 1, 'other payments');
}

#[test]
#[fuzzer(runs: 100)]
fn never_holds_funds(seed: u64) {
    let amount: u256 = (seed.into() % (100 * ONE_USDC)) + 1;
    let (usdc, address) = setup(amount);
    IVellumSettlementDispatcher { contract_address: address }.pay(INVOICE, payee(), amount, "x");
    assert(usdc.balance_of(address) == 0, 'contract holds money');
    assert(usdc.balance_of(payee()) == amount, 'payee amount');
}

#[test]
fn refuses_zero_amount() {
    let (usdc, address) = setup(ONE_USDC);
    refused(usdc, address, payee(), 0, 'Vellum: zero amount');
}

#[test]
fn refuses_zero_payee() {
    let (usdc, address) = setup(ONE_USDC);
    refused(usdc, address, Zero::zero(), ONE_USDC, 'Vellum: zero payee');
}

#[test]
fn refuses_itself_as_payee() {
    let (usdc, address) = setup(ONE_USDC);
    refused(usdc, address, address, ONE_USDC, 'Vellum: invalid payee');
}

#[test]
fn refuses_more_than_was_approved() {
    let (usdc, address) = setup(ONE_USDC);
    refused(usdc, address, payee(), ONE_USDC + 1, 'allowance');
}

#[test]
fn refuses_when_the_payer_is_short() {
    let (usdc, address) = setup(500 * ONE_USDC);
    refused(usdc, address, payee(), 101 * ONE_USDC, 'balance');
}

#[test]
fn refuses_when_the_token_returns_false() {
    let (usdc, address) = setup(ONE_USDC);
    usdc.set_returns_false(true);
    refused(usdc, address, payee(), ONE_USDC, 'Vellum: transfer failed');
}

#[test]
fn blocks_reentrancy() {
    let (usdc, address) = setup(ONE_USDC);
    usdc.set_reenter(address);
    refused(usdc, address, payee(), ONE_USDC, 'Vellum: reentrancy');
}

#[test]
fn refuses_a_token_that_is_not_a_contract() {
    let class = declare("VellumSettlement").unwrap().contract_class();
    match class.deploy(@array!['nobody']) {
        Result::Ok(_) => core::panic_with_felt252('should have failed'),
        Result::Err(data) => assert(*data.at(0) == 'Vellum: invalid token', *data.at(0)),
    }
}

/// The parts of Circle's USDC needed to fund a payer on a forked network.
#[starknet::interface]
trait ICircleUSDC<T> {
    fn owner(self: @T) -> ContractAddress;
    fn update_master_minter(ref self: T, new_master_minter: ContractAddress);
    fn configure_controller(ref self: T, controller: ContractAddress, minter: ContractAddress);
    fn configure_minter(ref self: T, minter_allowed_amount: u256);
    fn mint(ref self: T, to: ContractAddress, amount: u256);
    fn update_blocklister(ref self: T, new_blocklister: ContractAddress);
    fn blocklist(ref self: T, account: ContractAddress);
}

/// Circle's own USDC contract on a copy of Starknet Sepolia, with a payer holding 100 USDC
/// who has approved `approved`. Owner calls are simulated; nothing reaches the real network.
fn setup_real(approved: u256) -> (IMockUSDCDispatcher, ContractAddress) {
    let token: ContractAddress = USDC_SEPOLIA.try_into().unwrap();
    let circle = ICircleUSDCDispatcher { contract_address: token };
    let boss: ContractAddress = 'boss'.try_into().unwrap();
    start_cheat_caller_address(token, circle.owner());
    circle.update_master_minter(boss);
    circle.update_blocklister(boss);
    start_cheat_caller_address(token, boss);
    circle.configure_controller(boss, boss);
    circle.configure_minter(100 * ONE_USDC);
    circle.mint(payer(), 100 * ONE_USDC);
    let settlement = deploy_settlement(token);
    let usdc = IMockUSDCDispatcher { contract_address: token };
    start_cheat_caller_address(token, payer());
    usdc.approve(settlement, approved);
    stop_cheat_caller_address(token);
    start_cheat_caller_address(settlement, payer());
    (usdc, settlement)
}

#[test]
#[fork("SEPOLIA")]
fn real_usdc_reaches_the_payee_in_full() {
    let (usdc, address) = setup_real(4 * ONE_USDC);
    let settlement = IVellumSettlementDispatcher { contract_address: address };
    settlement.pay(INVOICE, payee(), 4 * ONE_USDC, "blob");
    assert(usdc.balance_of(payee()) == 4 * ONE_USDC, 'payee amount');
    assert(usdc.balance_of(payer()) == 96 * ONE_USDC, 'payer amount');
    assert(usdc.balance_of(address) == 0, 'contract holds money');
    assert(settlement.settled(INVOICE) == 4 * ONE_USDC, 'settled');
}

#[test]
#[fork("SEPOLIA")]
#[should_panic(expected: ('Address is blocklisted', 'ENTRYPOINT_FAILED', 'ENTRYPOINT_FAILED'))]
fn real_usdc_to_a_blocked_payee_fails() {
    let (usdc, address) = setup_real(4 * ONE_USDC);
    start_cheat_caller_address(usdc.contract_address, 'boss'.try_into().unwrap());
    ICircleUSDCDispatcher { contract_address: usdc.contract_address }.blocklist(payee());
    stop_cheat_caller_address(usdc.contract_address);
    IVellumSettlementDispatcher { contract_address: address }
        .pay(INVOICE, payee(), 4 * ONE_USDC, "blob");
}
