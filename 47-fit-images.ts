// 47: Fit images
//
// Resize an attached image before submitting it.
// Resize tool images before committing them, using the model image limits.
// Run from the project root: npm run example -- 47-fit-images.ts
// This file is standalone: all model, extension, and harness setup is here.

import { readFile } from "node:fs/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ImageContent } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import {
    fauxAssistantMessage,
    fauxProvider,
    fauxText,
    fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { obj } from "@earendil-works/pi-schema";
import { createFitImagesExtension, fitImage } from "@earendil-works/pi-durable/images/fit";
import { createNodePhotonImages } from "@earendil-works/pi-durable/images/node";
import {
    createRegistry,
    defineExtension,
    defineTool,
    Harness,
    MemoryStorage,
    UserEntry,
} from "@earendil-works/pi-durable";
import { imageLimits } from "@earendil-works/pi-durable/tools";

// Every asynchronous pi-durable call receives a cancellation context.
// BACKGROUND_CONTEXT never cancels; tool and task callbacks get their own context.
const context = BACKGROUND_CONTEXT;

// These solid grey PNG fixtures keep image encoding out of this lesson.
const photoBytes = await readFile(new URL("./fixtures/photo.png", import.meta.url));
const screenshotBytes = await readFile(new URL("./fixtures/screenshot.png", import.meta.url));

// PNG headers store width and height at byte offsets 16 and 20.
// The processor returns PNG here, so we can print the saved dimensions directly.
function size(image: ImageContent): string {
    const bytes = Buffer.from(image.data, "base64");
    return `${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)} ${image.mimeType}`;
}

// The faux provider plays a model whose images may be at most 1000 pixels wide: it asks for a screenshot, then answers.
// A faux provider returns the responses listed below, in order.
// It runs the real harness and tools without contacting an LLM service.
const faux = fauxProvider({
    models: [
        {
            id: "faux-1",
            input: ["text", "image"],
            inputLimits: { images: { resize: { maxWidth: 1000 } } },
        },
    ],
});
const models = createModels();
models.setProvider(faux.provider);
faux.setResponses([
    fauxAssistantMessage([fauxToolCall("screenshot", {}, { id: "s" })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxText("Both look grey.")]),
]);

// One processor (Photon, in a worker thread) for the extension and the host's own input.
const images = await createNodePhotonImages();
const screenshot = defineTool({
    name: "screenshot",
    description: "Take a screenshot",
    // The schema describes and validates the arguments the model must supply.
    parameters: obj({}),
    execute: async () => ({
        output: [
            { type: "image", data: screenshotBytes.toString("base64"), mimeType: "image/png" },
        ],
    }),
});
const registry = createRegistry();
registry.install(defineExtension({ name: "screen", tools: [screenshot] }));
registry.install(createFitImagesExtension(images));
const harness = await Harness.open(new MemoryStorage(), { models, registry }, context);
const conversation = await harness.root(context, {
    agent: { model: { provider: "faux", modelId: "faux-1" } },
});

// The host fits the attached photo to the conversation model's limits before it submits the message.
const model = models.getModel("faux", "faux-1");
const photo = await fitImage(photoBytes, "image/png", imageLimits(model), images);
if (photo.kind === "omitted") {
    throw new Error(photo.note);
}
const text = ["Compare this photo with the screen.", ...photo.notes].join("\n");
const submission = await conversation.submit(
    { type: "input", content: [{ type: "text", text }, photo.image] },
    context,
);
const settled = await submission.wait(context);
console.log("status:", settled.status);

// What the transcript holds, and so what every later request replays.
for (const entry of [...(await conversation.entries({}, 20, undefined, context)).items].reverse()) {
    const message = entry.model?.[0];
    if (UserEntry.is(entry)) {
        if (message?.role !== "user") {
            throw new Error("Expected a user message in the input entry.");
        }
        const content = message.content;
        if (typeof content === "string") {
            continue;
        }
        for (const item of content) {
            console.log("user:", item.type === "image" ? size(item) : JSON.stringify(item.text));
        }
    }
    if (message?.role === "toolResult") {
        for (const item of message.content) {
            console.log(
                "tool result:",
                item.type === "image" ? size(item) : JSON.stringify(item.text),
            );
        }
    }
}
await harness.close(context);
