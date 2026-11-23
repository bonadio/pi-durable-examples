// 16: Coding tools
// Run from the project root: npm run example -- 16-coding-tools.ts
//
// CodingTools supplies read, write, edit, and bash. The model requests tools;
// the harness runs them in the execution environment and stores their results.

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import {
    fauxAssistantMessage,
    fauxProvider,
    fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import {
    createRegistry,
    defineExtension,
    Harness,
    hook,
    ToolResultEntry,
    ToolTask,
} from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { openNodeJsonlStorage } from "@earendil-works/pi-durable/storage/jsonl/node";
import { CodingTools } from "@earendil-works/pi-durable/tools";

const context = BACKGROUND_CONTEXT;
const directory = await mkdtemp(join(tmpdir(), "pi-durable-coding-"));
await writeFile(join(directory, "notes.txt"), "hello world\n");

// Scripted responses make the tool sequence reproducible without an API key.
const scriptedModel = fauxProvider();
scriptedModel.setResponses([
    fauxAssistantMessage(fauxToolCall("read", { path: "notes.txt" }), { stopReason: "toolUse" }),
    fauxAssistantMessage(
        fauxToolCall("edit", {
            path: "notes.txt",
            edits: [{ oldText: "world", newText: "durable" }],
        }),
        { stopReason: "toolUse" },
    ),
    fauxAssistantMessage(
        fauxToolCall("write", { path: "summary.txt", content: "Updated the greeting.\n" }),
        { stopReason: "toolUse" },
    ),
    fauxAssistantMessage(fauxToolCall("bash", { command: "cat notes.txt" }), {
        stopReason: "toolUse",
    }),
    fauxAssistantMessage("The file now greets durable."),
]);
const models = createModels();
models.setProvider(scriptedModel.provider);

// A wrapper or hook can observe tools. Here a before/after hook measures each
// call. The measurements are process-local diagnostics, not durable app state.
const startTimes = new Map<string, number>();
const Timing = defineExtension({
    name: "timing",
    hooks: [
        hook(ToolTask, {
            beforeTool: (call) => {
                startTimes.set(call.id, Date.now());
                return undefined; // Allow the tool to run.
            },
            afterTool: (call) => {
                const started = startTimes.get(call.id);
                if (started !== undefined) {
                    console.log(`${call.name} took ${Date.now() - started} ms`);
                    startTimes.delete(call.id);
                }
                return undefined; // Keep the tool's original result.
            },
        }),
    ],
});
const registry = createRegistry();
registry.install(CodingTools);
registry.install(Timing);

try {
    // JSONL stores records in files. Keep them separate from the example project.
    const storage = await openNodeJsonlStorage(join(directory, "history"), context);
    const env = ({ cwd }: { cwd?: string }) => new NodeExecutionEnv({ cwd: cwd ?? directory });
    const harness = await Harness.open(storage, { models, registry, env }, context);
    try {
        const conversation = await harness.root(context, {
            agent: { model: { provider: "faux", modelId: "faux-1" }, cwd: directory },
        });
        const submission = await conversation.submit(
            { type: "input", content: "Greet durable instead." },
            context,
        );
        const settled = await submission.wait(context);
        if (settled.status !== "done") {
            throw new Error(`The coding run failed: ${JSON.stringify(settled)}`);
        }
        const transcript = await conversation.entries(
            { order: "ascending" },
            30,
            undefined,
            context,
        );
        for (const entry of transcript.items) {
            const message = entry.model?.[0];
            if (ToolResultEntry.is(entry) && message?.role === "toolResult") {
                console.log("Tool result:", message.toolName, message.content);
            }
        }
        console.log("File:", await readFile(join(directory, "notes.txt"), "utf8"));
    } finally {
        await harness.close(context);
    }
} finally {
    await rm(directory, { recursive: true, force: true });
}
