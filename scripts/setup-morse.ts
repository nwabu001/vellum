// One-time: create Vellum's Morse publication + "invoices" collection on Sui testnet.
import { setupPublication } from "../src/server/morse";
const s = await Bun.file(".secrets.json").json();
const pub = await setupPublication({ SUI_PRIVATE_KEY: s.suiKey });
console.log(JSON.stringify({ publicationId: pub.publicationId, publisherCapId: pub.publisherCapId, ownerCapId: (pub as any).ownerCapId }, null, 2));
