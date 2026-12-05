# Interview Preparation Agent

Interview Preparation Agent is a local, single-user tool for preparing for technical and behavioral interviews. It keeps requirements, preparation work, practice responses, mock interviews, assessments, and real-interview feedback connected to their sources. It supports a general goal, one company, or several company processes at once while sharing preparation that genuinely overlaps.

Its 12 independent tracks cover algorithms, live coding, system design, backend, distributed systems, databases, cloud, platform and DevOps, frontend and full-stack, AI and agentic AI, behavioral and leadership, and technical communication.

## What you can do

- Import or record sourced interview requirements and link them to stable competencies.
- Create campaign-specific or shared preparation plans with deadlines and unfinished-work tracking.
- Inspect learning resources before assigning them to a plan.
- Run diagnostics and mock interviews, store raw answers, and assess them against a separate rubric.
- Review evidence before updating proficiency; finishing a task or feeling confident does not count as mastery.
- Record actual interview recollections and direct feedback, then review proposed plan or strategy changes.
- Review stale evidence and due resources without silently changing or deleting them.

Use the same conversational commands from the local CLI or an authenticated private Telegram or WhatsApp channel. Existing reviewed records and packet imports remain available through the structured CLI. `campaign:CAMPAIGN_ID QUESTION` consults bounded requirements and competency context from a selected existing campaign.

## Requirements and first run

Use Node.js 22 or later. Model-backed plans, discovery and feedback use a signed-in Codex CLI. The catalog, progress and local scheduling work with the provider offline. Optional Telegram and WhatsApp setup uses macOS Keychain.

From this directory:

```sh
npm run init
npm run chat -- --message "/coach"
node interview-preparation.mjs help
```

`init` creates an empty private memory namespace. A general question does not create a campaign, competency, or evidence record. Inspect or change the agent's name separately:

```sh
node interview-preparation.mjs profile
node interview-preparation.mjs name:set --name "Interview Coach"
node interview-preparation.mjs name:reset
```

## Daily coaching

Send any of these messages through `npm run chat -- --message "MESSAGE"` or an enabled private channel.

1. **Start a plan.** Say “I want to prepare for a senior software engineer coding and DSA interview in one month.” The agent confirms the goal, duration, and time budget before it creates anything. Reply **yes** in the same chat to create and activate the plan.
2. **Prepare today.** Ask “What should I prepare today?” When you finish the first task, say “I’ve done today’s task.” The agent names the topic and offers a brief mock. Reply **yes**, then type your answer normally. The agent records completion after the answer and reports readiness separately. Reply **no** to leave the task open.
3. **Review regularly.** Say “Review the last week,” “Review the last two weeks,” or “Review the last month.” The agent gives the date range and asks one question at a time using study or practice recorded in the last 7, 14, or 30 days, including today. During a mock, say “Give me a hint” or “End the mock” as needed.

| Goal | Message |
|---|---|
| Set experience and preferences | `/coach-profile level senior`, `/coach-profile years 9`, `/coach-profile skills C#, .NET, TypeScript, AWS`, `/coach-profile markets Japan, Singapore, Germany, Netherlands, Ireland, New Zealand` |
| Set time and career direction | `/coach-profile minutes 60`, `/coach-profile timezone Asia/Bangkok`, `/coach-profile roles Staff Engineer, Platform Engineer` |
| Manage a track | `/tracks`, `/track activate design`, `/track prioritize design 5`, `/track pause design`, `/track resume design`, `/track complete design` |
| Preview a roadmap manually | `/plan 12 weeks \| senior backend \| 60`, then `/accept ROADMAP_ID` |
| Work on a specific day | `/today`, `/today 25` or `/plan day backend 12` |
| Learn, revise and log study | `/learn kubernetes-scheduling`, `/revise kubernetes-scheduling`, `/done kubernetes-scheduling \| Insight` |
| Inspect and discuss reading | `/research Kubernetes scheduling`, `/source HTTPS_URL` or `/reading kubernetes-scheduling \| What determines feasibility?` |
| Get reading for a custom roadmap | `/plan research 7 days \| PUBLIC TOPIC` checks Day 1. Use `/research TOPIC_KEY \| PUBLIC QUERY` to attach reading to another unit. |
| Prepare for a company | `/company add NAME \| YYYY-MM-DD \| ROLE \| JD or recruiter notes`, `/company`, `/company view PROCESS_ID` |
| Incorporate recruiter updates | `/company date PROCESS_ID \| YYYY-MM-DD`, `/company stage PROCESS_ID \| Recruiter confirmed a design round`, `/company intake PROCESS_ID \| New notes` |
| Research public company information | `/company research PROCESS_ID \| PUBLIC COMPANY QUERY` |
| Practice or run a strict mock | `/mock practice api-retries`, `/mock strict design`, `/mock quick distributed-transactions` or `/mock company PROCESS_ID`. Then use `/answer YOUR RESPONSE`, `/hint`, or `/finish`. |
| Read a progress summary and check for stale references | `/review` or `/review 90` |

An accepted roadmap has a time budget, weekly objectives, milestones, and an exercise and completion check for each day. The first day samples current ability. Later days include implementation, changed constraints, revision and timed rehearsal. Today's schedule allocates one budget across active tracks and companies, favors near interviews and recurring weaknesses, and records shared study once. Company views identify the original intake and keep recruiter-reported stages distinct from role-specific practice suggestions and public material.

Daily study and observed performance have separate records. Interview-ready practice requires independent answers with sufficient observed rubric coverage. Advanced and expert levels require repeated evidence from distinct samples. Levels describe the practiced topic. Real hiring decisions and broader career capability involve additional evidence.

## Reviewed records and imports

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

State stays in the agent's ignored `memory/` directory. Conversational state is in `coaching.json`, and completed raw mock transcripts are opened by ID from `coaching-sessions/`. Existing reviewed registries and their event history remain available. Today can include approved tasks from those registries. The conversational company dashboard uses its own intake records, so the structured packet workflow remains available for existing campaigns.

Model-backed coaching includes only the material needed for the requested operation, such as the current mock answers or an explicitly submitted job description. Public research sends the entered public query and opens public HTTPS pages with bounded retrieval. Use it for material suitable for public search. A research result requires readable section text. A video, PDF or JavaScript-only page may need a readable transcript or text version.

Storage corruption stops affected operations instead of silently rolling back. Use `storage:recovery:preview` or `transport:recovery:preview` to inspect an available backup, then the matching `restore --confirm` command only after reviewing the exact preview. Stop both channels and reconcile recent activity before restoring transport replay state; a backup may omit recent requests.

Registry and audit files are written separately. If a command fails between those writes, the registry can contain a valid change without its audit entry. Inspect current state before retrying an uncertain mutation. Reliability schedules are owner-invoked local reviews; they do not run as background jobs or send notifications.

Run the synthetic regression suite with `npm test`. It covers local and channel boundaries, replay protection, confirmations, preparation workflows, recovery, and failure handling. It does not prove live Telegram or WhatsApp account delivery.

## Maintenance roadmap

- Run `/review` after a pause or periodically. It shows recent practice, recurring gaps and readings that need a new check. Older observations stay available, and fresh diagnostics reestablish current readiness.
- Use `/research PUBLIC TOPIC` to compare updates in a technical area, then accept a new roadmap when the goal or recommended approach changes. The starter catalog records its review date, and failed live checks retain their prior provenance.
- Existing reliability schedules run on explicit invocation. Keep changes to the runtime, skills and catalog in the repository's reviewed change process.
