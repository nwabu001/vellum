// GOAT Testnet3: test wallets and contract deployment. Test funds only.
//   bun scripts/goat.ts wallets     make the test wallets it needs in .secrets.json (git-ignored)
//   (cd contracts && forge build) && bun scripts/goat.ts deploy
//   bun scripts/goat.ts register https://…/agent-registration.json     (ERC-8004 identity)
// RPC points at a local fork.
import { createPublicClient, createWalletClient, defineChain, formatEther, http, parseAbi, parseEventLogs, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { NETWORKS } from "../src/server/arc";
import { AGENT_ABI } from "../src/server/x402";

export const net = NETWORKS["goat-testnet3"];
export const RPC = process.env.RPC || net.rpc[0]!;
export const chain = defineChain({ id: net.chainId, name: net.name, nativeCurrency: net.native, rpcUrls: { default: { http: [RPC] } }, testnet: true });
export const IDENTITY = "0x54B8d8E2455946f2A5B8982283f2359812e815ce";
const file = new URL("../.secrets.json", import.meta.url);
/** fujiKey deploys and pays network fees, agentKey is the paying agent, payeeKey the supplier, feeKey receives fees. */
export async function wallets(make = false) {
  const s = await Bun.file(file).json();
  if (make) { for (const k of ["agentKey", "payeeKey", "feeKey"]) s[k] ||= generatePrivateKey(); await Bun.write(file, JSON.stringify(s, null, 2)); }
  const of = (k: string) => { if (!s[k]) throw new Error(`"${k}" is missing. Run: bun scripts/goat.ts wallets`); return privateKeyToAccount(s[k] as Hex); };
  return { relayer: of("fujiKey"), agent: of("agentKey"), payee: of("payeeKey"), fee: of("feeKey"), agentKey: s.agentKey as Hex };
}

if (import.meta.main) {
  const cmd = process.argv[2], w = await wallets(cmd === "wallets"), transport = http(RPC), pub = createPublicClient({ chain, transport });
  if ((await pub.getChainId()) !== net.chainId) throw new Error("Not GOAT Testnet3");
  const wallet = createWalletClient({ account: w.relayer, chain, transport }), gas = await pub.getBalance({ address: w.relayer.address });
  for (const k of ["relayer", "agent", "payee", "fee"] as const) console.log(k.padEnd(8), w[k].address);
  console.log(`The first wallet has ${formatEther(gas)} test BTC`);
  if (cmd !== "wallets" && gas === 0n) throw new Error("It needs test BTC from " + net.faucet);
  if (cmd === "deploy") {
    const a = await Bun.file(new URL("../contracts/out/VellumSettlementAgent.sol/VellumSettlementAgent.json", import.meta.url)).json();
    const hash = await wallet.deployContract({ abi: a.abi, bytecode: a.bytecode.object, args: [net.token!.address, w.fee.address, BigInt(net.agents!.feeBps)] });
    const r = await pub.waitForTransactionReceipt({ hash });
    if (r.status !== "success") throw new Error("Deployment failed: " + hash);
    const read = (functionName: "token" | "feeBps" | "feeRecipient") => pub.readContract({ address: r.contractAddress!, abi: AGENT_ABI, functionName });
    console.log(`VellumSettlementAgent ${r.contractAddress}\n${net.explorer}/tx/${hash}\ntoken ${await read("token")}  fee ${await read("feeBps")} bps to ${await read("feeRecipient")}`);
  }
  if (cmd === "register") {
    const uri = process.argv[3]; if (!uri?.startsWith("https://")) throw new Error("Give the https address of the registration file");
    const abi = parseAbi(["function register(string agentURI) returns (uint256)", "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)"]);
    const hash = await wallet.writeContract({ address: IDENTITY, abi, functionName: "register", args: [uri] });
    const r = await pub.waitForTransactionReceipt({ hash });
    if (r.status !== "success") throw new Error("Registration failed: " + hash);
    console.log(`Agent #${parseEventLogs({ abi, logs: r.logs, eventName: "Transfer" })[0]?.args.tokenId}\n${net.explorer}/tx/${hash}`);
  }
}
