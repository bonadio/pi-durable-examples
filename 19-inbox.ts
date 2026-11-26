// 19: The inbox
//
// Keep one answer busy while several more messages arrive.
// Compare follow-ups, steering, rejection, and withdrawing queued input.
// Run from the project root: npm run example -- 19-inbox.ts
// This file is standalone: all model, extension, and harness setup is here.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import {
    createRegistry,
    Harness,
    InboxDoc,
    MemoryStorage,
    type Submission,
} from "@earendil-works/pi-durable";

// Every asynchronous pi-durable call receives a cancellation context.
// BACKGROUND_CONTEXT never cancels; tool and task callbacks get their own context.
const context = BACKGROUND_CONTEXT;

// The first answer waits until we let it go, so the conversation stays busy while we submit more.
// A gate exposes the promise to wait for and resolve() to let the answer proceed.
const firstAnswerGate = Promise.withResolvers<void>();
const slow: FauxResponseStep = async () => {
    await firstAnswerGate.promise;
    return fauxAssistantMessage("Answer to the first question.");
};

// A faux provider returns the responses listed below, in order.
// It runs the real harness and tools without contacting an LLM service.
const faux = fauxProvider();
faux.setResponses([slow, fauxAssistantMessage("Answer to the follow-up and the steer.")]);
const models = createModels();
models.setProvider(faux.provider);

// Settings apply to every conversation: place every queued follow-up at once instead of one per run.
const harness = await Harness.open(
    // MemoryStorage is temporary. Use SQLite or JSONL when state must survive a restart.
    new MemoryStorage(),
    { models, registry: createRegistry(), settings: { followUpMode: "all" } },
    context,
);
const conversation = await harness.root(context, {
    agent: { model: { provider: "faux", modelId: "faux-1" } },
});
const first = await conversation.submit({ type: "input", content: "First question" }, context);

// While busy, input queues as a follow-up (the default) or a steer, and writes queue too.
const followUp = await conversation.submit({ type: "input", content: "A follow-up" }, context);
const steer = await conversation.submit(
    { type: "input", content: "A steer", whenBusy: "steer" },
    context,
);
const note = await conversation.submit(
    { type: "write", entry: { kind: "app.note", data: "noted while busy" } },
    context,
);
const withdrawn = await conversation.submit({ type: "input", content: "Never mind" }, context);

// whenBusy: "reject" refuses instead of queueing.
await conversation
    .submit({ type: "input", content: "Now or never", whenBusy: "reject" }, context)
    .catch((error: Error) => {
        console.log("rejected:", error.message);
    });

// A queued submission can be withdrawn until a boundary places it.
console.log("withdraw:", await withdrawn.abort(context));
const inbox = await harness.snapshot(InboxDoc, conversation.id, context);
console.log(
    "inbox:",
    inbox?.items.map((item) => `${item.id} ${item.mode}`),
);

// The first answer ends the run at a final boundary: the write is placed first, then the steer and the
// follow-up, which start the next run together.
firstAnswerGate.resolve();
const status = async (name: string, submission: Submission) => {
    const record = await submission.wait(context);
    console.log(`${name}:`, record.status, record.status === "unanswered" ? record.reason : "");
};
await status("first", first);
await status("follow-up", followUp);
await status("steer", steer);
await status("note", note);
await status("withdrawn", withdrawn);
const page = await conversation.entries({}, 20, undefined, context);
console.log(
    "transcript:",
    [...page.items].reverse().map((entry) => entry.kind),
);
await harness.close(context);
