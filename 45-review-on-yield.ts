// 45: Review before yielding
//
// Run a review task before accepting the model final answer.
// Continue a short answer and show how a queued user message takes priority.
// Run from the project root: npm run example -- 45-review-on-yield.ts
// This file is standalone: all model, extension, and harness setup is here.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import {
    createRegistry,
    defineExtension,
    defineTask,
    GenerationTask,
    Harness,
    hook,
    hookTask,
    LiveDoc,
    MemoryStorage,
    type YieldDecision,
} from "@earendil-works/pi-durable";

// Every asynchronous pi-durable call receives a cancellation context.
// BACKGROUND_CONTEXT never cancels; tool and task callbacks get their own context.
const context = BACKGROUND_CONTEXT;

// The review: reads the answer the hook asked about from `run.yield`, and sends the agent back when it is too short.
// These gates only coordinate the demo. A real review service would return its
// decision, or a durable signal could park the task as in examples 38 and 39.
const pendingReviews: { release: () => void }[] = [];
const Review = defineTask<
    null,
    {
        phase: "review";
    },
    YieldDecision
>({
    name: "example.review",
    version: 1,
    initial: () => ({ phase: "review" }),
    phases: {
        review: async (_task, runtime, ctx) => {
            const gate = Promise.withResolvers<void>();
            pendingReviews.push({ release: () => gate.resolve() });
            await gate.promise;
            const live = await runtime.snapshot(LiveDoc, runtime.conversationId, ctx);
            const pendingReview = live?.run?.yield;
            if (pendingReview === undefined) {
                throw new Error("A review task needs an answer waiting at the yield boundary.");
            }
            const entry = await runtime.entry(pendingReview.answer, ctx);
            const message = entry?.model?.[0];
            const text =
                message?.role === "assistant"
                    ? message.content
                          .map((part) => (part.type === "text" ? part.text : ""))
                          .join("")
                    : "";
            const decision: YieldDecision =
                text.length < 20 ? { continue: "Too short: explain your reasoning." } : {};
            console.log(`  [review] "${text}" -> ${JSON.stringify(decision)}`);
            await runtime.commit(
                () => ({ status: "terminal", outcome: { status: "completed", result: decision } }),
                ctx,
            );
        },
    },
    abort: (_task, runtime, ctx) =>
        runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
});

// A review of every answer, a continuation's too.
const Reviewer = defineExtension({
    name: "reviewer",
    tasks: [Review],
    hooks: [
        hook(GenerationTask, {
            onYield: async () => ({ kind: "tasks", tasks: [hookTask(Review, null)] }),
        }),
    ],
});

// A faux provider returns the responses listed below, in order.
// It runs the real harness and tools without contacting an LLM service.
const faux = fauxProvider();
const models = createModels();
models.setProvider(faux.provider);
faux.setResponses([
    fauxAssistantMessage("Yes."),
    fauxAssistantMessage("Yes: the build passed and the tests are green, so it can ship."),
    fauxAssistantMessage("No."),
    fauxAssistantMessage("Answering the queued question instead."),
]);
const registry = createRegistry();
registry.install(Reviewer);
const harness = await Harness.open(new MemoryStorage(), { models, registry }, context);
const conversation = await harness.root(context, {
    agent: { model: { provider: "faux", modelId: "faux-1" } },
});

// Each review adds its own gate. Taking the next gate avoids mistaking the
// previous review for a new one when one answer needs several review passes.
async function waitForNextReview(): Promise<{ release: () => void }> {
    for (let attempt = 0; attempt < 2000; attempt++) {
        const review = pendingReviews.shift();
        if (review !== undefined) {
            return review;
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error("No review task started within ten seconds.");
}
const transcript = async () => {
    const page = await conversation.entries({ order: "ascending" }, 50, undefined, context);
    return page.items.flatMap((entry) => {
        const message = entry.model?.[0];
        if (message?.role === "user") {
            return [`> ${message.content}`];
        }
        if (message?.role === "assistant") {
            return [
                message.content.map((part) => (part.type === "text" ? part.text : "")).join(""),
            ];
        }
        return [];
    });
};

// 1. The review sends the agent back; the input settles with the reviewed answer.
const first = await conversation.submit({ type: "input", content: "Can we ship?" }, context);
const firstReview = await waitForNextReview();
console.log("while reviewing, the input is:", (await first.status(context)).status);
firstReview.release();
const secondReview = await waitForNextReview();
secondReview.release();
console.log("input:", (await first.wait(context)).status);
console.log(await transcript());

// 2. A follow-up queued during the review wins over the review's continuation.
const second = await conversation.submit({ type: "input", content: "Is it Friday?" }, context);
const thirdReview = await waitForNextReview();
await conversation.submit(
    { type: "input", content: "Skip that: what is 2 + 2?", whenBusy: "followUp" },
    context,
);
thirdReview.release();
await second.wait(context);
const fourthReview = await waitForNextReview();
fourthReview.release();
await conversation.waitForIdle(context);
console.log((await transcript()).slice(4));
await harness.close(context);
