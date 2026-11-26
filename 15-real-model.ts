// 15: A real model
//
// Register OpenAI explicitly using an API key.
// Watch partial text and read the final saved answer.
// Run from the project root: npm run example -- 15-real-model.ts
// This file is standalone: all model, extension, and harness setup is here.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import {
    AssistantEntry,
    createRegistry,
    defineExtension,
    Harness,
    LiveDoc,
    MemoryStorage,
    section,
} from "@earendil-works/pi-durable";

// Every asynchronous pi-durable call receives a cancellation context.
// BACKGROUND_CONTEXT never cancels; tool and task callbacks get their own context.
const context = BACKGROUND_CONTEXT;

// Production code passes a Models collection with real providers; the Harness
// never talks to a provider any other way. openaiProvider() reads
// OPENAI_API_KEY from the environment. While the answer streams, generation
// commits throttled partials to the conversation's pi.live document. Watching
// that document streams the answer; the watch sees only committed values.
if (process.env.OPENAI_API_KEY === undefined) {
    console.log("skipped: OPENAI_API_KEY is not set");
} else {
    const models = createModels();
    models.setProvider(openaiProvider());
    const registry = createRegistry();
    registry.install(
        defineExtension({
            name: "concise",
            sections: [section("preamble", () => "You are a concise assistant.", { tag: false })],
        }),
    );
    const harness = await Harness.open(new MemoryStorage(), { models, registry }, context);
    const conversation = await harness.root(context, {
        agent: {
            model: {
                provider: "openai",
                modelId: process.env.PI_DURABLE_OPENAI_MODEL ?? "gpt-6.1-sol",
            },
            thinkingLevel: "high",
        },
    });
    const liveWatch = await harness.watchDoc(LiveDoc, conversation.id, context);
    if (liveWatch === undefined) {
        throw new Error("Expected liveWatch to exist.");
    }
    // Print only what each committed partial adds to the text printed so far.
    let printed = "";
    const printText = (text: string): void => {
        if (text.length <= printed.length || !text.startsWith(printed)) {
            return;
        }
        process.stdout.write(text.slice(printed.length));
        printed = text;
    };
    liveWatch.start(async (call) => {
        if (call.kind !== "value") {
            return;
        }
        const { value } = call;
        const block = value?.generation?.message?.content.find(
            (content) => content.type === "text",
        );
        if (block?.type === "text") {
            printText(block.text);
        }
    });
    harness.resume();
    process.stdout.write("answer: ");
    const poem = await conversation.submit(
        { type: "input", content: "Explain durable execution in three short sentences." },
        context,
    );
    const settledPoem = await poem.wait(context);
    await liveWatch.stop();
    if (settledPoem.status === "done" && settledPoem.type === "input") {
        // The last throttle window may not have been committed as a partial; the answer entry has the rest.
        const entry = await conversation.commit(
            (tx) => tx.entry(AssistantEntry, settledPoem.answer),
            context,
        );
        const message = entry?.model?.[0];
        const block =
            message?.role === "assistant"
                ? message.content.find((content) => content.type === "text")
                : undefined;
        if (block?.type === "text") {
            printText(block.text);
        }
        process.stdout.write("\n");
    } else {
        console.log("unanswered:", settledPoem.reason, settledPoem.detail);
    }
    await harness.close(context);
}
