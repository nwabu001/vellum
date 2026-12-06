#!/usr/bin/env bash
# One-time: deploy VellumSettlement to Arc testnet with the deployer key in .secrets.json
set -e
cd "$(dirname "$0")/../contracts"
KEY=$(node -e "console.log(require('../.secrets.json').evmKey)")
forge create src/VellumSettlement.sol:VellumSettlement --rpc-url https://rpc.testnet.arc.io --private-key "$KEY" --broadcast 2>&1 | grep -v -i nightly
