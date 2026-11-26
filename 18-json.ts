// 18: JSON output
//
// Watch a conversation before starting a run.
// Print either committed operations or the newest entries and live state as JSON lines.
// Run from the project root: npm run example -- 18-json.ts
// This file is standalone: all model, extension, and harness setup is here.

import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import {
    fauxAssistantMessage,
    fauxProvider,
    fauxText,
    fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import {
    createRegistry,
    defineExtension,
    Harness,
    MemoryStorage,
    type Storage,
    section,
} from "@earendil-works/pi-durable";
import { openNodeJsonlStorage } from "@earendil-works/pi-durable/storage/jsonl/node";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createBashTool, createReadTool } from "@earendil-works/pi-durable/tools";

// Every asynchronous pi-durable call receives a cancellation context.
// BACKGROUND_CONTEXT never cancels; tool and task callbacks get their own context.
const context = BACKGROUND_CONTEXT;
const args = process.argv.slice(2);
const mode = args.includes("--state") ? "state" : "ops";
const storageIndex = args.indexOf("--storage");
const storageKind = storageIndex < 0 ? "sqlite" : args[storageIndex + 1];
const prompt =
    args.find(
        (arg, index) => !arg.startsWith("--") && (storageIndex < 0 || index !== storageIndex + 1),
    ) ?? "What is in this directory?";
let storage: Storage;
let location: string | undefined;
if (storageKind === "sqlite") {
    location = join(tmpdir(), `pi-durable-json-${Date.now()}.sqlite`);
    storage = await openNodeSqliteStorage(location);
} else if (storageKind === "jsonl") {
    location = await mkdtemp(join(tmpdir(), "pi-durable-json-"));
    storage = await openNodeJsonlStorage(location, context);
} else if (storageKind === "memory") {
    storage = new MemoryStorage();
} else {
    throw new Error(`Unknown --storage ${storageKind}; use sqlite, jsonl, or memory`);
}
const print = (value: unknown): void => void process.stdout.write(`${JSON.stringify(value)}\n`);
const models = createModels();
let model = { provider: "openai", modelId: "gpt-6-sol" };
if (process.env.PI_DURABLE_USE_OPENAI === "1") {
    models.setProvider(openaiProvider());
} else {
    // A faux provider returns the responses listed below, in order.
    // It runs the real harness and tools without contacting an LLM service.
    const faux = fauxProvider({ tokensPerSecond: 200 });
    models.setProvider(faux.provider);
    model = { provider: "faux", modelId: "faux-1" };
    faux.setResponses([
        fauxAssistantMessage([fauxToolCall("bash", { command: "ls" }, { id: "call-1" })], {
            stopReason: "toolUse",
        }),
        fauxAssistantMessage([
            fauxText("This directory holds the durable package sources, tests, and docs."),
        ]),
    ]);
}
const registry = createRegistry();
registry.install(
    defineExtension({
        name: "coding",
        tools: [createReadTool(), createBashTool()],
        sections: [
            section("preamble", () => "You are a concise coding assistant.", { tag: false }),
        ],
    }),
);
const env = new NodeExecutionEnv({ cwd: process.cwd() });
const harness = await Harness.open(storage, { models, registry, env: () => env }, context);
const conversation = await harness.root(context, { agent: { model } });

// Attach before submitting, so the watch covers the whole run.
const watch = await conversation.watch(context);
if (mode === "ops") {
    print({ view: watch.value });
    watch.start(async (call) => {
        if (call.kind === "value") {
            print({ ops: call.ops });
        }
    });
} else {
    let newest = watch.value.entries.at(-1)?.id ?? 0;
    print({ entries: watch.value.entries, live: watch.value.docs["pi.live"] });
    watch.start(async (call) => {
        if (call.kind !== "value") {
            return;
        }
        const { value } = call;
        const entries = value.entries.filter((entry) => entry.id > newest);
        newest = value.entries.at(-1)?.id ?? newest;
        print({ ...(entries.length === 0 ? {} : { entries }), live: value.docs["pi.live"] });
    });
}
const submission = await conversation.submit({ type: "input", content: prompt }, context);
await submission.wait(context);
await harness.waitForIdle(context);

// Let the last batch reach the listener before stopping.
await new Promise((resolve) => setTimeout(resolve, 0));
await watch.stop();
await harness.close(context);
if (location !== undefined) {
    console.error(`${storageKind} storage: ${location}`);
}
