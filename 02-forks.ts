// 02: Forks
// Run from the project root: npm run example -- 02-forks.ts
//
// A fork is a new conversation that inherits history through one chosen entry.
// Documents decide independently which value a fork inherits.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, defineDoc, Harness, MemoryStorage } from "@earendil-works/pi-durable";

const context = BACKGROUND_CONTEXT;
const models = createModels();
const registry = createRegistry();
const harness = await Harness.open(new MemoryStorage(), { models, registry }, context);

const Notes = defineDoc<{ text: string }>({
    kind: "example.notes",
    version: 1,
    scope: "conversation",
    history: "rewindable",
    fork: "asOf", // Use the value at the fork entry, even if the parent has changed since.
    initial: () => ({ text: "" }),
    checkpointWhen: () => false, // Save deltas without extra full document snapshots.
});

try {
    const conversationRoot = await harness.root(context);
    const hello = await conversationRoot.commit(async (tx) => {
        const entry = await tx.appendEntry(conversationRoot.id, {
            kind: "app.note",
            data: "hello",
        });
        const notes = await tx.doc(Notes, conversationRoot.id);
        notes.text = "after hello";
        return entry;
    }, context);

    await conversationRoot.commit(async (tx) => {
        await tx.appendEntry(conversationRoot.id, { kind: "app.note", data: "goodbye" });
        const notes = await tx.doc(Notes, conversationRoot.id);
        notes.text = "after goodbye";
    }, context);

    // Use the conversation handle to fork, just as in the article.
    // Ownerless means no task owns this conversation or aborts it automatically.
    const branch = await conversationRoot.fork(
        hello.id,
        { ownership: { kind: "ownerless" } },
        context,
    );
    const history = await branch.entries({ order: "ascending" }, 20, undefined, context);
    console.log(
        "Branch history:",
        history.items.map((entry) => entry.data),
    );
    console.log("Branch notes:", await harness.snapshot(Notes, branch.id, context));

    await branch.commit(async (tx) => {
        const notes = await tx.doc(Notes, branch.id);
        notes.text = "changed only in the branch";
    }, context);

    console.log("Branch after editing:", await harness.snapshot(Notes, branch.id, context));
    console.log(
        "Parent after editing:",
        await harness.snapshot(Notes, conversationRoot.id, context),
    );
} finally {
    await harness.close(context);
}
