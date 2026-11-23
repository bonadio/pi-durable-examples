// 35: Sharing an application store
// Run from the project root: npm run example -- 35-durable-on-the-store.ts
//
// StoreStorage adapts a Chord store for pi-durable. The application owns the
// store and closes it after the harness. We use an ordinary document for app
// state so the storage relationship is visible without an object-host framework.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore, sqliteBackend } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { openNodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, defineDoc, Harness } from "@earendil-works/pi-durable";
import { StoreStorage } from "@earendil-works/pi-durable/storage/store";
const context = BACKGROUND_CONTEXT;
const directory = await mkdtemp(join(tmpdir(), "pi-durable-store-"));
const databasePath = join(directory, "agent.sqlite");
const models = createModels();
const registry = createRegistry();
const Notes = defineDoc<{
    items: string[];
}>({
    kind: "app.notes",
    version: 1,
    scope: "conversation",
    history: "latest",
    fork: "initial",
    initial: () => ({ items: [] }),
    checkpointWhen: () => false,
});
try {
    const database = await openNodeSqliteDatabase(databasePath);
    const store = await openStore(sqliteBackend(database), context);
    try {
        // An owner name keeps these records separate from other users of the store.
        // Only one open storage adapter can claim this owner name at a time.
        const storage = await StoreStorage.open(store, "example.chat", context);
        const harness = await Harness.open(storage, { models, registry }, context);
        try {
            const conversation = await harness.root(context);
            const before = store.lastSeq;
            await conversation.commit(async (tx) => {
                const notes = await tx.doc(Notes, conversation.id);
                notes.items.push("hello");
                await tx.appendEntry(conversation.id, { kind: "app.note-added", data: "hello" });
            }, context);
            console.log("Store commits for the entry and note:", store.lastSeq - before);
            // One export includes the transcript and documents. In a larger app,
            // this same export also includes the other owners using the store.
            const counts = new Map<string, number>();
            for await (const part of store.export(context)) {
                counts.set(part.kind, (counts.get(part.kind) ?? 0) + 1);
            }
            console.log("Archive parts:", Object.fromEntries(counts));
        } finally {
            await harness.close(context); // Releases the adapter's claims; leaves the store open.
        }
    } finally {
        await store.close(context); // The application owns this resource.
    }
    const reopenedDatabase = await openNodeSqliteDatabase(databasePath);
    const reopenedStore = await openStore(sqliteBackend(reopenedDatabase), context);
    try {
        const reopenedStorage = await StoreStorage.open(reopenedStore, "example.chat", context);
        const reopenedHarness = await Harness.open(reopenedStorage, { models, registry }, context);
        try {
            const conversation = await reopenedHarness.root(context);
            const entries = await conversation.entries({}, 10, undefined, context);
            console.log(
                "Entries after reopening:",
                entries.items.map((entry) => entry.kind),
            );
            console.log(
                "Notes after reopening:",
                await reopenedHarness.snapshot(Notes, conversation.id, context),
            );
        } finally {
            await reopenedHarness.close(context);
        }
    } finally {
        await reopenedStore.close(context);
    }
} finally {
    await rm(directory, { recursive: true, force: true });
}
