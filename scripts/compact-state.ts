import {StateStore} from "../src/state/store.js";

const store = new StateStore(process.cwd());
const cleaned = await store.cleanup();
const compacted = await store.compactSnapshots();
const mb = (bytes: number): string => `${Math.round((bytes / 1024 / 1024) * 10) / 10} MB`;
console.log(`removed ${cleaned.removed} stale files (${mb(cleaned.freedBytes)})`);
console.log(`compacted ${compacted.rewritten} files (${mb(compacted.freedBytes)})`);
