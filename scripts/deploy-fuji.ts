// Deploys VellumSettlementToken to Avalanche Fuji, pointed at Circle's test USDC. Testnet only.
//   (cd contracts && forge build) && bun scripts/deploy-fuji.ts
// Reads "fujiKey" from .secrets.json (git-ignored). Use a key that only ever holds test funds.
import { createPublicClient, createWalletClient, formatEther, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { avalancheFuji } from "viem/chains";
import { NETWORKS } from "../src/server/arc";
import artifact from "../contracts/out/VellumSettlementToken.sol/VellumSettlementToken.json";

const net = NETWORKS["avalanche-fuji"];
const key = (await Bun.file(new URL("../.secrets.json", import.meta.url)).json()).fujiKey as Hex | undefined;
if (!key) throw new Error('Add "fujiKey" to .secrets.json first');
const account = privateKeyToAccount(key);
const transport = http(process.env.RPC || net.rpc[0]);
const pub = createPublicClient({ chain: avalancheFuji, transport });
if ((await pub.getChainId()) !== net.chainId) throw new Error("Not Avalanche Fuji");
const balance = await pub.getBalance({ address: account.address });
console.log(`Deployer ${account.address} has ${formatEther(balance)} test AVAX`);
if (balance === 0n) throw new Error("It needs test AVAX from a Fuji faucet");
const hash = await createWalletClient({ account, chain: avalancheFuji, transport }).deployContract({ abi: artifact.abi, bytecode: artifact.bytecode.object as Hex, args: [net.token!.address] });
const r = await pub.waitForTransactionReceipt({ hash });
if (r.status !== "success") throw new Error("Deployment failed: " + hash);
console.log(`VellumSettlementToken ${r.contractAddress}\n${net.explorer}/tx/${hash}`);
