// 29: Tool overrides and wrappers
//
// Replace bash for conversations that select a virtual environment extension.
// Time whichever bash implementation the conversation actually uses.
// Run from the project root: npm run example -- 29-tool-override.ts
// This file is standalone: all model, extension, and harness setup is here.

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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
import {
    type Conversation,
    createRegistry,
    defineExtension,
    Harness,
    MemoryStorage,
    ToolResultEntry,
    wrapTool,
} from "@earendil-works/pi-durable";
import { CodingTools, createBashTool } from "@earendil-works/pi-durable/tools";

// Every asynchronous pi-durable call receives a cancellation context.
// BACKGROUND_CONTEXT never cancels; tool and task callbacks get their own context.
const context = BACKGROUND_CONTEXT;

// Product code
// A bash with the same name: where selected after CodingTools, it replaces CodingTools' bash in place.
const Venv = defineExtension({
    name: "venv",
    tools: [createBashTool({ commandPrefix: "source .venv/bin/activate" })],
});

// Wraps the bash that won, whichever it is. Wrappers never capture a base tool, so reloading either bash keeps it.
const timings: number[] = [];
const Timing = defineExtension({
    name: "timing",
    wraps: [
        wrapTool(createBashTool(), (bash) => ({
            ...bash,
            execute: async (args, api, callContext) => {
                const start = Date.now();
                try {
                    return await bash.execute(args, api, callContext);
                } finally {
                    timings.push(Date.now() - start);
                }
            },
        })),
    ],
});

// Set up the application
const project = await mkdtemp(join(tmpdir(), "pi-durable-venv-"));
await mkdir(join(project, ".venv/bin"), { recursive: true });
await writeFile(join(project, ".venv/bin/activate"), `export VIRTUAL_ENV="${project}/.venv"\n`);

// A faux provider returns the responses listed below, in order.
// It runs the real harness and tools without contacting an LLM service.
const faux = fauxProvider();
const models = createModels();
models.setProvider(faux.provider);
const probe = () =>
    fauxAssistantMessage(fauxToolCall("bash", { command: "echo venv: $VIRTUAL_ENV" }), {
        stopReason: "toolUse",
    });
faux.setResponses([probe(), fauxAssistantMessage("Done."), probe(), fauxAssistantMessage("Done.")]);
const registry = createRegistry();
registry.install(CodingTools);
registry.install(Timing);
registry.install(Venv);
const harness = await Harness.open(
    // MemoryStorage is temporary. Use SQLite or JSONL when state must survive a restart.
    new MemoryStorage(),
    {
        models,
        registry,
        // Venv is installed but not selected by default.
        settings: { extensions: [CodingTools, Timing] },
        env: () => new NodeExecutionEnv({ cwd: project }),
    },
    context,
);
const model = { provider: "faux", modelId: "faux-1" };
const conversationRoot = await harness.root(context, { agent: { model } });
const python = await harness.createConversation(
    { ownership: { kind: "ownerless" }, agent: { model, extensions: { add: [Venv] } } },
    context,
);
async function probeBash(conversation: Conversation): Promise<string> {
    const submission = await conversation.submit(
        { type: "input", content: "Which venv?" },
        context,
    );
    await submission.wait(context);
    const page = await conversation.entries({}, 10, undefined, context);
    const result = page.items.find((entry) => ToolResultEntry.is(entry))?.model?.[0];
    if (result?.role !== "toolResult") {
        throw new Error("Expected result to contain a toolResult message.");
    }
    return result.content.map((part) => (part.type === "text" ? part.text.trim() : "")).join("");
}
console.log("plain conversation:", await probeBash(conversationRoot));
console.log("python conversation:", (await probeBash(python)).replace(project, "<project>"));
console.log("timed bash calls:", timings.length);
await harness.close(context);
await rm(project, { recursive: true, force: true });
