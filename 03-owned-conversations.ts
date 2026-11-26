// 03: Owned conversations
// Run from the project root: npm run example -- 03-owned-conversations.ts
//
// Tasks can own helper conversations. Ownership lets an abort reach the work
// started by a task. Store the task, child, and application registry together.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import {
    type ConversationId,
    createRegistry,
    defineDoc,
    defineExtension,
    defineTask,
    Harness,
    MemoryStorage,
} from "@earendil-works/pi-durable";

const context = BACKGROUND_CONTEXT;

// This small supervisor finishes immediately. Example 22 adds a supervisor
// that delivers requests and reports a background helper's answers.
const Supervisor = defineTask<null, { phase: "ready" }, null>({
    name: "example.supervisor",
    version: 1,
    initial: () => ({ phase: "ready" }),
    phases: {
        ready: async (_task, runtime, taskContext) => {
            await runtime.commit(
                () => ({
                    status: "terminal",
                    outcome: { status: "completed", result: null },
                }),
                taskContext,
            );
        },
    },
    abort: async (_task, runtime, taskContext) => {
        await runtime.commit(
            () => ({ status: "terminal", outcome: { status: "aborted" } }),
            taskContext,
        );
    },
});

const Helpers = defineDoc<{
    agents: Record<string, { conversationId: ConversationId; requestId: string }>;
}>({
    kind: "example.helpers",
    version: 1,
    scope: "conversation",
    history: "latest", // We only need the current helper directory.
    fork: "initial", // A fork starts with no helpers belonging to the parent.
    initial: () => ({ agents: {} }),
    checkpointWhen: () => false,
});

const models = createModels();
const registry = createRegistry();
registry.install(defineExtension({ name: "supervisors", tasks: [Supervisor] }));
const harness = await Harness.open(new MemoryStorage(), { models, registry }, context);

try {
    const conversationRoot = await harness.root(context);
    const setup = await conversationRoot.commit(async (tx) => {
        // A background task belongs to the conversation, but ordinary aborts
        // and waits for the conversation to be idle leave it alone.
        const supervisorId = await tx.createTask(Supervisor, null, {
            ownership: { kind: "conversation" },
            background: true,
        });
        const child = await tx.createConversation({
            ownership: { kind: "task", taskId: supervisorId },
        });
        const helpers = await tx.doc(Helpers, conversationRoot.id);
        helpers.agents.researcher = {
            conversationId: child.id,
            requestId: `researcher:first-message:${supervisorId}`,
        };
        return { supervisorId, childId: child.id };
    }, context);

    console.log("Supervisor task:", setup.supervisorId);
    console.log("Owned conversation:", setup.childId);
    console.log("Helper directory:", await harness.snapshot(Helpers, conversationRoot.id, context));

    // Waiting starts the scheduler and runs the registered task code.
    const supervisor = await harness.waitForTask(setup.supervisorId, context);
    console.log("Supervisor outcome:", supervisor.state.outcome);
} finally {
    await harness.close(context);
}
