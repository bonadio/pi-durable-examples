# Readable pi-durable examples

I found the examples in pi-durable packages/durable/test/examples hard to follow
because they use session and some other conventions different from the post
in [Pi Durable](https://earendil.com/posts/pi-durable/) which I found clearer.

I asked codex to recreate them using the same convention as the pi-durable post

## Install and run

Use Node.js 24 or newer. SQLite examples use Node's built-in SQLite support.

```bash
cd ./pi-durable-examples
npm ci
npm run example -- 00-conversation.ts
npm run example -- 12-recovery.ts
npm run check
```

`npm run check` type-checks every example, checks formatting, and runs all 47 offline
examples in separate processes. It checks key results as well as process exit and
puts a time limit on each run. It skips the live OpenAI example.

The dependencies are pinned to pi-durable **1.6.0** and installed from npm.
This directory runs independently of a Pi source checkout.

## Reading order

1. **00, 13, 01, 02**: one chat turn, saved answers, documents, and forks.
2. **05, 06, 10, 14, 16**: the registry, configuration, extensions, prompts, and tools.
3. **11, 12, 23**: durable task phases, recovery, and ownership.
4. **19, 20, 21, 22**: queued messages, clients, and helper conversations.
5. **38–46**: signals, external waits, approvals, and hooks that continue or stop a run.

The table below covers every original topic with the same filename and number.

## The objects you will see

| Name                     | What it means                                                                            |
| ------------------------ | ---------------------------------------------------------------------------------------- |
| `storage`                | Where records are saved. Memory is temporary; SQLite and JSONL survive closing.          |
| `harness`                | Opens that storage and runs conversations and tasks.                                     |
| `models`                 | The model providers the application has registered.                                      |
| `registry`               | This process's extension code. Reinstall it after a restart.                             |
| `conversation` or `root` | A handle to a transcript and its saved agent configuration.                              |
| `submission`             | A particular request. `submit()` saves it; `wait()` waits for its result.                |
| `entry`                  | An immutable transcript record. `settled.answer` identifies the saved answer entry.      |
| `document`               | Typed application JSON edited inside a commit.                                           |
| `tx`                     | The transaction callback argument. Its writes are saved together, or discarded together. |
| `api`                    | The operations available during a tool call or hook.                                     |
| `runtime`                | The operations available during a durable task phase.                                    |
| `context`                | Cancellation for an operation. `BACKGROUND_CONTEXT` never cancels.                       |

For example, these are deliberately separate steps:

```ts
const submission = await conversation.submit({ type: "input", content: "Hello" }, context);
const settled = await submission.wait(context);
```

Check `settled.status` before reading its answer. A request can end unanswered.
Waiting for a submission and waiting for an entire conversation to be idle are
different: background work can continue after the main answer.

## Models and external services

The offline examples use pi-ai's `fauxProvider()`, a scripted model. It returns the
listed responses while the **real harness, scheduler, storage, and tools** run.
Those responses illustrate a sequence; they do not make an intelligent decision
about a prompt you change.

Example **15** uses a real OpenAI model when `OPENAI_API_KEY` is set:

```bash
export OPENAI_API_KEY="your-key"
# Optional: choose another model available to your account.
export PI_DURABLE_OPENAI_MODEL="gpt-6.1-sol"
npm run example -- 15-real-model.ts
```

Examples **17, 18, and 22** also support OpenAI when you explicitly set
`PI_DURABLE_USE_OPENAI=1`; they use the scripted provider by default.
Example 15 only needs the API key. The check runner never opts into live requests.

Payment, CI, job, approval, and human-inbox services are small local simulations.
Their maps stand in for external services; they are not production integrations.
Real external effects need stable idempotency keys or their own durable storage.
A saved memo alone cannot atomically guarantee an external effect happened once.
The recovery demos interrupt execution by closing and reopening a harness in one
process; they do not kill the operating-system process.

Coding examples use temporary directories and local tools. A working directory is
not a filesystem security boundary. Example 28 demonstrates choosing a directory
per conversation, not container isolation. Most examples remove their temporary
files. Example 18 deliberately leaves its SQLite/JSONL files for inspection and
prints their path to stderr.

## API spelling and deliberate simplifications

The article and the local source checkout use some APIs that differ from the
published 1.6.0 package. These examples target the installed package consistently:

| Concept                                             | Spelling in these runnable examples                               |
| --------------------------------------------------- | ----------------------------------------------------------------- |
| Tool argument schema                                | `obj`, `str`, and other builders from `@earendil-works/pi-schema` |
| Tool result for the model                           | `{ output: [{ type: "text", text: "..." }] }`                     |
| Submit inside an existing transaction               | `conversation.submit(tx, draft)`                                  |
| Read a delivered signal                             | Check `state !== undefined && "value" in state`                   |
| Sleep a tool without keeping its invocation running | Return `{ sleep: { signals, until, checkpoint } }`                |
| Wait for owned tasks from a tool                    | Return `{ wait: { on, policy, checkpoint } }`                     |
| Watch committed state                               | `conversation.watch()` or `harness.watchDoc()`                    |
| Document storage snapshots                          | `checkpointWhen` is required; `false` keeps saved edits as deltas |

Every example uses `Harness.open()`; none constructs a low-level Session.
Conversations are created and forked through handles, except inside an atomic tool
or task commit where ownership and application state must be saved together.

Examples **35–37** replace the originals' Chord object/host/facet scaffolding with
explicit harness code. They demonstrate the corresponding storage, view, and
registry lifecycles. Example 35 uses a document for application state instead of a
separate Chord object's table. Example 36 uses ordinary watches and a JavaScript
summary instead of Chord's batched derived sources. Example 37 explicitly reopens
the harness and reattaches a client instead of delegating recovery to an object host.

Example **16** uses a small temporary project instead of requiring a separate
1 GB test file. Example **47** reads two small compressed grey PNG fixtures, so
PNG encoding details do not obscure the image-fitting lesson.

## All examples

| File                                                             | What to look for                                                            |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------- |
| [00-conversation.ts](00-conversation.ts)                         | Open storage through a Harness and get its root conversation.               |
| [01-documents.ts](01-documents.ts)                               | Keep application state next to a conversation transcript.                   |
| [02-forks.ts](02-forks.ts)                                       | Branch a conversation at a specific transcript entry.                       |
| [03-owned-conversations.ts](03-owned-conversations.ts)           | Create a background supervisor task and a conversation it owns.             |
| [04-watches.ts](04-watches.ts)                                   | Read a document once, then listen for committed changes.                    |
| [05-harness.ts](05-harness.ts)                                   | Install an extension in a registry before opening the harness.              |
| [06-configuration.ts](06-configuration.ts)                       | Choose a model, extensions, and tools per conversation.                     |
| [07-harness-conversations.ts](07-harness-conversations.ts)       | Write a typed transcript entry with a conversation handle.                  |
| [08-context.ts](08-context.ts)                                   | Store messages and application-only entries in a transcript.                |
| [09-registry-reload.ts](09-registry-reload.ts)                   | Replace an installed extension under the same name.                         |
| [10-extension-state.ts](10-extension-state.ts)                   | Let a todo tool update a conversation document.                             |
| [11-tasks.ts](11-tasks.ts)                                       | Split a payment into named phases with saved checkpoints.                   |
| [12-recovery.ts](12-recovery.ts)                                 | Save an unfinished task in a SQLite database and close the harness.         |
| [13-chat.ts](13-chat.ts)                                         | Use a scripted model to answer one user message.                            |
| [14-system-prompt.ts](14-system-prompt.ts)                       | Build instructions from named sections supplied by extensions.              |
| [15-real-model.ts](15-real-model.ts)                             | Register OpenAI explicitly using an API key.                                |
| [16-coding-tools.ts](16-coding-tools.ts)                         | Give tools a local execution environment and a temporary project.           |
| [17-print.ts](17-print.ts)                                       | Submit a prompt supplied on the command line.                               |
| [18-json.ts](18-json.ts)                                         | Watch a conversation before starting a run.                                 |
| [19-inbox.ts](19-inbox.ts)                                       | Keep one answer busy while several more messages arrive.                    |
| [20-late-join.ts](20-late-join.ts)                               | Start a tool before attaching a second client.                              |
| [21-subagent-foreground.ts](21-subagent-foreground.ts)           | Let a tool create a child conversation that it owns.                        |
| [22-subagent-background.ts](22-subagent-background.ts)           | Keep named helper conversations alive across the main agent turns.          |
| [23-child-tasks.ts](23-child-tasks.ts)                           | Start several payment tasks owned by one checkout task.                     |
| [24-compaction.ts](24-compaction.ts)                             | Use a small context window to trigger background summaries.                 |
| [25-coding-agent.ts](25-coding-agent.ts)                         | Combine coding tools, a prompt extension, and a local environment.          |
| [26-plan-mode.ts](26-plan-mode.ts)                               | Offer only reading and plan submission while planning.                      |
| [27-reviewer.ts](27-reviewer.ts)                                 | Give a reviewer its own model, instructions, directory, and read tool.      |
| [28-sandbox-per-conversation.ts](28-sandbox-per-conversation.ts) | Store each conversation directory in an application document.               |
| [29-tool-override.ts](29-tool-override.ts)                       | Replace bash for conversations that select a virtual environment extension. |
| [30-reload-and-restart.ts](30-reload-and-restart.ts)             | Reload tool code while an invocation is still running.                      |
| [31-transcript.ts](31-transcript.ts)                             | Keep client history while the watched conversation window moves.            |
| [32-tests-after-edits.ts](32-tests-after-edits.ts)               | Schedule a test task after a run that changed a file.                       |
| [33-turn-limit-and-continue.ts](33-turn-limit-and-continue.ts)   | Stop a run after a configured number of tool rounds.                        |
| [34-submit-in-commit.ts](34-submit-in-commit.ts)                 | Check a visitor and admit their steer in the same commit.                   |
| [35-durable-on-the-store.ts](35-durable-on-the-store.ts)         | Open a harness over StoreStorage alongside an application table.            |
| [36-durable-views.ts](36-durable-views.ts)                       | Observe conversation state and task state from the harness.                 |
| [37-harness-registry.ts](37-harness-registry.ts)                 | Install contributed extensions and report conflicting task names.           |
| [38-signals.ts](38-signals.ts)                                   | Deliver a typed value to a durable task by task ID and signal key.          |
| [39-ask-a-person.ts](39-ask-a-person.ts)                         | Save a wait for a typed answer and a deadline.                              |
| [40-tool-waits-for-webhook.ts](40-tool-waits-for-webhook.ts)     | Start an idempotent CI build and save a wait for its webhook.               |
| [41-tool-polls.ts](41-tool-polls.ts)                             | Save a tool checkpoint between status checks of a slow job.                 |
| [42-parallel-children.ts](42-parallel-children.ts)               | Start two named nested calls without waiting for either one.                |
| [43-subagent-waits.ts](43-subagent-waits.ts)                     | Notify the parent tool when a child submission settles.                     |
| [44-approval-gate.ts](44-approval-gate.ts)                       | Use a beforeTool hook to wait for approval of specific arguments.           |
| [45-review-on-yield.ts](45-review-on-yield.ts)                   | Run a review task before accepting the model final answer.                  |
| [46-after-tools-terminate.ts](46-after-tools-terminate.ts)       | Ask a person whether to continue after each tool round.                     |
| [47-fit-images.ts](47-fit-images.ts)                             | Resize an attached image before submitting it.                              |

## JSON example options

```bash
npm run example -- 18-json.ts --ops --storage memory "Inspect this directory"
npm run example -- 18-json.ts --state --storage sqlite "Inspect this directory"
npm run example -- 18-json.ts --state --storage jsonl "Inspect this directory"
```

`--ops` prints the initial view followed by committed operations. `--state` prints
new entries and live state. Storage paths go to stderr, leaving stdout as JSON lines.
