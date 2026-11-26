// 27: A reviewer conversation
//
// Give a reviewer its own model, instructions, directory, and read tool.
// Use a hook to ask for another review pass until it is finished.
// Run from the project root: npm run example -- 27-reviewer.ts
// This file is standalone: all model, extension, and harness setup is here.

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import {
    fauxAssistantMessage,
    fauxProvider,
    fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import {
    AssistantEntry,
    createRegistry,
    defineExtension,
    GenerationTask,
    Harness,
    hook,
    MemoryStorage,
    section,
} from "@earendil-works/pi-durable";
import { CodingTools, createReadTool } from "@earendil-works/pi-durable/tools";

// Every asynchronous pi-durable call receives a cancellation context.
// BACKGROUND_CONTEXT never cancels; tool and task callbacks get their own context.
const context = BACKGROUND_CONTEXT;
const textOf = (message: AssistantMessage) =>
    message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");

// Define the behavior: the reviewer extension
const DONE = "No further findings.";

// A role and a review loop: every answer that still has findings gets a second pass.
const Reviewer = defineExtension({
    name: "reviewer",
    sections: [
        section("role", () => `You review diffs. Report problems as a list. Never edit files.`),
    ],
    hooks: [
        hook(GenerationTask, {
            onYield: (answer) =>
                textOf(answer).includes(DONE)
                    ? undefined
                    : {
                          kind: "continue",
                          continue: `Look again for anything you missed. Say "${DONE}" when there is nothing left.`,
                      },
        }),
    ],
});

// Set up the application
// The reviewer works in its own checkout, in practice a `git worktree add`.
const worktree = await mkdtemp(join(tmpdir(), "pi-durable-review-"));
await writeFile(join(worktree, "user.ts"), "export const name = (user) => user.name;\n");

// A faux provider returns the responses listed below, in order.
// It runs the real harness and tools without contacting an LLM service.
const faux = fauxProvider({ models: [{ id: "big" }, { id: "small" }] });
const models = createModels();
models.setProvider(faux.provider);
faux.setResponses([
    fauxAssistantMessage(fauxToolCall("read", { path: "user.ts" }), { stopReason: "toolUse" }),
    fauxAssistantMessage("1. `name` does not handle a missing user."),
    fauxAssistantMessage(`2. \`user\` has no type. ${DONE}`),
]);
const registry = createRegistry();
registry.install(CodingTools);
registry.install(Reviewer);
const harness = await Harness.open(
    // MemoryStorage is temporary. Use SQLite or JSONL when state must survive a restart.
    new MemoryStorage(),

    // The main agent selects only CodingTools; the reviewer opts in.
    {
        models,
        registry,
        settings: { extensions: [CodingTools] },
        env: ({ cwd = process.cwd() }) => new NodeExecutionEnv({ cwd }),
    },
    context,
);
const conversationRoot = await harness.root(context, {
    agent: { model: { provider: "faux", modelId: "big" } },
});
void conversationRoot;

// Everything the reviewer is, stored on its conversation: the model, exactly these extensions in this order, only
// the read tool, and its directory. A restart keeps all of it.
const reviewer = await harness.createConversation(
    {
        ownership: { kind: "ownerless" },
        agent: {
            model: { provider: "faux", modelId: "small" },
            extensions: [CodingTools, Reviewer],
            tools: [createReadTool()],
            cwd: worktree,
        },
    },
    context,
);
const agent = await reviewer.agent(context);
console.log(
    "reviewer:",
    agent.model?.modelId,
    agent.extensions.map((extension) => extension.name),
    agent.tools.map((tool) => tool.name),
    agent.cwd === worktree,
);
const submission = await reviewer.submit({ type: "input", content: "Review user.ts." }, context);
await submission.wait(context);
const page = await reviewer.entries({}, 20, undefined, context);
for (const entry of [...page.items].reverse()) {
    const message = entry.model?.[0];
    if (message?.role === "user") {
        console.log(">", message.content);
    }
    if (AssistantEntry.is(entry) && message?.role === "assistant" && textOf(message) !== "") {
        console.log("reviewer:", textOf(message));
    }
}
await harness.close(context);
await rm(worktree, { recursive: true, force: true });
