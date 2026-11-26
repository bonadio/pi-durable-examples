// 07: Conversation handles
//
// Write a typed transcript entry with a conversation handle.
// Create a second conversation and fork the first one.
// Run from the project root: npm run example -- 07-harness-conversations.ts
// This file is standalone: all model, extension, and harness setup is here.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, defineEntry, Harness, MemoryStorage } from "@earendil-works/pi-durable";

// Every asynchronous pi-durable call receives a cancellation context.
// BACKGROUND_CONTEXT never cancels; tool and task callbacks get their own context.
const context = BACKGROUND_CONTEXT;
const harness = await Harness.open(
    // MemoryStorage is temporary. Use SQLite or JSONL when state must survive a restart.
    new MemoryStorage(),
    { models: createModels(), registry: createRegistry() },
    context,
);
const conversationRoot = await harness.root(context);
await conversationRoot.configure({ thinkingLevel: "high" }, context);

// Conversation handles are stateless; compare them by id. They bind commits
// to their conversation. An entry token types an entry kind's `data`.
const Message = defineEntry<{
    from: string;
}>("message");
const hello = await conversationRoot.commit(
    (tx) =>
        tx.appendEntry(Message, conversationRoot.id, {
            data: { from: "example" },
            model: [{ role: "user", content: "hello", timestamp: 1 }],
        }),
    context,
);
console.log("typed entry:", Message.is(hello), hello.data.from);

// createConversation() and fork() apply `agent` and run `init` in the
// creating commit. A fork starts with the agent the parent had at the fork
// entry.
const helper = await harness.createConversation(
    { ownership: { kind: "ownerless" }, agent: { thinkingLevel: "minimal" } },
    context,
);
const retry = await conversationRoot.fork(hello.id, { ownership: { kind: "ownerless" } }, context);
console.log("helper thinking:", (await helper.agent(context)).thinkingLevel);
console.log("fork thinking:", (await retry.agent(context)).thinkingLevel);
console.log("lookup:", (await harness.conversation(retry.id, context))?.id === retry.id);
await harness.close(context);
