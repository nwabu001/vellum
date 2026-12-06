// Morse (Walrus storage kit on Sui) integration for Vellum.
// Content bytes go to Walrus through a publisher (operator-paid WAL); the Sui
// transaction that records the entry/revision in the Morse publication is
// signed by Vellum's storage signer.
import { SuiGrpcClient } from "@mysten/sui/grpc";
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
export const AGGREGATOR = "https://aggregator.walrus-testnet.walrus.space";
export const STORAGE_EPOCHS = 50;

export interface MorseEnv {
  SUI_PRIVATE_KEY: string;
  MORSE_PUBLICATION_ID?: string;
  MORSE_PUBLISHER_CAP_ID?: string;
}

export function morse(env: MorseEnv) {
  const config = morseConfig({ network: "testnet" });
  const client = new SuiGrpcClient({ network: "testnet", baseUrl: config.rpcUrl });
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

/** Upload bytes to Walrus via the first healthy publisher (failover across operators). */
export async function uploadBlob(owner: string, bytes: Uint8Array, shuffle = true): Promise<StoredBlob> {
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
      const r: any = await w.uploadBlob(bytes, { epochs: STORAGE_EPOCHS, deletable: false, signal: ctrl.signal } as any);
      clearTimeout(t);
      return { blobId: String(r.blobId), blobObjectId: String(r.blobObjectId), publisher: publisherUrl, size: bytes.length };
    } catch (e) {
      lastErr = e;
    }
  }
  throw new Error("All Walrus publishers failed: " + describe(lastErr));
}

export async function anchorNewEntry(env: MorseEnv, name: string, blobObjectId: string, contentType: string) {
  const { config, adapter } = morse(env);
  const r = await addEntry(adapter, config, {
    publicationId: toPublicationId(env.MORSE_PUBLICATION_ID!),
    publisherCapId: toPublisherCapId(env.MORSE_PUBLISHER_CAP_ID!),
    collectionName: "invoices",
    name,
    blobObjectId: blobObjectId as any,
    contentType,
  });
  return { entryId: r.entryId, revisionId: r.revisionId, digest: r.digest };
}

export async function anchorRevision(env: MorseEnv, entryId: number, blobObjectId: string, contentType: string) {
  const { config, adapter } = morse(env);
  const r = await publishDirect(adapter, config, {
    publicationId: toPublicationId(env.MORSE_PUBLICATION_ID!),
    publisherCapId: toPublisherCapId(env.MORSE_PUBLISHER_CAP_ID!),
    collectionName: "invoices",
    entryId,
    blobObjectId: blobObjectId as any,
    contentType,
  });
  return { revisionId: r.revisionId, digest: r.digest };
}

export async function readEntry(env: MorseEnv, entryId: number) {
  const { reader } = morse(env);
  return reader.getEntry(toPublicationId(env.MORSE_PUBLICATION_ID!), "invoices", entryId);
}

export async function setupPublication(env: MorseEnv) {
  const { config, adapter } = morse(env);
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
