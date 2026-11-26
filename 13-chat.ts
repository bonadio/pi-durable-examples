// 13: A chat turn
//
// Use a scripted model to answer one user message.
// Follow submit, wait, and reading the answer as three separate steps.
// Run from the project root: npm run example -- 13-chat.ts
// This file is standalone: all model, extension, and harness setup is here.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import {
    AssistantEntry,
    createRegistry,
    defineExtension,
    Harness,
    MemoryStorage,
    section,
} from "@earendil-works/pi-durable";

// Every asynchronous pi-durable call receives a cancellation context.
// BACKGROUND_CONTEXT never cancels; tool and task callbacks get their own context.
const context = BACKGROUND_CONTEXT;

// The faux provider stands in for a real model (see 15-real-model.ts).
// A faux provider returns the responses listed below, in order.
// It runs the real harness and tools without contacting an LLM service.
const faux = fauxProvider();
const models = createModels();
models.setProvider(faux.provider);
faux.setResponses([fauxAssistantMessage("Paris.")]);
const registry = createRegistry();
registry.install(
    defineExtension({
        name: "terse",
        sections: [section("preamble", () => "You answer in one word.", { tag: false })],
    }),
);
const harness = await Harness.open(new MemoryStorage(), { models, registry }, context);
const conversation = await harness.root(context, {
    agent: { model: { provider: "faux", modelId: "faux-1" } },
});

// submit() durably admits user input and returns a Submission. The built-in
// pi.generation task prepares the system prompt from the agent's sections,
// calls the model, and appends the answer; wait() resolves once the input is
// answered or has failed.
const capital = await conversation.submit(
    { type: "input", content: "Capital of France?" },
    context,
);
const answered = await capital.wait(context);
if (answered.status === "done" && answered.type === "input") {
    const entry = await conversation.commit(
        (tx) => tx.entry(AssistantEntry, answered.answer),
        context,
    );
    const reply = entry?.model?.[0];
    console.log("answer:", reply?.role === "assistant" ? reply.content : reply);
}

// The transcript holds the user input, the positional system prompt, and the answer.
const transcript = await conversation.entries({}, 10, undefined, context);
console.log(
    "transcript:",
    [...transcript.items].reverse().map((entry) => entry.kind),
);
await harness.close(context);
