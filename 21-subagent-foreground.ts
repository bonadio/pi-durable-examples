// 21: A foreground subagent
// Run from the project root: npm run example -- 21-subagent-foreground.ts
//
// A subagent is an ordinary conversation. The parent's tool task owns it,
// waits for its answer, and returns that answer as the tool result.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import {
    fauxAssistantMessage,
    fauxProvider,
    fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { obj, str } from "@earendil-works/pi-schema";
import {
    AssistantEntry,
    configure,
    createRegistry,
    defineExtension,
    defineTool,
    Harness,
    MemoryStorage,
} from "@earendil-works/pi-durable";

const context = BACKGROUND_CONTEXT;
const delegate = defineTool({
    name: "delegate",
    description: "Ask a helper to complete a self-contained task and return its answer.",
    // The schema describes and validates the arguments the model must supply.
    parameters: obj({ task: str() }),
    // Two things make replay safe: reuse the child and reuse its submission.
    // This promise must hold even if the process stopped during the previous call.
    replay: "safe",
    execute: async (args, api, callContext) => {
        const childId = await api.commit(async (tx) => {
            // The owner task ID is stable when this tool is replayed after a restart.
            const children = await tx.scanConversations({ ownerTaskId: api.taskId }, 1);
            const existingChild = children.items[0];
            if (existingChild !== undefined) {
                return existingChild.id;
            }
            const child = await tx.createConversation({
                ownership: { kind: "task", taskId: api.taskId },
            });
            // The child starts with the parent's agent choices. Remove tools so
            // it answers directly instead of recursively delegating to more helpers.
            await configure(tx, child.id, {
                tools: [],
                instructions: "Answer the assigned task concisely.",
            });
            return child.id;
        }, callContext);

        // A UI can use these details to show the child's conversation under the call.
        await api.details({ conversationId: childId }, callContext);
        const child = await api.conversation(childId, callContext);
        if (child === undefined) {
            throw new Error("The helper conversation could not be found.");
        }
        const childSubmission = await child.submit(
            {
                type: "input",
                content: args.task,
                requestId: `delegate:${api.taskId}`, // A retry returns this same submission.
            },
            callContext,
        );
        const settled = await childSubmission.wait(callContext);
        if (settled.status !== "done" || settled.type !== "input") {
            throw new Error(`The helper could not answer: ${JSON.stringify(settled)}`);
        }
        const answerEntry = await api.commit(
            (tx) => tx.entry(AssistantEntry, settled.answer),
            callContext,
        );
        const answer = answerEntry?.model?.[0];
        if (answer?.role !== "assistant") {
            throw new Error("The helper's answer has no assistant message.");
        }
        let text = "";
        for (const block of answer.content) {
            if (block.type === "text") {
                text += block.text;
            }
        }
        return { output: [{ type: "text", text }], details: { conversationId: childId } };
    },
});
const Helpers = defineExtension({ name: "helpers", tools: [delegate] });

// Parent delegates, child answers, then parent answers using the tool result.
const scriptedModel = fauxProvider();
scriptedModel.setResponses([
    fauxAssistantMessage(fauxToolCall("delegate", { task: "Name three prime numbers." }), {
        stopReason: "toolUse",
    }),
    fauxAssistantMessage("2, 3, and 5."),
    fauxAssistantMessage("The helper says: 2, 3, and 5."),
]);
const models = createModels();
models.setProvider(scriptedModel.provider);
const registry = createRegistry();
registry.install(Helpers);
const harness = await Harness.open(new MemoryStorage(), { models, registry }, context);
try {
    const conversationRoot = await harness.root(context, {
        agent: { model: { provider: "faux", modelId: "faux-1" } },
    });
    const submission = await conversationRoot.submit(
        { type: "input", content: "Use your helper to name three primes." },
        context,
    );
    const settled = await submission.wait(context);
    if (settled.status !== "done") {
        throw new Error(`The parent could not answer: ${JSON.stringify(settled)}`);
    }
    const history = await conversationRoot.entries({ order: "ascending" }, 20, undefined, context);
    for (const entry of history.items) {
        const message = entry.model?.[0];
        if (message?.role === "toolResult") {
            console.log("Helper result:", message.content);
        }
        if (message?.role === "assistant" && message.stopReason === "stop") {
            console.log("Parent answer:", message.content);
        }
    }
} finally {
    // Aborting the parent while this tool is running would reach the tool's child.
    await harness.close(context);
}
