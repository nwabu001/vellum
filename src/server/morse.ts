// Morse (Walrus storage kit on Sui) integration for Vellum, on testnet and mainnet.
// Testnet: content bytes go to Walrus through public publishers (operator-paid WAL).
// Mainnet: Vellum's storage signer pays WAL itself and uploads through Mysten's
// upload relay. Either way the Sui transaction that records the entry/revision in
// the Morse publication is signed by the storage signer.
import { SuiGrpcClient } from "@mysten/sui/grpc";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { decodeSuiPrivateKey } from "@mysten/sui/cryptography";
import { WalrusClient } from "@mysten/walrus";
// Cloudflare bundles .wasm imports as a WebAssembly.Module, which wasm-bindgen's init accepts.
import walrusWasm from "@mysten/walrus-wasm/web/walrus_wasm_bg.wasm";
import {
  KeypairAdapter,
  morseConfig,
  RpcPublicationReader,
  addEntry,
  publishDirect,
  createPublication,
  createCollection,
  HttpPublisherWriteAdapter,
  toPublicationId,
  toPublisherCapId,
  formatUserMessage,
} from "@arcadiasystems/morse-sdk";

export const PUBLISHERS = [
  "https://walrus-testnet-publisher.nami.cloud",
  "https://walrus-testnet-publisher.nodes.guru",
  "https://walrus-testnet-publisher.stakely.io",
  "https://publisher.walrus.banansen.dev",
  "https://testnet-publisher.walrus.graphyte.dev",
  "https://walrus-testnet-publisher.chainbase.online",
  "https://walrus-testnet-publisher.starduststaking.com",
  "https://publisher.walrus-01.tududes.com",
  "https://walrus-testnet-publisher.redundex.com",
];
export type SuiNet = "testnet" | "mainnet";
export const STORAGE: Record<SuiNet, { aggregator: string; suiscan: string; epochs: number; walrusNetwork: string }> = {
  // Testnet epochs are 1 day; mainnet epochs are 2 weeks (13 epochs is about 6 months).
  testnet: { aggregator: "https://aggregator.walrus-testnet.walrus.space", suiscan: "https://suiscan.xyz/testnet", epochs: 50, walrusNetwork: "walrus-testnet" },
  mainnet: { aggregator: "https://aggregator.walrus-mainnet.walrus.space", suiscan: "https://suiscan.xyz/mainnet", epochs: 13, walrusNetwork: "walrus-mainnet" },
};
export const UPLOAD_RELAY = "https://upload-relay.mainnet.walrus.space";
/** Back-compat for records and callers written before mainnet storage. */
export const AGGREGATOR = STORAGE.testnet.aggregator;
export const STORAGE_EPOCHS = STORAGE.testnet.epochs;

export interface MorseEnv {
  SUI_PRIVATE_KEY: string;
  MORSE_PUBLICATION_ID?: string;
  MORSE_PUBLISHER_CAP_ID?: string;
  MORSE_PUBLICATION_ID_MAINNET?: string;
  MORSE_PUBLISHER_CAP_ID_MAINNET?: string;
}

export function publicationFor(env: MorseEnv, net: SuiNet) {
  const publicationId = net === "mainnet" ? env.MORSE_PUBLICATION_ID_MAINNET : env.MORSE_PUBLICATION_ID;
  const publisherCapId = net === "mainnet" ? env.MORSE_PUBLISHER_CAP_ID_MAINNET : env.MORSE_PUBLISHER_CAP_ID;
  if (!publicationId || !publisherCapId) throw new Error(`No Morse publication configured on Sui ${net}`);
  return { publicationId, publisherCapId };
}

export function morse(env: MorseEnv, net: SuiNet = "testnet") {
  const config = morseConfig({ network: net });
  const client = new SuiGrpcClient({ network: net, baseUrl: config.rpcUrl });
  const adapter = KeypairAdapter.fromSecretKey(env.SUI_PRIVATE_KEY, client);
  const reader = RpcPublicationReader.fromMorseConfig(config, client);
  return { config, client, adapter, reader };
}

export interface StoredBlob {
  blobId: string;
  blobObjectId: string;
  publisher: string;
  size: number;
}

/** Upload bytes to Walrus: public publishers on testnet, self-paid through the upload relay on mainnet. */
export async function uploadBlob(env: MorseEnv, owner: string, bytes: Uint8Array, net: SuiNet = "testnet"): Promise<StoredBlob> {
  return net === "mainnet" ? uploadMainnet(env, bytes) : uploadTestnet(owner, bytes);
}

async function uploadMainnet(env: MorseEnv, bytes: Uint8Array): Promise<StoredBlob> {
  const { secretKey } = decodeSuiPrivateKey(env.SUI_PRIVATE_KEY);
  const signer = Ed25519Keypair.fromSecretKey(secretKey);
  const suiClient = new SuiGrpcClient({ network: "mainnet", baseUrl: morseConfig({ network: "mainnet" }).rpcUrl });
  const walrus = new WalrusClient({
    network: "mainnet",
    suiClient: suiClient as any,
    wasmUrl: walrusWasm as any,
    uploadRelay: { host: UPLOAD_RELAY, sendTip: { max: 50_000_000 } }, // tip ceiling: 0.05 SUI
  } as any);
  const r: any = await walrus.writeBlob({ blob: bytes, deletable: true, epochs: STORAGE.mainnet.epochs, signer } as any);
  return { blobId: String(r.blobId), blobObjectId: String(r.blobObject.id), publisher: UPLOAD_RELAY, size: bytes.length };
}

/** Testnet: the first healthy public publisher (failover across operators). */
async function uploadTestnet(owner: string, bytes: Uint8Array, shuffle = true): Promise<StoredBlob> {
  const list = [...PUBLISHERS];
  if (shuffle) {
    // keep the first two as preferred, shuffle the rest for load spreading
    const tail = list.splice(2).sort(() => Math.random() - 0.5);
    list.push(...tail);
  }
  let lastErr: unknown;
  for (const publisherUrl of list) {
    try {
      const w = HttpPublisherWriteAdapter.fromConfig({ publisherUrl, ownerAddress: owner as any });
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 25000);
      const r: any = await w.uploadBlob(bytes, { epochs: STORAGE_EPOCHS, deletable: true, signal: ctrl.signal } as any);
      clearTimeout(t);
      return { blobId: String(r.blobId), blobObjectId: String(r.blobObjectId), publisher: publisherUrl, size: bytes.length };
    } catch (e) {
      lastErr = e;
    }
  }
  throw new Error("All Walrus publishers failed: " + describe(lastErr));
}

export async function anchorNewEntry(env: MorseEnv, name: string, blobObjectId: string, contentType: string, net: SuiNet = "testnet") {
  const { config, adapter } = morse(env, net);
  const p = publicationFor(env, net);
  const r = await addEntry(adapter, config, {
    publicationId: toPublicationId(p.publicationId),
    publisherCapId: toPublisherCapId(p.publisherCapId),
    collectionName: "invoices",
    name,
    blobObjectId: blobObjectId as any,
    contentType,
  });
  return { entryId: r.entryId, revisionId: r.revisionId, digest: r.digest };
}

export async function anchorRevision(env: MorseEnv, entryId: number, blobObjectId: string, contentType: string, net: SuiNet = "testnet") {
  const { config, adapter } = morse(env, net);
  const p = publicationFor(env, net);
  const r = await publishDirect(adapter, config, {
    publicationId: toPublicationId(p.publicationId),
    publisherCapId: toPublisherCapId(p.publisherCapId),
    collectionName: "invoices",
    entryId,
    blobObjectId: blobObjectId as any,
    contentType,
  });
  return { revisionId: r.revisionId, digest: r.digest };
}

export async function readEntry(env: MorseEnv, entryId: number, net: SuiNet = "testnet") {
  const { reader } = morse(env, net);
  return reader.getEntry(toPublicationId(publicationFor(env, net).publicationId), "invoices", entryId);
}

export async function setupPublication(env: MorseEnv, net: SuiNet = "testnet") {
  const { config, adapter } = morse(env, net);
  const pub = await createPublication(adapter, config, { name: "Vellum Ledger", slug: `vellum-ledger-${Date.now()}` });
  await createCollection(adapter, config, {
    publicationId: pub.publicationId,
    publisherCapId: pub.publisherCapId,
    name: "invoices",
    storageMode: "blob" as any,
  });
  return pub;
}

export function describe(e: unknown): string {
  try {
    const f = formatUserMessage(e as any);
    return `${f.title}: ${f.description}`;
  } catch {
    return e instanceof Error ? e.message : String(e);
  }
}
