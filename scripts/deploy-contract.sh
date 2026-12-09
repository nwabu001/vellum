#!/usr/bin/env bash
# One-time: deploy VellumSettlement to Arc with the deployer key in .secrets.json.
# Testnet by default; for Arc Mainnet run: RPC=https://rpc.mainnet.arc.io bash scripts/deploy-contract.sh
set -e
cd "$(dirname "$0")/../contracts"
RPC=${RPC:-https://rpc.testnet.arc.io}
KEY=$(node -e "console.log(require('../.secrets.json').evmKey)")
forge create src/VellumSettlement.sol:VellumSettlement --rpc-url "$RPC" --private-key "$KEY" --broadcast 2>&1 | grep -v -i nightly
