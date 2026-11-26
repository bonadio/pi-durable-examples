// 17: Print one answer
//
// Submit a prompt supplied on the command line.
// Print the saved answer once the submission has settled.
// Run from the project root: npm run example -- 17-print.ts
// This file is standalone: all model, extension, and harness setup is here.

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
    AssistantEntry,
    createRegistry,
    defineExtension,
    Harness,
    MemoryStorage,
    section,
} from "@earendil-works/pi-durable";
import { createBashTool, createReadTool } from "@earendil-works/pi-durable/tools";

// Every asynchronous pi-durable call receives a cancellation context.
// BACKGROUND_CONTEXT never cancels; tool and task callbacks get their own context.
const context = BACKGROUND_CONTEXT;
const prompt = process.argv[2] ?? "What is in this directory?";
const models = createModels();
let model = { provider: "openai", modelId: "gpt-6-sol" };
if (process.env.PI_DURABLE_USE_OPENAI === "1") {
    models.setProvider(openaiProvider());
} else {
    // A faux provider returns the responses listed below, in order.
    // It runs the real harness and tools without contacting an LLM service.
    const faux = fauxProvider();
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
const harness = await Harness.open(
    new MemoryStorage(),
    { models, registry, env: () => env },
    context,
);
const conversation = await harness.root(context, { agent: { model } });
const submission = await conversation.submit({ type: "input", content: prompt }, context);
const settled = await submission.wait(context);
if (settled.status === "done" && settled.type === "input") {
    const entry = await conversation.commit(
        (tx) => tx.entry(AssistantEntry, settled.answer),
        context,
    );
    const answer = entry?.model?.[0];
    if (answer?.role !== "assistant") {
        throw new Error("Expected answer to contain an assistant message.");
    }
    console.log(
        answer.content
            .flatMap((content) => (content.type === "text" ? [content.text] : []))
            .join(""),
    );
} else {
    console.error(
        `unanswered: ${settled.status === "unanswered" ? settled.reason : settled.status}`,
    );
    process.exitCode = 1;
}
await harness.close(context);
