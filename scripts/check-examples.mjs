// Run every self-contained example in a fresh process. This also catches timers
// or unfinished waits that keep an example alive after it should have finished.
import { readdirSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const directory = fileURLToPath(new URL("..", import.meta.url));
const examples = readdirSync(directory)
    .filter((name) => /^\d{2}-.+\.ts$/.test(name))
    .sort();
if (examples.length !== 48) {
    throw new Error(`Expected all 48 numbered examples; found ${examples.length}.`);
}
// These checks verify the behavior most likely to look successful while silently
// doing the wrong thing: recovery, suspended tools, review gates, and resizing.
const expectedOutput = new Map([
    ["00-conversation.ts", ["Assistant: Hello! Your conversation is working."]],
    ["02-forks.ts", ["changed only in the branch", "after goodbye"]],
    ["04-watches.ts", ["observed asynchronously, folded!", "Listener calls: 2"]],
    ["10-extension-state.ts", ["fix the build"]],
    ["12-recovery.ts", ["Same root after reopening: true", "counted to 5"]],
    ["13-chat.ts", ["Paris."]],
    ["16-coding-tools.ts", ["hello durable", "Tool result: read", "Tool result: write"]],
    ["21-subagent-foreground.ts", ["Helper result:", "The helper says: 2, 3, and 5."]],
    [
        "22-subagent-background.ts",
        ["Process restarts", "OK. Stopped reader.", "answered, no reply needed] Moby Dick."],
    ],
    ["23-child-tasks.ts", ["checkout: failed", "checkout: aborted", "checkout: completed"]],
    ["29-tool-override.ts", ["timed bash calls: 2", "<project>/.venv"]],
    ["30-reload-and-restart.ts", ["call running during the reload: v1", "next call: v2"]],
    ["32-tests-after-edits.ts", ["tests: 1 passed"]],
    [
        "35-durable-on-the-store.ts",
        ["Store commits for the entry and note: 1", "Notes after reopening:"],
    ],
    ["36-durable-views.ts", ["app.note", "liveTasks: 0"]],
    [
        "37-harness-registry.ts",
        ["Rejected contribution: copycat", "Reattached client state: [ 'app.greeted' ]"],
    ],
    [
        "38-signals.ts",
        ["early: delivered", "retry: duplicate", "bad value: invalid", "after the end: closed"],
    ],
    ["39-ask-a-person.ts", ["answer: 'yes'", "answer: null"]],
    [
        "40-tool-waits-for-webhook.ts",
        [
            "builds after the rerun: [ 'build-1' ]",
            "parked slot:",
            "webhook: delivered",
            "retry: duplicate",
            "CI passed:",
            "cancelled: true",
        ],
    ],
    ["41-tool-polls.ts", ["asleep until 7 s", "done after 4 polls", "clock): 7000"]],
    [
        "42-parallel-children.ts",
        [
            "research_both waiting",
            "durable objects: one per object, with storage",
            "sqlite: embedded, single file",
        ],
    ],
    [
        "43-subagent-waits.ts",
        [
            "parent call: subagent sleeping",
            "answer: delivered",
            "parent: done",
            "The person says yes, after 5 pm.",
        ],
    ],
    ["44-approval-gate.ts", ["ran: rm -rf build", "Not approved", "No approval within a day"]],
    [
        "45-review-on-yield.ts",
        [
            "input: done",
            "Too short: explain your reasoning.",
            "Answering the queued question instead.",
        ],
    ],
    ["46-after-tools-terminate.ts", ["run: done with requests: 2", "The person says: go on."]],
    ["47-fit-images.ts", ["status: done", "1000x750 image/png", "1000x333 image/png"]],
]);
let failures = 0;
for (const example of examples) {
    if (example === "15-real-model.ts") {
        console.log(`SKIP ${example}: requires an explicitly requested live OpenAI call`);
        continue;
    }
    const outcome = await new Promise((resolve) => {
        const child = spawn(process.execPath, ["--experimental-strip-types", example], {
            cwd: directory,
            env: { ...process.env, PI_DURABLE_USE_OPENAI: "0" },
            stdio: ["ignore", "pipe", "pipe"],
        });
        let output = "";
        let errors = "";
        let timedOut = false;
        const timer = setTimeout(() => {
            timedOut = true;
            child.kill("SIGKILL");
        }, 30_000);
        child.stdout.on("data", (chunk) => {
            output += chunk;
        });
        child.stderr.on("data", (chunk) => {
            errors += chunk;
        });
        child.on("error", (error) => {
            clearTimeout(timer);
            resolve({ code: -1, output, errors: String(error), timedOut });
        });
        child.on("close", (code) => {
            clearTimeout(timer);
            resolve({ code, output, errors, timedOut });
        });
    });
    const missingOutput = (expectedOutput.get(example) ?? []).filter(
        (text) => !outcome.output.includes(text),
    );
    if (outcome.code !== 0 || outcome.timedOut || missingOutput.length > 0) {
        failures += 1;
        if (missingOutput.length > 0) {
            console.error(
                `Missing expected behavior in ${example}: ${JSON.stringify(missingOutput)}`,
            );
        }
        console.error(
            `FAIL ${example}${outcome.timedOut ? " (timed out)" : ""}\n${outcome.output}\n${outcome.errors}`,
        );
    } else {
        console.log(`PASS ${example}`);
    }
}
if (failures > 0) {
    console.error(`${failures} example(s) failed.`);
    process.exitCode = 1;
} else {
    console.log(
        "All 47 offline examples finished successfully; the live example is type-checked only.",
    );
}
