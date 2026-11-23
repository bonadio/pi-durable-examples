// 37: Harness and extension registries
// Run from the project root: npm run example -- 37-harness-registry.ts
//
// Plugins can contribute extensions to the application's registry. This file
// makes installation, conflict handling, restart, and watcher attachment explicit.
// No object-host lifecycle is needed to understand the harness lifecycle.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, defineExtension, defineTask, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
const context = BACKGROUND_CONTEXT;
const Greet = defineTask<
    null,
    {
        phase: "greet";
    },
    string
>({
    name: "example.greet",
    version: 1,
    initial: () => ({ phase: "greet" }),
    phases: {
        greet: async (_task, runtime, taskContext) => {
            await runtime.commit(async (tx) => {
                await tx.appendEntry(runtime.conversationId, {
                    kind: "app.greeted",
                    data: "hello",
                });
                return { status: "terminal", outcome: { status: "completed", result: "hello" } };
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
const Greeter = defineExtension({ name: "greeter", tasks: [Greet] });
const Copycat = defineExtension({ name: "copycat", tasks: [Greet] });
const models = createModels();
const directory = await mkdtemp(join(tmpdir(), "pi-durable-registry-"));
const databasePath = join(directory, "agent.sqlite");
try {
    const registry = createRegistry();
    for (const contribution of [Greeter, Copycat]) {
        try {
            registry.install(contribution);
            console.log("Installed:", contribution.name);
        } catch (error) {
            // Different extensions cannot claim the same task name. Keep the
            // accepted contribution and report the conflict to the application.
            console.log("Rejected contribution:", contribution.name, String(error));
        }
    }
    const storage = await openNodeSqliteStorage(databasePath);
    const harness = await Harness.open(storage, { models, registry }, context);
    try {
        const conversation = await harness.root(context);
        const watcher = await conversation.watch(context);
        console.log(
            "First client state:",
            watcher.value.entries.map((entry) => entry.kind),
        );
        const greetingObserved = Promise.withResolvers<void>();
        watcher.start(async (change) => {
            if (
                change.kind === "value" &&
                change.value.entries.some((entry) => entry.kind === "app.greeted")
            ) {
                console.log(
                    "Client received:",
                    change.value.entries.map((entry) => entry.kind),
                );
                greetingObserved.resolve();
            }
        });
        try {
            const taskId = await conversation.commit(
                (tx) => tx.createTask(Greet, null, { ownership: { kind: "conversation" } }),
                context,
            );
            const task = await harness.waitForTask(taskId, context);
            await greetingObserved.promise;
            console.log("Greeting:", task.state.outcome);
        } finally {
            await watcher.stop();
        }
    } finally {
        await harness.close(context);
    }
    // Code is installed again by the new process. State comes from SQLite.
    // Handles and watches belong to the old harness, so reacquire both.
    const nextRegistry = createRegistry();
    nextRegistry.install(Greeter);
    const nextStorage = await openNodeSqliteStorage(databasePath);
    const nextHarness = await Harness.open(
        nextStorage,
        { models, registry: nextRegistry },
        context,
    );
    try {
        const conversation = await nextHarness.root(context);
        const nextWatcher = await conversation.watch(context);
        console.log(
            "Reattached client state:",
            nextWatcher.value.entries.map((entry) => entry.kind),
        );
        await nextWatcher.stop();
    } finally {
        await nextHarness.close(context);
    }
} finally {
    await rm(directory, { recursive: true, force: true });
}
