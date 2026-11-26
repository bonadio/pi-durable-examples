// 26: Plan mode
//
// Offer only reading and plan submission while planning.
// Save a plan document, then restore the normal tool selection.
// Run from the project root: npm run example -- 26-plan-mode.ts
// This file is standalone: all model, extension, and harness setup is here.

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import {
    fauxAssistantMessage,
    fauxProvider,
    fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { arr, obj, str } from "@earendil-works/pi-schema";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import {
    createRegistry,
    defineDoc,
    defineExtension,
    defineTool,
    Harness,
    MemoryStorage,
    section,
} from "@earendil-works/pi-durable";
import { CodingTools, createReadTool } from "@earendil-works/pi-durable/tools";

// Every asynchronous pi-durable call receives a cancellation context.
// BACKGROUND_CONTEXT never cancels; tool and task callbacks get their own context.
const context = BACKGROUND_CONTEXT;

// Define the behavior: the plan extension
// The current plan of a conversation. A fork keeps the plan it had at the fork entry.
const PlanDoc = defineDoc<{
    steps: string[];
}>({
    // Keep document edits as deltas. This controls storage snapshots, not whether edits are saved.
    checkpointWhen: () => false,
    kind: "app.plan",
    version: 1,
    scope: "conversation",
    history: "rewindable",
    fork: "asOf",
    initial: () => ({ steps: [] }),
});
const submitPlan = defineTool({
    name: "submit_plan",
    description: "Submit the plan as a list of steps.",
    // The schema describes and validates the arguments the model must supply.
    parameters: obj({ steps: arr(str()) }),
    execute: async (args, api, callContext) => {
        await api.commit(async (tx) => {
            const planDoc = await tx.doc(PlanDoc, api.conversationId);
            planDoc.steps = args.steps;
        }, callContext);
        return {
            output: [{ type: "text", text: "Plan submitted." }],
            control: { terminate: true },
        };
    },
});
const Plan = defineExtension({
    name: "plan",
    tools: [submitPlan],
    sections: [
        section(
            "plan_mode",
            () => "You are in plan mode. Read the code, then call submit_plan. Change nothing.",
        ),
    ],
});

// Plan mode is a change to the conversation's agent: select the plan extension and offer only reading and
// submitting. Clearing both returns to the host's default selection and every tool.
const read = createReadTool();
const enterPlanMode = { extensions: { add: [Plan] }, tools: [read, submitPlan] };
const leavePlanMode = { extensions: null, tools: null };

// Set up the application
const directory = await mkdtemp(join(tmpdir(), "pi-durable-plan-"));
await writeFile(join(directory, "server.ts"), "app.listen(3000);\n");

// A faux provider returns the responses listed below, in order.
// It runs the real harness and tools without contacting an LLM service.
const faux = fauxProvider();
const models = createModels();
models.setProvider(faux.provider);
faux.setResponses([
    fauxAssistantMessage(fauxToolCall("read", { path: "server.ts" }), { stopReason: "toolUse" }),
    fauxAssistantMessage(
        fauxToolCall("submit_plan", {
            steps: ["Read PORT from the environment", "Default to 3000"],
        }),
        {
            stopReason: "toolUse",
        },
    ),
    fauxAssistantMessage("Implementing step 1."),
]);
const registry = createRegistry();
registry.install(CodingTools);
registry.install(Plan);
const harness = await Harness.open(
    // MemoryStorage is temporary. Use SQLite or JSONL when state must survive a restart.
    new MemoryStorage(),

    // Installed, but only CodingTools is selected by default: conversations opt into plan mode.
    {
        models,
        registry,
        settings: { extensions: [CodingTools] },
        env: () => new NodeExecutionEnv({ cwd: directory }),
    },
    context,
);
const conversation = await harness.root(context, {
    agent: { model: { provider: "faux", modelId: "faux-1" } },
});
const tools = async () => (await conversation.agent(context)).tools.map((tool) => tool.name);
console.log("tools:", await tools());
await conversation.configure(enterPlanMode, context);
console.log("plan mode tools:", await tools());
const submission = await conversation.submit(
    { type: "input", content: "Make the port configurable." },
    context,
);
await submission.wait(context);
console.log("plan:", (await harness.snapshot(PlanDoc, conversation.id, context))?.steps);
await conversation.configure(leavePlanMode, context);
console.log("tools again:", await tools());
const submission2 = await conversation.submit({ type: "input", content: "Go ahead." }, context);
await submission2.wait(context);

// The model saw each switch as a system prompt change in its transcript.
const { messages } = await conversation.context(context);
for (const message of messages) {
    if (message.role !== "system") {
        continue;
    }
    console.log("system:", {
        // A null section value removes it.
        sections: message.sections,
        added: message.toolsAdded?.map((tool) => tool.name),
        removed: message.toolsRemoved?.map((tool) => tool.name),
    });
}
await harness.close(context);
await rm(directory, { recursive: true, force: true });
