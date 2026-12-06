import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
const kp = new Ed25519Keypair();
const evm = generatePrivateKey();
console.log(JSON.stringify({ suiKey: kp.getSecretKey(), suiAddress: kp.toSuiAddress(), evmKey: evm, evmAddress: privateKeyToAccount(evm).address }, null, 2));
