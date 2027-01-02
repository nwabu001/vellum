// x402 version 2 messages for paying a Vellum invoice. Used by the server and by the paying agent.
// Spec: https://github.com/x402-foundation/x402/blob/main/specs/x402-specification-v2.md
//
// The scheme is "exact" with our own asset transfer method, "eip3009-invoice". It is a normal EIP-3009
// authorization whose nonce commits to the invoice, the payee and the sealed document, so nobody who
// sees the signature can use it for anything else. Clients that don't know the method must skip it.
import { encodeAbiParameters, getAddress, isAddress, keccak256, parseAbi, parseSignature, recoverTypedDataAddress, toHex, type Hex } from "viem";

export const METHOD = "eip3009-invoice";
export const TIMEOUT_SECONDS = 300;

export interface Requirements {
  scheme: string; network: string; amount: string; asset: string; payTo: string; maxTimeoutSeconds: number;
  extra: { assetTransferMethod: string; paymentFlow: string; name: string; version: string; invoiceId: Hex; payee: string; documentBlobId: string; feeBps: number };
}
export interface PaymentRequired { x402Version: 2; error?: string; resource: { url: string; description: string; mimeType: string; serviceName: string }; accepts: Requirements[] }
export interface Authorization { from: string; to: string; value: string; validAfter: string; validBefore: string; nonce: Hex }
export interface PaymentPayload { x402Version: 2; accepted: Requirements; payload: { signature: Hex; salt: Hex; authorization: Authorization } }
export interface Settlement { success: boolean; transaction: string; network: string; payer?: string; amount?: string; errorReason?: string; errorMessage?: string }

/** A payment the server refuses. `reason` uses the x402 error names where one fits. */
export class PaymentError extends Error { constructor(public reason: string, msg: string) { super(msg); } }

export const AGENT_ABI = parseAbi([
  "struct Authorization { address payer; uint256 amount; bytes32 salt; uint256 validAfter; uint256 validBefore; uint8 v; bytes32 r; bytes32 s; }",
  "function payWithAuthorization(bytes32 invoiceId, address payee, string walrusBlobId, Authorization a)",
  "function feeBps() view returns (uint256)",
  "function feeRecipient() view returns (address)",
  "function token() view returns (address)",
  "error ZeroAmount()", "error ZeroPayee()", "error InvalidPayee()", "error TransferFailed()", "error Reentrancy()",
]);

export const b64 = (v: unknown) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(v))));
export const unb64 = <T = any>(s: string): T => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0))));

/** Same as authorizationNonce() in VellumSettlementAgent. */
export const invoiceNonce = (invoiceId: Hex, payee: string, blobId: string, salt: Hex): Hex =>
  keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "address" }, { type: "bytes32" }, { type: "bytes32" }], [invoiceId, getAddress(payee), keccak256(toHex(blobId)), salt]));

export const typedData = (r: Requirements, a: Authorization) => ({
  domain: { name: r.extra.name, version: r.extra.version, chainId: Number(r.network.split(":")[1]), verifyingContract: getAddress(r.asset) },
  primaryType: "ReceiveWithAuthorization" as const,
  types: { ReceiveWithAuthorization: [
    { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
  ] },
  message: { from: getAddress(a.from), to: getAddress(a.to), value: BigInt(a.value), validAfter: BigInt(a.validAfter), validBefore: BigInt(a.validBefore), nonce: a.nonce },
});

const HEX32 = /^0x[0-9a-fA-F]{64}$/, UINT = /^\d{1,30}$/;

/** Checks a PAYMENT-SIGNATURE header against what is owed now. Returns the contract call's arguments. */
export async function checkPayment(header: string, want: Requirements, now = Math.floor(Date.now() / 1000)) {
  let p: PaymentPayload;
  if (header.length > 8190) throw new PaymentError("invalid_payload", "The payment header is too long");
  try { p = unb64(header); } catch { throw new PaymentError("invalid_payload", "The payment header is not base64 JSON"); }
  if (p?.x402Version !== 2) throw new PaymentError("invalid_x402_version", "Only x402 version 2 is supported");
  const c = p.accepted, a = p.payload?.authorization, sig = p.payload?.signature, salt = p.payload?.salt;
  if (c?.scheme !== want.scheme || c?.extra?.assetTransferMethod !== METHOD) throw new PaymentError("unsupported_scheme", `Use the "exact" scheme with the ${METHOD} method`);
  if (c.network !== want.network) throw new PaymentError("invalid_network", `This invoice settles on ${want.network}`);
  if (!a || !isAddress(String(a.from)) || !isAddress(String(a.to)) || !HEX32.test(String(a.nonce)) || !HEX32.test(String(salt)) || !/^0x[0-9a-fA-F]{130}$/.test(String(sig)) || ![a.value, a.validAfter, a.validBefore].every((x) => UINT.test(String(x))))
    throw new PaymentError("invalid_payload", "The signed payment is incomplete");
  if (getAddress(a.to) !== getAddress(want.payTo)) throw new PaymentError("invalid_payload", "The payment is made out to a different contract");
  if (BigInt(a.value) !== BigInt(want.amount)) throw new PaymentError("invalid_payment_requirements", `The amount due is ${want.amount}, not ${a.value}`);
  if (Number(a.validAfter) >= now) throw new PaymentError("invalid_payload", "The payment is not valid yet");
  if (Number(a.validBefore) < now + 15) throw new PaymentError("invalid_payload", "The payment has expired or is about to");
  if (Number(a.validBefore) > now + want.maxTimeoutSeconds + 60) throw new PaymentError("invalid_payload", `The payment must expire within ${want.maxTimeoutSeconds} seconds`);
  if (a.nonce.toLowerCase() !== invoiceNonce(want.extra.invoiceId, want.extra.payee, want.extra.documentBlobId, salt)) throw new PaymentError("invalid_payload", "The signature is not tied to this invoice, payee and document");
  const signer = await recoverTypedDataAddress({ ...typedData(want, a), signature: sig }).catch(() => null);
  if (!signer || signer !== getAddress(a.from)) throw new PaymentError("invalid_payload", "The signature does not match the payer");
  const { r, s, yParity } = parseSignature(sig);
  return {
    payer: signer, validBefore: Number(a.validBefore),
    args: [want.extra.invoiceId, getAddress(want.extra.payee), want.extra.documentBlobId,
      { payer: signer, amount: BigInt(a.value), salt, validAfter: BigInt(a.validAfter), validBefore: BigInt(a.validBefore), v: 27 + yParity, r, s }] as const,
  };
}

/** The paying side: signs exactly the requirements it is given. Check them before calling this. */
export async function signPayment(r: Requirements, payer: string, sign: (t: ReturnType<typeof typedData>) => Promise<Hex>, now = Math.floor(Date.now() / 1000)): Promise<string> {
  const salt = toHex(crypto.getRandomValues(new Uint8Array(32)));
  const authorization: Authorization = {
    from: getAddress(payer), to: getAddress(r.payTo), value: r.amount,
    validAfter: "0", validBefore: String(now + r.maxTimeoutSeconds), nonce: invoiceNonce(r.extra.invoiceId, r.extra.payee, r.extra.documentBlobId, salt),
  };
  const signature = await sign(typedData(r, authorization));
  return b64({ x402Version: 2, accepted: r, payload: { signature, salt, authorization } } satisfies PaymentPayload);
}
