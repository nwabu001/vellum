// Vellum on Starknet Sepolia. Testnet only, with a key that only ever holds test funds
// ("starknetKey" in .secrets.json, git-ignored).
//   bun scripts/starknet.ts wallet    create the key if there is none, show the address and balances
//   bun scripts/starknet.ts deploy    activate the wallet, then declare and deploy VellumSettlement
//   bun scripts/starknet.ts pay       approve and pay 1 USDC in one transaction, then check the result
// Build first: (cd contracts-starknet && scarb build)
import { Account, CallData, RpcProvider, cairo, byteArray, ec, hash, num, stark, type Call } from "starknet";
import { keccak256, toHex } from "viem";

const RPC = process.env.STARKNET_RPC || "https://starknet-sepolia-rpc.publicnode.com";
const EXPLORER = "https://sepolia.voyager.online";
const USDC = "0x0512feac6339ff7889822cb5aa2a86c848e9d392bb0e3e237c008674feed8343"; // Circle's test USDC
const STRK = "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
const ACCOUNT_CLASS = "0x05b4b537eaa2399e3aa99c4e2e0208ebd6c71bc1467938cd52c798c601e43564"; // OpenZeppelin account
const SETTLEMENT = process.env.SETTLEMENT || "";
const SECRETS = new URL("../.secrets.json", import.meta.url);

const secrets = await Bun.file(SECRETS).json();
const command = process.argv[2];
if (!secrets.starknetKey) {
  if (command !== "wallet") throw new Error("Run `bun scripts/starknet.ts wallet` first");
  secrets.starknetKey = stark.randomAddress();
  await Bun.write(SECRETS, JSON.stringify(secrets, null, 2));
  console.log("Created a new test-only key");
}
const provider = new RpcProvider({ nodeUrl: RPC });
const chain = await provider.getChainId();
if (chain !== "0x534e5f5345504f4c4941") throw new Error("Not Starknet Sepolia: " + chain);
const publicKey = ec.starkCurve.getStarkKey(secrets.starknetKey);
const calldata = CallData.compile({ publicKey });
const addressOf = (salt: string) => num.toHex64(hash.calculateContractAddressFromHash(salt, ACCOUNT_CLASS, calldata, 0));
const wallet = addressOf(publicKey);
// A second address of the same key, so a test payment really moves between two addresses.
const payee = addressOf("0x1");
const account = new Account({ provider, address: wallet, signer: secrets.starknetKey });

const u256 = (r: string[]) => BigInt(r[0]!) + (BigInt(r[1]!) << 128n);
const balance = async (token: string, of: string) => u256(await provider.callContract({ contractAddress: token, entrypoint: "balance_of", calldata: [of] }, "latest"));
const check = (name: string, ok: boolean, got?: unknown) => { if (!ok) throw new Error(`FAILED: ${name} (got ${String(got)})`); console.log("ok  " + name); };
const done = async (label: string, tx: string) => {
  const r: any = await provider.waitForTransaction(tx);
  if (r.execution_status !== "SUCCEEDED") throw new Error(`${label} failed: ${r.revert_reason}`);
  console.log(`${label}  ${EXPLORER}/tx/${tx}`);
  return r;
};

if (command === "wallet") {
  console.log(`Wallet ${wallet}`);
  console.log(`STRK ${Number(await balance(STRK, wallet)) / 1e18}   USDC ${Number(await balance(USDC, wallet)) / 1e6}`);
} else if (command === "deploy") {
  if (!(await provider.getClassHashAt(wallet).catch(() => null))) {
    const { transaction_hash } = await account.deployAccount({ classHash: ACCOUNT_CLASS, constructorCalldata: calldata, addressSalt: publicKey });
    await done("Wallet activated", transaction_hash);
  }
  const out = new URL("../contracts-starknet/target/dev/vellum_settlement_VellumSettlement", import.meta.url).href;
  const contract = await Bun.file(new URL(out + ".contract_class.json")).json();
  const casm = await Bun.file(new URL(out + ".compiled_contract_class.json")).json();
  const declared = await account.declareIfNot({ contract, casm });
  if (declared.transaction_hash) await done("Contract declared", declared.transaction_hash);
  const d = await account.deployContract({ classHash: declared.class_hash, constructorCalldata: [USDC] });
  await done("Contract deployed", d.transaction_hash);
  console.log(`Class    ${declared.class_hash}\nContract ${num.toHex64(d.contract_address)}\n${EXPLORER}/contract/${num.toHex64(d.contract_address)}`);
} else if (command === "pay") {
  if (!SETTLEMENT) throw new Error("Set SETTLEMENT to the deployed contract");
  const code = process.argv[3] || "VLM-STRK-TEST", invoiceId = BigInt(keccak256(toHex(code))), amount = 1_000_000n;
  const read = async (fn: string) => provider.callContract({ contractAddress: SETTLEMENT, entrypoint: fn, calldata: CallData.compile([cairo.uint256(invoiceId)]) }, "latest");
  const before = { payer: await balance(USDC, wallet), payee: await balance(USDC, payee), settled: u256(await read("settled")) };
  const calls: Call[] = [
    { contractAddress: USDC, entrypoint: "approve", calldata: CallData.compile([SETTLEMENT, cairo.uint256(amount)]) },
    { contractAddress: SETTLEMENT, entrypoint: "pay", calldata: CallData.compile([cairo.uint256(invoiceId), payee, cairo.uint256(amount), byteArray.byteArrayFromString("test-payment-no-walrus-record")]) },
  ];
  const { transaction_hash } = await account.execute(calls);
  const r = await done(`Paid 1 USDC for ${code}`, transaction_hash);
  const key = num.toHex(hash.starknetKeccak("InvoicePaid"));
  const event = r.events.find((e: any) => BigInt(e.from_address) === BigInt(SETTLEMENT) && BigInt(e.keys[0]) === BigInt(key));
  check("one InvoicePaid event names the invoice, payer and payee", !!event && u256(event.keys.slice(1, 3)) === invoiceId && BigInt(event.keys[3]) === BigInt(wallet) && BigInt(event.keys[4]) === BigInt(payee) && u256(event.data.slice(0, 2)) === amount);
  check("the payee got exactly 1 USDC", (await balance(USDC, payee)) - before.payee === amount);
  check("the payer paid exactly 1 USDC", before.payer - (await balance(USDC, wallet)) === amount);
  check("the contract holds nothing", (await balance(USDC, SETTLEMENT)) === 0n);
  check("the contract counted the payment", u256(await read("settled")) - before.settled === amount);
} else throw new Error("Use wallet, deploy or pay");
