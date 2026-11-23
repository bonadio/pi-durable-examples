// 36: Committed views
// Run from the project root: npm run example -- 36-durable-views.ts
//
// A UI can read the current conversation and task graph, then watch changes.
// The application can derive a summary with ordinary JavaScript. This version
// does not require Chord objects, facets, or derived-state bindings.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import {
    createRegistry,
    defineExtension,
    defineTask,
    Harness,
    MemoryStorage,
} from "@earendil-works/pi-durable";
const context = BACKGROUND_CONTEXT;
const AddNote = defineTask<
    {
        text: string;
    },
    {
        phase: "write";
    },
    null
>({
    name: "example.add-note",
    version: 1,
    initial: () => ({ phase: "write" }),
    phases: {
        write: async (task, runtime, taskContext) => {
            // Both the transcript change and task completion are saved by this commit.
            await runtime.commit(async (tx) => {
                await tx.appendEntry(runtime.conversationId, {
                    kind: "app.note",
                    data: task.input.text,
                });
                return { status: "terminal", outcome: { status: "completed", result: null } };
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
registry.install(defineExtension({ name: "notes", tasks: [AddNote] }));
const harness = await Harness.open(new MemoryStorage(), { models, registry }, context);
try {
    const conversation = await harness.root(context);
    const view = await conversation.watch(context);
    const graph = await harness.watchTaskGraph(context);
    // These are committed snapshots, so a newly attached client can render
    // immediately. The graph lists live tasks, not a complete task history.
    function printSummary(label: string): void {
        const summary = {
            kinds: view.value.entries.map((entry) => entry.kind),
            liveTasks: Object.keys(graph.value.tasks).length,
        };
        console.log(label, summary);
    }
    printSummary("Initial state:");
    // Watch callbacks do not have to run for every commit if the consumer is
    // slow. Their values and operations catch the consumer up to committed state.
    const noteObserved = Promise.withResolvers<void>();
    view.start(async (change) => {
        if (change.kind !== "value") {
            return;
        }
        console.log(
            "Conversation frame:",
            change.value.entries.map((entry) => entry.kind),
        );
        if (change.value.entries.some((entry) => entry.kind === "app.note")) {
            noteObserved.resolve();
        }
    });
    graph.start(async (change) => {
        if (change.kind === "value") {
            console.log("Task graph frame:", Object.keys(change.value.tasks));
        }
    });
    try {
        const taskId = await conversation.commit(
            (tx) =>
                tx.createTask(
                    AddNote,
                    { text: "hello from a task" },
                    { ownership: { kind: "conversation" } },
                ),
            context,
        );
        await harness.waitForTask(taskId, context);
        await noteObserved.promise;
        printSummary("After the task:");
    } finally {
        await view.stop();
        await graph.stop();
    }
} finally {
    await harness.close(context);
}
