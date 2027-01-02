// Deploys VellumSettlementUniswap to Unichain Sepolia, using its test USDC and Uniswap v4. Testnet only.
//   (cd contracts && forge build) && bun scripts/deploy-unichain.ts
// Reads "fujiKey" from .secrets.json (git-ignored). Use a key that only ever holds test funds.
import { createPublicClient, createWalletClient, formatEther, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { unichainSepolia } from "viem/chains";
import { NETWORKS } from "../src/server/arc";
import artifact from "../contracts/out/VellumSettlementUniswap.sol/VellumSettlementUniswap.json";

const POOL_MANAGER = "0x00B036B58a818B1BC34d502D3fE730Db729e62AC"; // Uniswap v4, from its published deployments
const net = NETWORKS["unichain-sepolia"];
const key = (await Bun.file(new URL("../.secrets.json", import.meta.url)).json()).fujiKey as Hex | undefined;
if (!key) throw new Error('Add "fujiKey" to .secrets.json first');
const account = privateKeyToAccount(key);
const transport = http(process.env.RPC || net.rpc[0]);
const pub = createPublicClient({ chain: unichainSepolia, transport });
if ((await pub.getChainId()) !== net.chainId) throw new Error("Not Unichain Sepolia");
const balance = await pub.getBalance({ address: account.address });
console.log(`Deployer ${account.address} has ${formatEther(balance)} test ETH`);
if (balance === 0n) throw new Error("It needs test ETH from a Unichain Sepolia faucet");
const hash = await createWalletClient({ account, chain: unichainSepolia, transport }).deployContract({ abi: artifact.abi, bytecode: artifact.bytecode.object as Hex, args: [net.token!.address, POOL_MANAGER] });
const r = await pub.waitForTransactionReceipt({ hash });
if (r.status !== "success") throw new Error("Deployment failed: " + hash);
console.log(`VellumSettlementUniswap ${r.contractAddress}\n${net.explorer}/tx/${hash}`);
