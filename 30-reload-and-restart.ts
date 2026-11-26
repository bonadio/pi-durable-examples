// 30: Reload and restart
//
// Reload tool code while an invocation is still running.
// Reopen SQLite and resolve saved extension names against a new registry.
// Run from the project root: npm run example -- 30-reload-and-restart.ts
// This file is standalone: all model, extension, and harness setup is here.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import {
    fauxAssistantMessage,
    fauxProvider,
    fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { obj } from "@earendil-works/pi-schema";
import {
    createRegistry,
    defineExtension,
    defineTool,
    Harness,
    ToolResultEntry,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

// Every asynchronous pi-durable call receives a cancellation context.
// BACKGROUND_CONTEXT never cancels; tool and task callbacks get their own context.
const context = BACKGROUND_CONTEXT;

// Stand-in for code loaded from disk: each call builds the extension as the file currently reads.
let started = (): void => {};
let gate = Promise.resolve();
function loadVersioned(version: string) {
    return defineExtension({
        name: "versioned",
        tools: [
            defineTool({
                name: "version",
                description: "Report the tool's code version",
                // The schema describes and validates the arguments the model must supply.
                parameters: obj({}),
                execute: async () => {
                    started();
                    await gate;
                    return { output: [{ type: "text", text: version }] };
                },
            }),
        ],
    });
}

// A faux provider returns the responses listed below, in order.
// It runs the real harness and tools without contacting an LLM service.
const faux = fauxProvider();
const models = createModels();
models.setProvider(faux.provider);
const callVersion = () =>
    fauxAssistantMessage(fauxToolCall("version", {}), { stopReason: "toolUse" });
faux.setResponses([
    callVersion(),
    fauxAssistantMessage("Done."),
    callVersion(),
    fauxAssistantMessage("Done."),
]);
const directory = await mkdtemp(join(tmpdir(), "pi-durable-reload-"));
const open = async (registry: ReturnType<typeof createRegistry>) =>
    Harness.open(
        await openNodeSqliteStorage(join(directory, "agent.sqlite")),
        { models, registry },
        context,
    );

// First process.
let registry = createRegistry();
registry.install(loadVersioned("v1"));
let harness = await open(registry);
let conversation = await harness.root(context, {
    // Selected by name. The name is what is stored, never the code.
    agent: { model: { provider: "faux", modelId: "faux-1" }, extensions: [loadVersioned("v1")] },
});
const lastResult = async () => {
    const page = await conversation.entries({}, 10, undefined, context);
    const result = page.items.find((entry) => ToolResultEntry.is(entry))?.model?.[0];
    if (result?.role !== "toolResult") {
        throw new Error("Expected result to contain a toolResult message.");
    }
    return result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
};

// The file changes while a call runs: the running call finishes on v1, the next call uses v2.
let release = (): void => {};
gate = new Promise((resolve) => {
    release = resolve;
});
const running = new Promise<void>((resolve) => {
    started = resolve;
});
const submission = await conversation.submit({ type: "input", content: "Which version?" }, context);
await running;
registry.install(loadVersioned("v2"));
release();
await submission.wait(context);
console.log("call running during the reload:", await lastResult());
const submission2 = await conversation.submit({ type: "input", content: "And now?" }, context);
await submission2.wait(context);
console.log("next call:", await lastResult());
await harness.close(context);

// Second process: the conversation still selects "versioned", but this process has not installed it yet.
registry = createRegistry();
harness = await open(registry);
conversation = await harness.root(context);
const tools = async () => (await conversation.agent(context)).tools.map((tool) => tool.name);
console.log("after restart, before install:", await tools());
registry.install(loadVersioned("v3"));
console.log("after install:", await tools());
await harness.close(context);
await rm(directory, { recursive: true, force: true });
