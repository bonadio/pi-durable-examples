// 04: Document watches
// Run from the project root: npm run example -- 04-watches.ts
//
// A watch starts with the current committed value. Later callbacks receive
// changes. A slow callback does not overlap with the next callback.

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
    fork: "asOf",
    initial: () => ({ text: "" }),
    checkpointWhen: () => false,
});

try {
    const conversation = await harness.root(context);
    await conversation.commit(async (tx) => {
        const notes = await tx.doc(Notes, conversation.id);
        notes.text = "first";
    }, context);

    const watch = await harness.watchDoc(Notes, conversation.id, context);
    if (watch === undefined) {
        throw new Error("Create Notes before watching it.");
    }
    console.log("Initial value:", watch.value);

    // Each object has a promise to await and a resolve() function to release it.
    // These gates simulate a slow UI without relying on timing delays.
    const firstCallbackStarted = Promise.withResolvers<void>();
    const releaseFirstCallback = Promise.withResolvers<void>();
    const lastValueReceived = Promise.withResolvers<void>();
    let callbackCount = 0;
    watch.start(async (change) => {
        if (change.kind !== "value") {
            return;
        }
        callbackCount += 1;
        console.log("Committed value:", change.value);
        console.log("Operations since the last value:", JSON.stringify(change.ops));
        if (callbackCount === 1) {
            firstCallbackStarted.resolve();
            await releaseFirstCallback.promise;
        }
        if (change.value?.text === "observed asynchronously, folded!") {
            lastValueReceived.resolve();
        }
    });

    try {
        await conversation.commit(async (tx) => {
            const notes = await tx.doc(Notes, conversation.id);
            notes.text = "observed";
        }, context);
        await firstCallbackStarted.promise;

        // These commits happen while the callback is busy. The next callback
        // gets their combined changes and the newest value.
        for (const suffix of [" asynchronously", ", folded", "!"]) {
            await conversation.commit(async (tx) => {
                const notes = await tx.doc(Notes, conversation.id);
                notes.text += suffix;
            }, context);
        }
        releaseFirstCallback.resolve();
        await lastValueReceived.promise;
        console.log("Listener calls:", callbackCount);
    } finally {
        releaseFirstCallback.resolve();
        await watch.stop();
    }
} finally {
    await harness.close(context);
}
