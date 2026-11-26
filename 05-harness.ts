// 05: The harness
//
// Install an extension in a registry before opening the harness.
// Initialize the root once and inspect the agent choices saved with it.
// Run from the project root: npm run example -- 05-harness.ts
// This file is standalone: all model, extension, and harness setup is here.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { obj, str } from "@earendil-works/pi-schema";
import {
    AgentDoc,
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

// A Harness opens storage and runs conversations and durable tasks. Extension
// code (tools, prompt sections, hooks, tasks) comes in named extensions
// installed in a registry the application owns. Nothing in the registry is
// saved; it is this process's code.
const read = defineTool({
    name: "read",
    description: "Read a file",
    // The schema describes and validates the arguments the model must supply.
    parameters: obj({ path: str() }),
    execute: async (args) => ({ output: [{ type: "text", text: `contents of ${args.path}` }] }),
});
const Files = defineExtension({ name: "files", tools: [read] });
const registry = createRegistry();
registry.install(Files);

// `models` is pi-ai's model access; generation calls models through it.
const harness = await Harness.open(
    new MemoryStorage(),
    { models: createModels(), registry },
    context,
);
const Notes = defineDoc<{
    text: string;
}>({
    // Keep document edits as deltas. This controls storage snapshots, not whether edits are saved.
    checkpointWhen: () => false,
    kind: "example.notes",
    version: 1,
    scope: "conversation",
    history: "rewindable",
    fork: "asOf",
    initial: () => ({ text: "" }),
});

// The root conversation always has ID 1. The first root() call creates it,
// its built-in documents, the `agent` choices, and whatever `init` writes, all
// in one commit. Later calls, including after a restart, return it and ignore
// both options.
const conversation = await harness.root(context, {
    agent: { thinkingLevel: "low" },
    init: async (tx, rootId) => {
        const notes = await tx.doc(Notes, rootId);
        notes.text = "root notes";
    },
});
console.log("root:", conversation.id, await harness.snapshot(Notes, conversation.id, context));

// The stored choices are names; agent() resolves them against the registry.
console.log("stored agent:", await harness.snapshot(AgentDoc, conversation.id, context));
const agent = await conversation.agent(context);
console.log(
    "resolved:",
    agent.thinkingLevel,
    agent.extensions.map((extension) => extension.name),
    agent.tools.map((tool) => tool.name),
);
await harness.close(context);
