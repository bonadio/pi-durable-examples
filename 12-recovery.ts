// 12: Recovery
// Run from the project root: npm run example -- 12-recovery.ts
//
// Close a harness while a task is unfinished, then open the same SQLite file.
// Each tick and its next checkpoint are saved together, so recovery continues
// without adding the same transcript tick twice.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, defineExtension, defineTask, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

const context = BACKGROUND_CONTEXT;
type CounterState = { phase: "tick"; nextNumber: number };
const Counter = defineTask<{ countTo: number }, CounterState, string>({
    name: "example.counter",
    version: 1,
    initial: () => ({ phase: "tick", nextNumber: 1 }),
    phases: {
        tick: async (task, runtime, taskContext) => {
            const number = task.state.checkpoint.nextNumber;
            await runtime.commit(async (tx) => {
                await tx.appendEntry(runtime.conversationId, { kind: "app.tick", data: number });
                if (number === task.input.countTo) {
                    return {
                        status: "terminal",
                        outcome: { status: "completed", result: `counted to ${number}` },
                    };
                }
                // This is a saved sleep, not setTimeout inside a running phase.
                // It still has the same deadline and next number after reopening.
                return {
                    status: "sleeping",
                    until: runtime.now() + 100,
                    checkpoint: { phase: "tick", nextNumber: number + 1 },
                };
            }, taskContext);
        },
    },
    abort: async (_task, runtime, taskContext) => {
        await runtime.commit(
            () => ({ status: "terminal", outcome: { status: "aborted" } }),
            taskContext,
        );
    },
});
const models = createModels();
const registry = createRegistry();
registry.install(defineExtension({ name: "counter", tasks: [Counter] }));
const directory = await mkdtemp(join(tmpdir(), "pi-durable-recovery-"));
const databasePath = join(directory, "agent.sqlite");

try {
    const firstStorage = await openNodeSqliteStorage(databasePath);
    const firstHarness = await Harness.open(firstStorage, { models, registry }, context);
    const conversation = await firstHarness.root(context);
    const rootId = conversation.id;
    const taskId = await conversation.commit(
        (tx) => tx.createTask(Counter, { countTo: 5 }, { ownership: { kind: "conversation" } }),
        context,
    );

    // Observe a committed checkpoint instead of guessing when to interrupt.
    const secondTickSaved = Promise.withResolvers<void>();
    const watch = await conversation.watch(context);
    watch.start(async (change) => {
        if (
            change.kind === "value" &&
            change.value.entries.some((entry) => entry.kind === "app.tick" && entry.data === 2)
        ) {
            secondTickSaved.resolve();
        }
    });
    try {
        firstHarness.resume();
        await secondTickSaved.promise;
    } finally {
        await watch.stop();
        // Close interrupts execution; it does not abort the durable task.
        await firstHarness.close(context);
    }

    const secondStorage = await openNodeSqliteStorage(databasePath);
    const secondHarness = await Harness.open(secondStorage, { models, registry }, context);
    try {
        const reopenedConversation = await secondHarness.root(context);
        console.log("Same root after reopening:", reopenedConversation.id === rootId);
        const savedTask = await secondHarness.getTask(taskId, context);
        console.log("Saved state before resuming:", savedTask?.state);

        // resume() starts unfinished work. waitForTask() would also start it.
        secondHarness.resume();
        const finished = await secondHarness.waitForTask(taskId, context);
        console.log("After reopening:", finished.state.outcome);
        const transcript = await reopenedConversation.entries(
            { order: "ascending" },
            20,
            undefined,
            context,
        );
        const ticks = transcript.items
            .filter((entry) => entry.kind === "app.tick")
            .map((entry) => entry.data);
        console.log("Saved ticks:", ticks);
        if (JSON.stringify(ticks) !== "[1,2,3,4,5]") {
            throw new Error("Recovery should save each tick once.");
        }
    } finally {
        await secondHarness.close(context);
    }
} finally {
    await rm(directory, { recursive: true, force: true });
}
