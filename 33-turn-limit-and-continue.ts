// 33: Turn limits and continue
//
// Stop a run after a configured number of tool rounds.
// Continue with a fresh budget without adding another user message.
// Run from the project root: npm run example -- 33-turn-limit-and-continue.ts
// This file is standalone: all model, extension, and harness setup is here.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import {
    fauxAssistantMessage,
    fauxProvider,
    fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { num, obj } from "@earendil-works/pi-schema";
import {
    ConversationBusy,
    createRegistry,
    defineExtension,
    defineTool,
    Harness,
    LiveDoc,
    MemoryStorage,
} from "@earendil-works/pi-durable";

// Every asynchronous pi-durable call receives a cancellation context.
// BACKGROUND_CONTEXT never cancels; tool and task callbacks get their own context.
const context = BACKGROUND_CONTEXT;
const step = defineTool({
    name: "step",
    description: "Do one step of the work",
    // The schema describes and validates the arguments the model must supply.
    parameters: obj({ n: num() }),
    execute: async (args) => ({ output: [{ type: "text", text: `step ${args.n} done` }] }),
});
const call = (n: number) =>
    fauxAssistantMessage(fauxToolCall("step", { n }), { stopReason: "toolUse" });

// A faux provider returns the responses listed below, in order.
// It runs the real harness and tools without contacting an LLM service.
const faux = fauxProvider();
const models = createModels();
models.setProvider(faux.provider);

// Four steps, then the answer. Two tool rounds per run are allowed.
faux.setResponses([
    call(1),
    call(2),
    call(3),
    call(4),
    fauxAssistantMessage("All four steps are done."),
]);
const registry = createRegistry();
registry.install(defineExtension({ name: "steps", tools: [step] }));
const harness = await Harness.open(new MemoryStorage(), { models, registry }, context);

// Stored on the conversation, like its model: children and forks inherit it.
const conversation = await harness.root(context, {
    agent: { model: { provider: "faux", modelId: "faux-1" }, maxTurns: 2 },
});
const submission = await conversation.submit(
    { type: "input", content: "Do the four steps." },
    context,
);
const first = await submission.wait(context);
const failure = (await harness.snapshot(LiveDoc, conversation.id, context))?.runFailure;
console.log("first run:", first.status, first.reason, `(${failure?.detail})`);

// An idle conversation runs a continue on the context as it is, the round's results last, with a fresh budget.
const resumed = await conversation.submit({ type: "continue" }, context);

// It never queues: while that run works, another continue is refused.
try {
    await conversation.submit({ type: "continue" }, context);
} catch (error) {
    if (!(error instanceof ConversationBusy)) {
        throw error;
    }
    console.log("second continue while busy: ConversationBusy");
}
const second = await resumed.wait(context);
console.log("first continue:", second.status, second.status === "done" ? "" : second.reason);
const submission2 = await conversation.submit({ type: "continue" }, context);
const third = await submission2.wait(context);
const live = await harness.snapshot(LiveDoc, conversation.id, context);
console.log(
    "second continue:",
    third.status,
    live?.runFailure === undefined ? "(runFailure cleared)" : "",
);
const page = await conversation.entries({ order: "ascending" }, 100, undefined, context);
for (const entry of page.items) {
    const message = entry.model?.[0];
    if (message?.role === "user") {
        console.log(">", message.content);
    }
    if (message?.role === "toolResult") {
        console.log("  tool:", message.content[0]?.type === "text" ? message.content[0].text : "");
    }
    if (message?.role === "assistant" && message.stopReason === "stop") {
        console.log(
            "agent:",
            message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(""),
        );
    }
}
const submission3 = await conversation.submit({ type: "continue" }, context);

// A continue after an answer has nothing to answer: it ends without a model request.
const after = await submission3.wait(context);
console.log("continue after the answer:", after.status, after.reason);
await harness.close(context);
