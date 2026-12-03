# Interview Preparation Agent

Interview Preparation Agent is a local, single-user tool for preparing for technical and behavioral interviews. It keeps requirements, preparation work, practice responses, mock interviews, assessments, and real-interview feedback connected to their sources. It supports a general goal, one company, or several company processes at once while sharing preparation that genuinely overlaps.

It covers coding and algorithms, system design, backend engineering, distributed systems, cloud and platform engineering, AI and agentic engineering, behavioral and leadership interviews, and languages and frameworks. It does not search for jobs, submit applications, predict hiring decisions, impersonate you, or provide covert help during a live assessment.

## What you can do

- Import or record sourced interview requirements and link them to stable competencies.
- Create campaign-specific or shared preparation plans with deadlines and unfinished-work tracking.
- Inspect learning resources before assigning them to a plan.
- Run diagnostics and mock interviews, store raw answers, and assess them against a separate rubric.
- Review evidence before updating proficiency; finishing a task or feeling confident does not count as mastery.
- Record actual interview recollections and direct feedback, then review proposed plan or strategy changes.
- Review stale evidence and due resources without silently changing or deleting them.

General chat answers preparation questions without changing stored records. For a personalized question, start the message with `campaign:CAMPAIGN_ID` to provide bounded, current context from that campaign. Structured changes use the local CLI and explicit reviewed inputs; Telegram and WhatsApp chat do not save, delete, or archive domain records.

## Requirements and first run

Use macOS, Node.js 22 or later, and a signed-in Codex CLI for model-backed answers. The default provider uses the existing ChatGPT/Codex login and does not require an OpenAI API key. Telegram and WhatsApp are optional.

From this directory:

```sh
npm run init
npm run chat -- --message "How should I structure a system design interview?"
node interview-preparation.mjs help
```

`init` creates an empty private memory namespace. A general question does not create a campaign, competency, or evidence record. Inspect or change the agent's name separately:

```sh
node interview-preparation.mjs profile
node interview-preparation.mjs name:set --name "Interview Coach"
node interview-preparation.mjs name:reset
```

## Preparation workflow

The CLI accepts structured JSON with `--json` or `--input FILE`. It returns stable IDs to use in later commands. Use `node interview-preparation.mjs help` for the full command list; `schemas/` documents stored record and proposal shapes.

| Step | Main commands |
|---|---|
| Establish your starting point | `competency:create`, `competency:profile`, `evidence:add` |
| Capture interview needs | `requirement:add`, `requirement:groups`, `requirement:import` |
| Organize preparation | `campaign:create`, `campaign:transition`, `campaign:view` |
| Plan work | `plan:preview`, `plan:save --confirm`, `schedule:view`, `task-progress:record` |
| Practice | `exercise:create`, `diagnostic:preview`, `diagnostic:start --confirm`, `diagnostic:respond` |
| Run a mock | `rubric:create`, `mock:preview`, `mock:start --confirm`, `mock:turn` |
| Assess observed work | `assessment:preview`, `assessment:save --confirm`, `assessment:evidence:preview`, `assessment:evidence:save --confirm` |
| Debrief and adapt | `feedback:preview`, `feedback:save --confirm`, `adaptation:preview`, `adaptation:decide --confirm` |
| Review readiness | `reliability:review`, `reassessment:preview`, `knowledge-refresh:preview` |

For example, create a competency and inspect the resulting profile:

```sh
node interview-preparation.mjs competency:create --json '{"module":"system-design","name":"Capacity estimation","aliases":[]}'
node interview-preparation.mjs competency:profile
```

Preview commands do not persist their proposals. Save the exact reviewed JSON response to a file, then pass it to the matching save or start command with `--confirm` when required:

```sh
node interview-preparation.mjs plan:preview --input plan-input.json > reviewed-plan.json
node interview-preparation.mjs plan:save --input reviewed-plan.json --confirm
```

Plan input must reference an active campaign, linked requirements and competencies, a time budget, and deadlines where known. The runtime rejects stale previews and mismatched links. Practice completion, approved assessment findings, projected competency evidence, and proficiency updates remain separate steps.

To import requirements from another tool, explicitly select a versioned packet and its owner-supplied bindings:

```sh
node interview-preparation.mjs requirement:import --packet requirements-packet.json --bindings bindings.json
```

The agent validates the packet and never reads another agent's memory. Exact re-imports are harmless; a reused packet ID with changed content is rejected.

## Optional private messaging

Channel credentials are kept in the `interview-preparation-agent` macOS Keychain service, separate from repository files and other agents. Each channel accepts only the configured owner's private messages and replies on the originating channel.

For Telegram, create a dedicated bot and get your numeric Telegram user ID:

```sh
npm run telegram:setup -- --user-id YOUR_NUMERIC_USER_ID
npm run telegram:start
```

For an enabled WhatsApp Personal Agent account, obtain its creator ID and API key:

```sh
npm run whatsapp:setup -- --creator-id user:YOUR_CREATOR_ID
npm run whatsapp:start
```

The setup commands store credentials in Keychain. Run `npm run channels:start` only after configuring both channels; use the matching `telegram:stop`, `whatsapp:stop`, or `channels:stop` command to stop them. Live delivery depends on the connected accounts and has not been verified by the synthetic test suite.

To suppress an intentionally repeated request across the two channels, begin both messages with the same key, such as `[request:prep-001] Call yourself Interview Coach.` Use a new key for each distinct request. Identical conversational name changes are also deduplicated across channels for one minute.

## Data, recovery, and limits

Structured state is stored as JSON, event history as JSONL, and readable notes as Markdown under this agent's ignored `memory/` directory. Credentials stay in Keychain. Only an explicitly selected campaign question sends bounded private campaign excerpts to the model provider; ordinary general questions do not send stored campaign context.

Storage corruption stops affected operations instead of silently rolling back. Use `storage:recovery:preview` or `transport:recovery:preview` to inspect an available backup, then the matching `restore --confirm` command only after reviewing the exact preview. Stop both channels and reconcile recent activity before restoring transport replay state; a backup may omit recent requests.

Registry and audit files are written separately. If a command fails between those writes, the registry can contain a valid change without its audit entry. Inspect current state before retrying an uncertain mutation. Reliability schedules are owner-invoked local reviews; they do not run as background jobs or send notifications.

Run the synthetic regression suite with `npm test`. It covers local and channel boundaries, replay protection, confirmations, preparation workflows, recovery, and failure handling. It does not prove live Telegram or WhatsApp account delivery.
