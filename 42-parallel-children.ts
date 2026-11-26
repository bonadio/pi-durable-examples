// 42: Parallel nested tools
//
// Start two named nested calls without waiting for either one.
// Wake when one finishes and collect both results once they are done.
// Run from the project root: npm run example -- 42-parallel-children.ts
// This file is standalone: all model, extension, and harness setup is here.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import {
    fauxAssistantMessage,
    fauxProvider,
    fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { obj, str } from "@earendil-works/pi-schema";
import {
    createRegistry,
    defineExtension,
    defineSignal,
    defineTool,
    Harness,
    LiveDoc,
    MemoryStorage,
    type TaskId,
    ToolResultEntry,
} from "@earendil-works/pi-durable";

// Every asynchronous pi-durable call receives firstResearch cancellation context.
// BACKGROUND_CONTEXT never cancels; tool and task callbacks get their own context.
const context = BACKGROUND_CONTEXT;

// A research call parks until firstResearch (simulated) external researcher reports back.
const Report = defineSignal({ name: "example.report", version: 1, schema: obj({ text: str() }) });
const research = defineTool({
    name: "research",
    description: "Research firstResearch topic",
    // The schema describes and validates the arguments the model must supply.
    parameters: obj({ topic: str() }),
    // This promise must hold even if the process stopped during the previous call.
    replay: "safe",
    async execute({ topic }, api, ctx) {
        const state = await api.readSignal(Report, "report", ctx);
        if (state !== undefined && "value" in state) {
            return { output: [{ type: "text", text: `${topic}: ${state.value.text}` }] };
        }
        return {
            sleep: {
                signals: [Report.key("report")],
            },
        };
    },
});

type ResearchCheckpoint = {
    done: TaskId[];
};

let runs = 0;
const ResearchParameters = obj({ firstTopic: str(), secondTopic: str() });

// The parent call saves the IDs already finished in its checkpoint.
const researchBoth = defineTool<typeof ResearchParameters, never, ResearchCheckpoint>({
    name: "research_both",
    description: "Research two topics in parallel",
    parameters: ResearchParameters,
    replay: "safe",
    async execute({ firstTopic, secondTopic }, api, ctx) {
        // Keys name the calls across wakes: the same key finds the same call again.
        const firstResearch = await api.executeTool("research", { topic: firstTopic }, ctx, {
            key: "first",
            wait: false,
        });
        const secondResearch = await api.executeTool("research", { topic: secondTopic }, ctx, {
            key: "second",
            wait: false,
        });
        runs++;
        const done = new Set(api.checkpoint?.done ?? []);
        if (api.wake?.reason === "tasks") {
            for (const id of api.wake.ended) {
                done.add(id);
            }
        }
        console.log(
            `  [research_both] run with wake ${JSON.stringify(api.wake)}, ${done.size} of 2 done`,
        );
        const open = [firstResearch, secondResearch].filter((call) => !done.has(call.taskId));
        if (open.length > 0) {
            return {
                wait: {
                    checkpoint: { done: [...done] },
                    on: open.map((call) => call.taskId),
                    policy: "any",
                },
            };
        }
        const [firstResult, secondResult] = await Promise.all([
            firstResearch.result(ctx),
            secondResearch.result(ctx),
        ]);
        return {
            output: [
                {
                    type: "text",
                    text: `${String(firstResult.structuredOutput)}\n${String(secondResult.structuredOutput)}`,
                },
            ],
        };
    },
});

// A faux provider returns the responses listed below, in order.
// It runs the real harness and tools without contacting an LLM service.
const faux = fauxProvider();
const models = createModels();
models.setProvider(faux.provider);
faux.setResponses([
    fauxAssistantMessage(
        fauxToolCall("research_both", { firstTopic: "durable objects", secondTopic: "sqlite" }),
        {
            stopReason: "toolUse",
        },
    ),
    fauxAssistantMessage("Both researched."),
]);
const registry = createRegistry();
registry.install(defineExtension({ name: "research", tools: [research, researchBoth] }));
const harness = await Harness.open(
    new MemoryStorage(),
    { models, registry, onWake: () => {} },
    context,
);
const conversation = await harness.root(context, {
    agent: { model: { provider: "faux", modelId: "faux-1" } },
});
const submission = await conversation.submit({ type: "input", content: "Research both" }, context);

// Wait until both nested calls are parked; their tool call waits on them.
const nested = async () =>
    (await harness.snapshot(LiveDoc, conversation.id, context))?.nestedTools ?? [];
while ((await nested()).filter((slot) => slot.status === "sleeping").length < 2) {
    await new Promise((r) => setTimeout(r, 1));
}
await new Promise((r) => setTimeout(r, 1));
const tools = (await harness.snapshot(LiveDoc, conversation.id, context))?.tools ?? [];
console.log(
    "tool:",
    tools.map((slot) => `${slot.name} ${slot.status}`),
    "nested:",
    (await nested()).map((slot) => `${slot.callId} ${slot.status}`),
);
console.log("wake while everything is parked:", harness.wake());
const [firstResearch, secondResearch] = await nested();
if (firstResearch === undefined || secondResearch === undefined) {
    throw new Error("Both nested research calls should be sleeping.");
}
console.log(
    "report secondResearch:",
    await harness.signal(
        secondResearch.taskId,
        Report,
        "report",
        { text: "embedded, single file" },
        context,
    ),
);

// The parent wakes for secondResearch, runs again, and waits on firstResearch.
const waiting = async () =>
    (await harness.snapshot(LiveDoc, conversation.id, context))?.tools?.[0]?.status === "waiting";
while (runs < 2 || !(await waiting())) {
    await new Promise((r) => setTimeout(r, 1));
}
console.log(
    "report firstResearch:",
    await harness.signal(
        firstResearch.taskId,
        Report,
        "report",
        { text: "one per object, with storage" },
        context,
    ),
);
await submission.wait(context);
const page = await conversation.entries({}, 10, undefined, context);
const result = page.items.find((entry) => ToolResultEntry.is(entry))?.model?.[0];
if (result?.role !== "toolResult") {
    throw new Error("Expected result to contain firstResearch toolResult message.");
}
console.log(
    `result:\n${result.content.map((part) => (part.type === "text" ? part.text : "")).join("")}`,
);
await harness.close(context);
