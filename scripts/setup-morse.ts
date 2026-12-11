// One-time: create Vellum's Morse publication + "invoices" collection.
// Usage: bun scripts/setup-morse.ts [testnet|mainnet]   (mainnet needs SUI for gas in the signer)
import { setupPublication } from "../src/server/morse";
const net = (process.argv[2] === "mainnet" ? "mainnet" : "testnet") as "testnet" | "mainnet";
const s = await Bun.file(".secrets.json").json();
const pub = await setupPublication({ SUI_PRIVATE_KEY: s.suiKey }, net);
console.log(JSON.stringify({ network: net, publicationId: pub.publicationId, publisherCapId: pub.publisherCapId, ownerCapId: (pub as any).ownerCapId }, null, 2));
