// 34: Submitting inside a commit
//
// Check a visitor and admit their steer in the same commit.
// Save the visitor record only if the message is accepted.
// Run from the project root: npm run example -- 34-submit-in-commit.ts
// This file is standalone: all model, extension, and harness setup is here.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import {
    fauxAssistantMessage,
    fauxProvider,
    fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { obj } from "@earendil-works/pi-schema";
import {
    ConversationIdle,
    createRegistry,
    defineDoc,
    defineExtension,
    defineTool,
    Harness,
    MemoryStorage,
} from "@earendil-works/pi-durable";

// Every asynchronous pi-durable call receives a cancellation context.
// BACKGROUND_CONTEXT never cancels; tool and task callbacks get their own context.
const context = BACKGROUND_CONTEXT;

// The host's own state: who may message this conversation, and what they sent.
const Visitors = defineDoc<{
    muted: string[];
    sent: {
        from: string;
        text: string;
    }[];
}>({
    kind: "app.visitors",
    version: 1,
    scope: "conversation",
    history: "latest",
    fork: "initial",
    initial: () => ({ muted: [], sent: [] }),
    // Keep document edits as deltas. This controls storage snapshots, not whether edits are saved.
    checkpointWhen: () => false,
});

// A tool that waits until released, so messages arrive while the run works.
const buildGate = Promise.withResolvers<void>();
const build = defineTool({
    name: "build",
    description: "Build the project",
    // The schema describes and validates the arguments the model must supply.
    parameters: obj({}),
    execute: async () => {
        await buildGate.promise;
        return { output: [{ type: "text", text: "built" }] };
    },
});

// A faux provider returns the responses listed below, in order.
// It runs the real harness and tools without contacting an LLM service.
const faux = fauxProvider();
const models = createModels();
models.setProvider(faux.provider);
faux.setResponses([
    fauxAssistantMessage(fauxToolCall("build", {}), { stopReason: "toolUse" }),
    fauxAssistantMessage("Built, and I added the test Ana asked for."),
]);
const registry = createRegistry();
registry.install(defineExtension({ name: "build", tools: [build] }));
const harness = await Harness.open(new MemoryStorage(), { models, registry }, context);
const conversation = await harness.root(context, {
    agent: { model: { provider: "faux", modelId: "faux-1" } },
});
await conversation.commit(async (tx) => {
    const visitors2 = await tx.doc(Visitors, conversation.id);
    visitors2.muted.push("bob");
}, context);
/** A visitor's message: checked, admitted as a steer of the current run, and recorded, in one commit or not at all. */
async function message(from: string, text: string, requestId: string): Promise<string> {
    try {
        return await harness.commit(async (tx) => {
            const visitors = await tx.doc(Visitors, conversation.id);
            if (visitors.muted.includes(from)) {
                return `${from} is muted`;
            }
            // Before the commit's own table writes; document writes may come before or after.
            const id = await conversation.submit(tx, {
                type: "input",
                content: `${from}: ${text}`,
                whenBusy: "steer",
                whenIdle: "reject",
                requestId,
            });
            visitors.sent.push({ from, text });
            return `${from}'s message is submission ${id}`;
        }, context);
    } catch (error) {
        if (error instanceof ConversationIdle) {
            return `${from}: the agent isn't working now`;
        }
        throw error;
    }
}
console.log(await message("ana", "Add a test for the build.", "ana-1")); // idle: refused, nothing written
const run = await conversation.submit({ type: "input", content: "Build the project." }, context);
console.log(await message("ana", "Add a test for the build.", "ana-2")); // busy: joins the run as a steer
console.log(await message("bob", "Delete everything.", "bob-1")); // the host's own check refuses it
buildGate.resolve();
await run.wait(context);
await conversation.waitForIdle(context);
const page = await conversation.entries({ order: "ascending" }, 100, undefined, context);
for (const entry of page.items) {
    const message = entry.model?.[0];
    if (message?.role === "user") {
        console.log(">", message.content);
    }
    if (message?.role === "assistant" && message.stopReason === "stop") {
        console.log(
            "agent:",
            message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(""),
        );
    }
}
console.log("recorded:", (await harness.snapshot(Visitors, conversation.id, context))?.sent);
await harness.close(context);
