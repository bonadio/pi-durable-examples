// 40: Wait for a webhook
//
// Start an idempotent CI build and save a wait for its webhook.
// Recover after interruption and cancel an external build when its tool is aborted.
// Run from the project root: npm run example -- 40-tool-waits-for-webhook.ts
// This file is standalone: all model, extension, and harness setup is here.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import {
    fauxAssistantMessage,
    fauxProvider,
    fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { obj, oneOf, str } from "@earendil-works/pi-schema";
import {
    type Conversation,
    createRegistry,
    defineExtension,
    defineSignal,
    defineTool,
    Harness,
    LiveDoc,
    type SignalToken,
    type TaskId,
    ToolResultEntry,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

// Every asynchronous pi-durable call receives a cancellation context.
// BACKGROUND_CONTEXT never cancels; tool and task callbacks get their own context.
const context = BACKGROUND_CONTEXT;
const HOUR = 60 * 60 * 1000;

// The outside world: a CI service and the host's webhook registry
// Builds by idempotency key: triggering twice with one key starts one build.
const builds = new Map<
    string,
    {
        id: string;
        ref: string;
        cancelled: boolean;
    }
>();
const ci = {
    trigger: async (input: { ref: string; idempotencyKey: string }) => {
        let build = builds.get(input.idempotencyKey);
        if (build === undefined) {
            build = { id: `build-${builds.size + 1}`, ref: input.ref, cancelled: false };
            builds.set(input.idempotencyKey, build);
        }
        return { id: build.id };
    },
    cancel: async (buildId: string) => {
        for (const build of builds.values()) {
            if (build.id === buildId) {
                build.cancelled = true;
            }
        }
    },
    cancelByKey: async (idempotencyKey: string) => {
        const build = builds.get(idempotencyKey);
        if (build !== undefined) {
            build.cancelled = true;
        }
    },
};

// "When the webhook for `match` arrives, signal this key to this task": durable and idempotent in a real host.
const expected = new Map<
    string,
    {
        taskId: TaskId;
        token: SignalToken<CiResult>;
        key: string;
    }
>();
const webhooks = {
    expect: async (
        match: string,
        taskId: TaskId,
        token: SignalToken<CiResult>,
        key: string,
        _context: Context,
    ) => {
        expected.set(match, { taskId, token, key });
    },
    /** The CI service calls back; the host turns it into a signal. */
    deliver: async (harness: Harness, match: string, payload: CiResult) => {
        const target = expected.get(match);
        if (target === undefined) {
            throw new Error("Expected target to exist.");
        }
        return harness.signal(target.taskId, target.token, target.key, payload, context);
    },
};

// The tool
type CiResult = {
    status: "passed" | "failed";
    logUrl: string;
};
const CiResult = defineSignal({
    name: "example.ci-result",
    version: 1,
    schema: obj({ status: oneOf(["passed", "failed"]), logUrl: str() }),
});

// Set by the host below to make the first attempt "crash" after it triggered the build.
let crashAfterTrigger = false;
let crashed = (): void => {};
const CiParameters = obj({ ref: str() });
const runCi = defineTool<
    typeof CiParameters,
    {
        buildId: string;
    },
    {
        buildId: string;
    }
>({
    name: "run_ci",
    description: "Run CI on a git ref and report the result",
    // The schema describes and validates the arguments the model must supply.
    parameters: CiParameters,
    // A rerun after a crash is safe: it finds its build again by its idempotency key.
    // This promise must hold even if the process stopped during the previous call.
    replay: "safe",
    async execute({ ref }, api, ctx) {
        // The result, the deadline's expiry, or nothing yet (a fresh call, or a rerun after a crash before the park).
        const state = await api.readSignal(CiResult, "done", ctx);
        if (state !== undefined && "value" in state) {
            const { status, logUrl } = state.value;
            return {
                output: [{ type: "text", text: `CI ${status}: ${logUrl}` }],
                isError: status !== "passed",
            };
        }
        if (state !== undefined) {
            return {
                output: [
                    { type: "text", text: `CI build ${api.checkpoint?.buildId} never reported` },
                ],
                isError: true,
            };
        }
        // The tool's own idempotency key, stable across reruns: memos are first-writer-wins.
        const runId = await api.memo("ci.run", crypto.randomUUID(), ctx);
        // Register before triggering, so a fast webhook already finds this task.
        await webhooks.expect(runId, api.taskId, CiResult, "done", ctx);
        const build = await ci.trigger({ ref, idempotencyKey: runId });
        await api.details({ buildId: build.id }, ctx);
        if (crashAfterTrigger) {
            crashed();
            // The process dies here; this attempt never parks.
            await new Promise((_, reject) =>
                ctx.abortSignal?.addEventListener("abort", reject, { once: true }),
            );
        }
        return {
            sleep: {
                checkpoint: { buildId: build.id },
                signals: [CiResult.key("done")],
                until: api.now() + 2 * HOUR,
            },
        };
    },
    async cancel(_args, api, ctx) {
        // Parked: the checkpoint names the build. Cut off before a park was stored: the idempotency key finds it.
        console.log(
            `  [cancel] cancelling ${api.checkpoint?.buildId ?? "the build of this call's key"}`,
        );
        if (api.checkpoint !== undefined) {
            await ci.cancel(api.checkpoint.buildId);
        } else {
            const runId = await api.memo<string>("ci.run", ctx);
            if (runId !== undefined) {
                await ci.cancelByKey(runId);
            }
        }
    },
});

// Host
// A faux provider returns the responses listed below, in order.
// It runs the real harness and tools without contacting an LLM service.
const faux = fauxProvider();
const models = createModels();
models.setProvider(faux.provider);
const callCi = (ref: string) =>
    fauxAssistantMessage(fauxToolCall("run_ci", { ref }), { stopReason: "toolUse" });
faux.setResponses([callCi("main"), fauxAssistantMessage("CI is green."), callCi("feature")]);
const registry = createRegistry();
registry.install(defineExtension({ name: "ci", tools: [runCi] }));
const directory = await mkdtemp(join(tmpdir(), "pi-durable-ci-"));
const open = async () =>
    Harness.open(
        await openNodeSqliteStorage(join(directory, "agent.sqlite")),
        { models, registry, onWake: () => {} },
        context,
    );
const slot = async (harness: Harness, conversation: Conversation) =>
    (await harness.snapshot(LiveDoc, conversation.id, context))?.tools?.[0];
const parked = async (harness: Harness, conversation: Conversation) => {
    for (;;) {
        const found = await slot(harness, conversation);
        if (found?.status === "sleeping") {
            if (found.taskId === undefined) {
                throw new Error("The sleeping tool slot should name its task.");
            }
            return found.taskId;
        }
        await new Promise((resolve) => setTimeout(resolve, 1));
    }
};
const lastResult = async (conversation: Conversation) => {
    const page = await conversation.entries({}, 10, undefined, context);
    const result = page.items.find((entry) => ToolResultEntry.is(entry))?.model?.[0];
    if (result?.role !== "toolResult") {
        throw new Error("Expected result to contain a toolResult message.");
    }
    return result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
};

// 1. The first process starts the build and dies before the park is stored.
crashAfterTrigger = true;
const died = new Promise<void>((resolve) => {
    crashed = resolve;
});
const first = await open();
const conversation = await first.root(context, {
    agent: { model: { provider: "faux", modelId: "faux-1" } },
});
first.resume();
const submission2 = await conversation.submit(
    { type: "input", content: "Run CI on main" },
    context,
);
const submissionId = submission2.id;
await died;
console.log(
    "builds after the first attempt:",
    [...builds.values()].map((build) => build.id),
);

// Stop the first harness before opening another writer over the same database.
// Closing interrupts the invocation while leaving its durable work recoverable.
await first.close(context);

// 2. Another process opens the same database. The replay-safe call runs again and finds its build by its key.
crashAfterTrigger = false;
const harness = await open();
const reopenedConversation = await harness.root(context);
harness.resume();
await parked(harness, reopenedConversation);
console.log(
    "builds after the rerun:",
    [...builds.values()].map((build) => build.id),
);
console.log("parked slot:", await slot(harness, reopenedConversation));
await new Promise((resolve) => setTimeout(resolve, 1));

// Parked work holds no invocation: only its deadline needs a wakeup.
const wake = harness.wake();
if (wake.at === undefined) {
    throw new Error("A parked CI call should have a timeout deadline.");
}
console.log(
    "wake while parked:",
    wake,
    "deadline in",
    Math.round((wake.at - Date.now()) / HOUR),
    "h",
);

// 3. The webhook arrives; the host delivers it, and the call runs again with the result. Retries are duplicates.
const [match] = expected.keys();
if (match === undefined) {
    throw new Error("The CI call should have registered a webhook route.");
}
console.log(
    "webhook:",
    await webhooks.deliver(harness, match, { status: "passed", logUrl: "https://ci/1" }),
);
console.log(
    "retry:",
    await webhooks.deliver(harness, match, { status: "passed", logUrl: "https://ci/1" }),
);
const recoveredSubmission = await harness.submission(submissionId, context);
if (recoveredSubmission === undefined) {
    throw new Error("The original submission should survive reopening SQLite.");
}
const recoveredResult = await recoveredSubmission.wait(context);
if (recoveredResult.status !== "done") {
    throw new Error("The CI input should be answered after its webhook arrives.");
}
console.log("result:", await lastResult(reopenedConversation));

// 4. A second build, stopped while parked: `cancel` cancels it, and the call ends aborted.
await reopenedConversation.submit({ type: "input", content: "Run CI on feature" }, context);
await parked(harness, reopenedConversation);
await reopenedConversation.abort(context);
console.log("builds:", [...builds.values()]);
console.log("result:", await lastResult(reopenedConversation));
await harness.close(context);
await first.close(context);
await rm(directory, { recursive: true, force: true });
