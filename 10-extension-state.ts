// 10: Extension state
//
// Let a todo tool update a conversation document.
// Render that document into the system prompt before the next model request.
// Run from the project root: npm run example -- 10-extension-state.ts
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
    defineDoc,
    defineExtension,
    defineTool,
    Harness,
    MemoryStorage,
    section,
} from "@earendil-works/pi-durable";

// Every asynchronous pi-durable call receives a cancellation context.
// BACKGROUND_CONTEXT never cancels; tool and task callbacks get their own context.
const context = BACKGROUND_CONTEXT;

// A todo list per conversation. Rewindable with `asOf`, so a fork starts with
// the todos its parent had at the fork entry.
const Todos = defineDoc<{
    items: string[];
}>({
    // Keep document edits as deltas. This controls storage snapshots, not whether edits are saved.
    checkpointWhen: () => false,
    kind: "example.todos",
    version: 1,
    scope: "conversation",
    history: "rewindable",
    fork: "asOf",
    initial: () => ({ items: [] }),
});

// The tool writes the document; the section shows it to the model before every
// request. Nothing needs to create it up front: tx.doc() creates it on first
// write, and the section treats a missing document as an empty list.
const Todo = defineExtension({
    name: "todo",
    tools: [
        defineTool({
            name: "todo",
            description: "Add an item to your todo list",
            // The schema describes and validates the arguments the model must supply.
            parameters: obj({ item: str() }),
            execute: async (args, api, callContext) => {
                await api.commit(async (tx) => {
                    const savedTodos = await tx.doc(Todos, api.conversationId);
                    savedTodos.items.push(args.item);
                }, callContext);
                return { output: [{ type: "text", text: `added ${args.item}` }] };
            },
        }),
    ],
    sections: [
        section("todos", async (input, renderContext) => {
            const todos = await input.read.snapshot(Todos, input.conversationId, renderContext);
            return todos === undefined || todos.items.length === 0
                ? undefined
                : todos.items.join("\n");
        }),
    ],
});

// A faux provider returns the responses listed below, in order.
// It runs the real harness and tools without contacting an LLM service.
const faux = fauxProvider();
const models = createModels();
models.setProvider(faux.provider);
const registry = createRegistry();
registry.install(Todo);
const harness = await Harness.open(new MemoryStorage(), { models, registry }, context);
const conversation = await harness.root(context, {
    agent: { model: { provider: "faux", modelId: "faux-1" } },
});
faux.setResponses([
    fauxAssistantMessage(fauxToolCall("todo", { item: "fix the build" }), {
        stopReason: "toolUse",
    }),
    fauxAssistantMessage("Noted."),
    fauxAssistantMessage("Working on it."),
]);
const submission = await conversation.submit(
    { type: "input", content: "Remember to fix the build." },
    context,
);
await submission.wait(context);
console.log("todos:", await harness.snapshot(Todos, conversation.id, context));
const submission2 = await conversation.submit({ type: "input", content: "What is next?" }, context);

// The next request's system prompt carries the list. The first system message
// only announced the todo tool; no section had text yet.
await submission2.wait(context);
const { messages } = await conversation.context(context);
console.log(
    "system messages:",
    messages.flatMap((message) =>
        message.role === "system"
            ? [
                  {
                      sections: message.sections,
                      toolsAdded: message.toolsAdded?.map((tool) => tool.name),
                  },
              ]
            : [],
    ),
);
await harness.close(context);
