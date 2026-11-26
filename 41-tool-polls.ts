// 41: Polling a job
//
// Save a tool checkpoint between status checks of a slow job.
// Advance a simulated host clock instead of waiting in a running process.
// Run from the project root: npm run example -- 41-tool-polls.ts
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
    defineTool,
    Harness,
    MemoryStorage,
    ToolResultEntry,
    type Wake,
} from "@earendil-works/pi-durable";

// Every asynchronous pi-durable call receives a cancellation context.
// BACKGROUND_CONTEXT never cancels; tool and task callbacks get their own context.
const context = BACKGROUND_CONTEXT;

// The Harness clock, moved by the host's "alarm" below.
let clock = 0;

// A slow job service: starting twice with one idempotency key starts one job, done on its fourth status check.
let checks = 0;
const started = new Map<string, string>();
const jobs = {
    start: async (_name: string, idempotencyKey: string) => {
        if (!started.has(idempotencyKey)) {
            started.set(idempotencyKey, `job-${started.size + 7}`);
        }
        const jobId = started.get(idempotencyKey);
        if (jobId === undefined) {
            throw new Error("Starting the job should have assigned an ID.");
        }
        return jobId;
    },
    status: async (_id: string) => (++checks >= 4 ? "done" : "running"),
};
const Parameters = obj({ name: str() });
const waitForJob = defineTool<
    typeof Parameters,
    never,
    {
        id: string;
        polls: number;
        delayMs: number;
    }
>({
    name: "wait_for_job",
    description: "Start a job and wait until it is done",
    // The schema describes and validates the arguments the model must supply.
    parameters: Parameters,
    // This promise must hold even if the process stopped during the previous call.
    replay: "safe",
    async execute({ name }, api, ctx) {
        // The first run starts the job under its own idempotency key, memoized first, so a rerun after a crash before the
        // first park finds the same job.
        const id =
            api.checkpoint?.id ??
            (await jobs.start(name, await api.memo("job.key", crypto.randomUUID(), ctx)));
        const status = await jobs.status(id);
        const polls = (api.checkpoint?.polls ?? 0) + 1;
        console.log(`  [poll ${polls} at ${clock / 1000}s] ${id} is ${status}`);
        if (status === "done") {
            return { output: [{ type: "text", text: `${id} done after ${polls} polls` }] };
        }
        // Back off: 1s, 2s, 4s, ... up to a minute.
        const delayMs = Math.min((api.checkpoint?.delayMs ?? 500) * 2, 60000);
        return {
            sleep: {
                checkpoint: { id, polls, delayMs },
                until: api.now() + delayMs,
            },
        };
    },
});

// A faux provider returns the responses listed below, in order.
// It runs the real harness and tools without contacting an LLM service.
const faux = fauxProvider();
const models = createModels();
models.setProvider(faux.provider);
faux.setResponses([
    fauxAssistantMessage(fauxToolCall("wait_for_job", { name: "nightly" }), {
        stopReason: "toolUse",
    }),
    fauxAssistantMessage("The nightly job is done."),
]);

// The host's alarm: `onWake` says when the harness next needs a process; the "alarm" fires by moving the clock there.
const wakes: Wake[] = [];
const registry = createRegistry();
registry.install(defineExtension({ name: "jobs", tools: [waitForJob] }));
const harness = await Harness.open(
    // MemoryStorage is temporary. Use SQLite or JSONL when state must survive a restart.
    new MemoryStorage(),
    { models, registry, now: () => clock, onWake: (wake) => wakes.push(wake) },
    context,
);
const conversation = await harness.root(context, {
    agent: { model: { provider: "faux", modelId: "faux-1" } },
});
const submission = await conversation.submit(
    { type: "input", content: "Run the nightly job" },
    context,
);
let settled = false;
void submission.wait(context).then(() => {
    settled = true;
});
while (!settled) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    const wake = harness.wake();
    // Parked between polls: nothing runs, only the next poll time is set.
    if (!wake.active && wake.at !== undefined) {
        console.log("asleep until", wake.at / 1000, "s:", wake);
        clock = wake.at;
        harness.resume();
    }
}
const page = await conversation.entries({}, 10, undefined, context);
const result = page.items.find((entry) => ToolResultEntry.is(entry))?.model?.[0];
if (result?.role !== "toolResult") {
    throw new Error("Expected result to contain a toolResult message.");
}
console.log(
    "result:",
    result.content.map((part) => (part.type === "text" ? part.text : "")).join(""),
);
console.log("durationMs (first run to result, on the Harness clock):", result.durationMs);
console.log("onWake calls:", wakes.length);
await harness.close(context);
