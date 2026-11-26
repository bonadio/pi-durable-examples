// 14: System prompt sections
//
// Build instructions from named sections supplied by extensions.
// Change the working directory and inspect the resulting prompt change.
// Run from the project root: npm run example -- 14-system-prompt.ts
// This file is standalone: all model, extension, and harness setup is here.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import {
    type Conversation,
    createRegistry,
    defineExtension,
    Harness,
    MemoryStorage,
    SystemEntry,
    section,
    wrapSection,
} from "@earendil-works/pi-durable";

// Every asynchronous pi-durable call receives a cancellation context.
// BACKGROUND_CONTEXT never cancels; tool and task callbacks get their own context.
const context = BACKGROUND_CONTEXT;

// A faux provider returns the responses listed below, in order.
// It runs the real harness and tools without contacting an LLM service.
const faux = fauxProvider();
const models = createModels();
models.setProvider(faux.provider);
faux.setResponses([
    fauxAssistantMessage("Done."),
    fauxAssistantMessage("Done."),
    fauxAssistantMessage("Done."),
]);

// Prompt sections are rebuilt before each request. Before each model request, the sections of the
// conversation's selected extensions render the desired prompt, and only the
// difference to what the model already saw is appended to the transcript as a
// `pi.system` entry.
const Coding = defineExtension({
    name: "coding",
    sections: [
        // `tag: false` sends the text as is; by default it is wrapped in <key>...</key>.
        section("preamble", () => "You are a coding agent.", { tag: false }),
        // Sections see the environment built for this request, here its working directory.
        section("cwd", (input) => input.env?.cwd),
    ],
});
const AgentsMd = defineExtension({
    name: "agents-md",
    sections: [section("agents_md", () => "Run npm run check after changes.")],
});

// Another extension decorates a section by key without replacing it.
const Terse = defineExtension({
    name: "terse",
    wraps: [
        wrapSection("preamble", (preamble) => ({
            ...preamble,
            render: async (input, renderContext) =>
                `${await preamble.render(input, renderContext)} Be terse.`,
        })),
    ],
});
const registry = createRegistry();
registry.install(Coding);
registry.install(AgentsMd);
registry.install(Terse);

// The environment follows each conversation's agent `cwd`.
const env = ({ cwd = "/" }: { readonly cwd?: string }) => new NodeExecutionEnv({ cwd });
const harness = await Harness.open(new MemoryStorage(), { models, registry, env }, context);
const model = { provider: "faux", modelId: "faux-1" };
const conversationRoot = await harness.root(context, { agent: { model, cwd: "/repo" } });

// A subagent deselects AGENTS.md and gets its own instructions, rendered last
// as the `instructions` section.
const subagent = await harness.createConversation(
    {
        ownership: { kind: "ownerless" },
        agent: {
            model,
            cwd: "/repo",
            extensions: { remove: [AgentsMd] },
            instructions: "Only read; never edit files.",
        },
    },
    context,
);
async function systemEntries(conversation: Conversation) {
    const page = await conversation.entries({}, 20, undefined, context);
    return [...page.items]
        .reverse()
        .flatMap((entry) => (SystemEntry.is(entry) ? (entry.model ?? []) : []));
}
const submission = await conversationRoot.submit(
    { type: "input", content: "Fix the build." },
    context,
);
await submission.wait(context);
const submission2 = await subagent.submit({ type: "input", content: "Read the logs." }, context);
await submission2.wait(context);
console.log("root system prompt:", await systemEntries(conversationRoot));
console.log("subagent system prompt:", await systemEntries(subagent));

// When a section's output changes, the next request appends only the change.
await conversationRoot.configure({ cwd: "/repo/packages" }, context);
const submission3 = await conversationRoot.submit(
    { type: "input", content: "Now the package." },
    context,
);
await submission3.wait(context);
console.log("root system entries after cwd change:", await systemEntries(conversationRoot));
await harness.close(context);
