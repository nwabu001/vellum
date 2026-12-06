// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {VellumSettlement} from "../src/VellumSettlement.sol";

contract Payee { receive() external payable {} }
contract Rejecter { receive() external payable { revert("no"); } }
contract Reenter {
    VellumSettlement s; bool tried;
    constructor(VellumSettlement _s) { s = _s; }
    receive() external payable {
        if (!tried) { tried = true; s.pay{value: msg.value}(bytes32(uint256(9)), payable(address(this)), "x"); }
    }
}

contract VellumSettlementTest {
    VellumSettlement s;
    event InvoicePaid(bytes32 indexed invoiceId, address indexed payer, address indexed payee, uint256 amount, string walrusBlobId);

    function setUp() public { s = new VellumSettlement(); }
    receive() external payable {}

    function test_forwardsFullAmountAndRecords() public {
        Payee p = new Payee();
        bytes32 id = keccak256("VLM-TEST-0001");
        s.pay{value: 1.5 ether}(id, payable(address(p)), "blob123");
        require(address(p).balance == 1.5 ether, "payee not paid");
        require(address(s).balance == 0, "contract kept funds");
        require(s.settled(id) == 1.5 ether, "settled");
        require(s.payments(id) == 1, "count");
        s.pay{value: 0.5 ether}(id, payable(address(p)), "blob123");
        require(s.settled(id) == 2 ether && s.payments(id) == 2, "accumulate");
    }

    function test_revertsOnZeroAmount() public {
        try s.pay{value: 0}(bytes32(0), payable(address(1)), "b") { revert("should revert"); } catch {}
    }

    function test_revertsOnZeroPayee() public {
        try s.pay{value: 1}(bytes32(0), payable(address(0)), "b") { revert("should revert"); } catch {}
    }

    function test_revertsWhenPayeeRejects() public {
        Rejecter r = new Rejecter();
        try s.pay{value: 1}(bytes32(0), payable(address(r)), "b") { revert("should revert"); } catch {}
        require(address(s).balance == 0, "no funds stuck");
    }

    function test_blocksReentrancy() public {
        Reenter r = new Reenter(s);
        try s.pay{value: 1}(bytes32(uint256(1)), payable(address(r)), "b") { revert("should revert"); } catch {}
        require(address(s).balance == 0, "no funds stuck");
    }
}
