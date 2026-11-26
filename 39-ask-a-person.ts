// 39: Ask a person
//
// Save a wait for a typed answer and a deadline.
// Simulate both an answer on time and an expired question using a manual clock.
// Run from the project root: npm run example -- 39-ask-a-person.ts
// This file is standalone: all model, extension, and harness setup is here.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { obj, str } from "@earendil-works/pi-schema";
import {
    createRegistry,
    defineExtension,
    defineSignal,
    defineTask,
    Harness,
    MemoryStorage,
    type TaskId,
    type Wake,
} from "@earendil-works/pi-durable";

// Every asynchronous pi-durable call receives a cancellation context.
// BACKGROUND_CONTEXT never cancels; tool and task callbacks get their own context.
const context = BACKGROUND_CONTEXT;
const HOUR = 60 * 60 * 1000;

// The Harness clock, moved by hand so the deadline comes without waiting four hours.
let clock = Date.UTC(2026, 10, 9, 9);
const Answer = defineSignal({ name: "example.answer", version: 1, schema: obj({ text: str() }) });

// What shows the question to a person (an inbox, a card, a chat bridge) keeps its own record of it: Durable stores
// no description of what a sleep waits for, only its keys and deadline.
const inbox = new Map<TaskId, string>();
const AskPerson = defineTask<
    {
        question: string;
    },
    | {
          phase: "ask";
      }
    | {
          phase: "answered";
      },
    {
        answer: string | null;
    }
>({
    name: "example.ask-person",
    version: 1,
    initial: () => ({ phase: "ask" }),
    phases: {
        ask: async (task, runtime, ctx) => {
            inbox.set(runtime.taskId, task.input.question);
            // Sleep until the answer arrives or four hours pass, whichever comes first.
            await runtime.commit(
                () => ({
                    status: "sleeping",
                    signals: [Answer.key("answer")],
                    until: runtime.now() + 4 * HOUR,
                    checkpoint: { phase: "answered" },
                }),
                ctx,
            );
        },
        answered: async (task, runtime, ctx) => {
            inbox.delete(runtime.taskId);
            // `signal` when answered, `expired` when the deadline came first.
            const state = await runtime.readSignal(Answer, "answer", ctx);
            const answer = state !== undefined && "value" in state ? state.value.text : null;
            console.log(`  [ask] woke: ${task.state.wake?.reason}, read: ${JSON.stringify(state)}`);
            await runtime.commit(
                () => ({
                    status: "terminal",
                    outcome: { status: "completed", result: { answer } },
                }),
                ctx,
            );
        },
    },
    abort: (_task, runtime, ctx) =>
        runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
});

// A host that wakes the process itself, as a Durable Object alarm does: it is told when work needs a process.
const wakes: Wake[] = [];
const registry = createRegistry();
registry.install(defineExtension({ name: "ask", tasks: [AskPerson] }));
const harness = await Harness.open(
    // MemoryStorage is temporary. Use SQLite or JSONL when state must survive a restart.
    new MemoryStorage(),
    { models: createModels(), registry, now: () => clock, onWake: (wake) => wakes.push(wake) },
    context,
);
const conversation = await harness.root(context);
const ask = (question: string) =>
    conversation.commit(
        (tx) => tx.createTask(AskPerson, { question }, { ownership: { kind: "conversation" } }),
        context,
    );
const asleep = async (id: TaskId) => {
    while ((await harness.getTask(id, context))?.state.status !== "sleeping") {
        await new Promise((r) => setTimeout(r, 1));
    }
    await new Promise((r) => setTimeout(r, 1));
};

// 1. Answered in time.
const first = await ask("Deploy to production?");
harness.resume();
await asleep(first);
console.log("inbox:", [...inbox.values()]);

// Nothing runs: no process needed until the deadline, four hours from now.
const firstWake = harness.wake();
if (firstWake.at === undefined) {
    throw new Error("An unanswered question should have a deadline.");
}
console.log("wake while asleep:", firstWake, "deadline in", (firstWake.at - clock) / HOUR, "h");
console.log("deliver:", await harness.signal(first, Answer, "answer", { text: "yes" }, context));
console.log("result:", (await harness.waitForTask(first, context)).state.outcome);

// 2. Nobody answers. The host's alarm fires at the deadline and resumes the Harness.
const second = await ask("Delete the staging database?");
await asleep(second);
console.log("inbox:", [...inbox.values()]);
const secondWake = harness.wake();
if (secondWake.at === undefined) {
    throw new Error("The second question should also have a deadline.");
}
clock = secondWake.at;
harness.resume();
console.log("result:", (await harness.waitForTask(second, context)).state.outcome);

// The key expired with the deadline: a late answer is refused.
console.log(
    "late deliver:",
    await harness.signal(second, Answer, "answer", { text: "yes" }, context),
);

// onWake runs in a microtask after the commit that changed the value.
await new Promise((r) => setTimeout(r, 1));
console.log("last onWake:", wakes.at(-1));
await harness.close(context);
