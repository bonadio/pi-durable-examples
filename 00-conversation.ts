// 00: A conversation
// Run from the project root: npm run example -- 00-conversation.ts
//
// This is the article's basic flow: open a harness, get a conversation,
// submit a message, wait for it, and read the saved answer.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { AssistantEntry, createRegistry, Harness, MemoryStorage } from "@earendil-works/pi-durable";

// A context carries cancellation. This one never cancels.
const context = BACKGROUND_CONTEXT;

// The scripted provider lets this example run without an API key.
// The harness still saves the input, runs a generation task, and saves the answer.
const scriptedModel = fauxProvider();
scriptedModel.setResponses([fauxAssistantMessage("Hello! Your conversation is working.")]);
const models = createModels();
models.setProvider(scriptedModel.provider);

// A registry contains the code the agent can use: tools, prompts, hooks, and tasks.
// This first example needs no extensions, so an empty registry is enough.
const registry = createRegistry();

// MemoryStorage loses its contents when this process exits.
// Later examples use SQLite to keep state across restarts.
const storage = new MemoryStorage();
const harness = await Harness.open(storage, { models, registry }, context);

try {
    // The root is created on first use. Reopening persistent storage returns
    // the same root; these initial agent options only apply when it is created.
    const conversation = await harness.root(context, {
        agent: { model: { provider: "faux", modelId: "faux-1" } },
    });
    console.log("conversation", conversation.id);

    // return the same conversation
    const conversation2 = await harness.root(context, {
        agent: { model: { provider: "faux", modelId: "faux-1" } },
    });
    console.log("conversation2", conversation2.id);

    // create a new conversation
    const conversation3 = await harness.createConversation({ ownership: { kind: "ownerless" } }, context);
    console.log("conversation3", conversation3.id);

    // submit() saves the input and returns a handle for this specific request.
    const submission = await conversation.submit({ type: "input", content: "Hello!" }, context);

    // wait() waits for this input's answer. It can also return an unanswered result.
    const settled = await submission.wait(context);
    if (settled.status !== "done" || settled.type !== "input") {
        throw new Error(`The input was not answered: ${JSON.stringify(settled)}`);
    }

    // An answer is an immutable transcript entry. Read it in a transaction.
    // A transaction that only reads does not add anything to storage.
    const answerEntry = await conversation.commit(
        (tx) => tx.entry(AssistantEntry, settled.answer),
        context,
    );

    // console.log("answerEntry", JSON.stringify(answerEntry, null, 2));
    const answerMessage = answerEntry?.model?.[0];
    if (answerMessage?.role !== "assistant") {
        throw new Error("The answered input has no assistant message.");
    }

    // Messages may contain text, tool calls, and other blocks. Print text blocks.
    for (const block of answerMessage.content) {
        if (block.type === "text") {
            console.log("Assistant:", block.text);
        }
    }
} finally {
    // Closing releases the harness's resources, including when an operation fails.
    await harness.close(context);
}
