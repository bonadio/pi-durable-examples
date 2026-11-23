// 28: A directory per conversation
//
// Store each conversation directory in an application document.
// Build the execution environment from that document on every use.
// Run from the project root: npm run example -- 28-sandbox-per-conversation.ts
// This file is standalone: all model, extension, and harness setup is here.

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import {
    fauxAssistantMessage,
    fauxProvider,
    fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { createRegistry, defineDoc, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { CodingTools } from "@earendil-works/pi-durable/tools";

// Every asynchronous pi-durable call receives a cancellation context.
// BACKGROUND_CONTEXT never cancels; tool and task callbacks get their own context.
const context = BACKGROUND_CONTEXT;

// Which sandbox a conversation runs in. `fork: "initial"`: a fork gets no sandbox until the app assigns one.
const Sandbox = defineDoc<{
    path?: string;
}>({
    // Keep document edits as deltas. This controls storage snapshots, not whether edits are saved.
    checkpointWhen: () => false,
    kind: "app.sandbox",
    version: 1,
    scope: "conversation",
    history: "latest",
    fork: "initial",
    initial: () => ({}),
});

// A faux provider returns the responses listed below, in order.
// It runs the real harness and tools without contacting an LLM service.
const faux = fauxProvider();
const models = createModels();
models.setProvider(faux.provider);
const note = (text: string) =>
    fauxAssistantMessage(fauxToolCall("write", { path: "note.txt", content: text }), {
        stopReason: "toolUse",
    });
faux.setResponses([
    note("from alice"),
    fauxAssistantMessage("Saved."),
    note("from bob"),
    fauxAssistantMessage("Saved."),
]);
const registry = createRegistry();
registry.install(CodingTools);
const harness = await Harness.open(
    // MemoryStorage is temporary. Use SQLite or JSONL when state must survive a restart.
    new MemoryStorage(),
    {
        models,
        registry,
        // Committed reads only; a conversation without a sandbox gets no environment, so its tools fail cleanly.
        env: async ({ conversationId, read }, envContext) => {
            const sandbox = await read.snapshot(Sandbox, conversationId, envContext);
            return sandbox?.path === undefined
                ? undefined
                : new NodeExecutionEnv({ cwd: sandbox.path });
        },
    },
    context,
);

// Each user's conversation gets a fresh sandbox in the creating commit.
const model = { provider: "faux", modelId: "faux-1" };
async function conversationFor(user: string) {
    const path = await mkdtemp(join(tmpdir(), `pi-durable-sandbox-${user}-`));
    const conversation = await harness.createConversation(
        {
            ownership: { kind: "ownerless" },
            agent: { model },
            init: async (tx, id) => {
                const sandbox2 = await tx.doc(Sandbox, id);
                sandbox2.path = path;
            },
        },
        context,
    );
    return { conversation, path };
}
const alice = await conversationFor("alice");
const bob = await conversationFor("bob");
const submission = await alice.conversation.submit(
    { type: "input", content: "Leave a note." },
    context,
);
await submission.wait(context);
const submission2 = await bob.conversation.submit(
    { type: "input", content: "Leave a note." },
    context,
);
await submission2.wait(context);
console.log("alice's sandbox:", await readFile(join(alice.path, "note.txt"), "utf8"));
console.log("bob's sandbox:", await readFile(join(bob.path, "note.txt"), "utf8"));
await harness.close(context);
await rm(alice.path, { recursive: true, force: true });
await rm(bob.path, { recursive: true, force: true });
