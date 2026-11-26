// 01: Documents
// Run from the project root: npm run example -- 01-documents.ts
//
// A document is typed JSON state stored next to a conversation's transcript.
// An entry and a document change in the same commit are saved together.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, defineDoc, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import {
    openNodeSqliteStorage,
} from "@earendil-works/pi-durable/storage/sqlite/node";

const context = BACKGROUND_CONTEXT;
const models = createModels(); // No provider is needed: this example makes no model requests.
const registry = createRegistry();
const harness = await Harness.open(
    // new MemoryStorage(),  
    await openNodeSqliteStorage("./data/01-documents.db"),
    { models, registry }, 
    context
);

const Notes = defineDoc<{ text: string }>({
    kind: "example.notes", // The stable name used to find this document in storage.
    version: 1, // Increase this when changing the stored format and adding a migration.
    scope: "conversation", // Each conversation has its own Notes document.
    history: "rewindable", // Keep old values available for historical reads.
    fork: "asOf", // A fork gets the value saved at its branching entry.
    initial: () => ({ text: "" }),
    // Store edits as deltas. Returning false does not disable saving the edits.
    checkpointWhen: () => false,
});

try {
    const conversation = await harness.root(context);
    const firstEntry = await conversation.commit(async (tx) => {
        const entry = await tx.appendEntry(conversation.id, { kind: "app.note", data: "hello" });
        // tx.doc() creates the document on first use and gives us an editable value.
        const notes = await tx.doc(Notes, conversation.id);
        notes.text = "after hello";
        return entry;
    }, context);
    console.log("firstEntry", JSON.stringify(firstEntry, null, 2));

    const secondEntry = await conversation.commit(async (tx) => {
        const entry = await tx.appendEntry(conversation.id, { kind: "app.note", data: "goodbye" });
        const notes = await tx.doc(Notes, conversation.id);
        notes.text = "after goodbye";
        return entry;
    }, context);
    console.log("secondEntry", JSON.stringify(secondEntry, null, 2));
    // snapshot() returns the newest committed value. snapshotAsOf() reads the
    // value from the commit that saved the specified transcript entry.
    const latestNotes = await harness.snapshot(Notes, conversation.id, context);
    const firstNotes = await harness.snapshotAsOf(Notes, conversation.id, firstEntry.id, context);
    const secondNotes = await harness.snapshotAsOf(Notes, conversation.id, secondEntry.id, context);
    console.log("Latest:", latestNotes);
    console.log("At hello:", firstNotes);
    console.log("At goodbye:", secondNotes);
} finally {
    await harness.close(context);
}
