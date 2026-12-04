# Knowledge Agent

Knowledge Agent is a local, single-user learning companion. It creates personalized programs for arbitrary subjects, researches inspectable sources, provides grounded tutoring, remembers relevant learning, writes permanent Markdown notes, and schedules daily work.

It is standalone from Finance OS. The agents do not share runtime code, credentials, storage, or memory.

Its `AGENT.md` policy and selectively loaded local skills follow the repository `AGENT_STANDARD.md`.

## Features

- Owner-configurable conversational agent name, stored independently from the learner's name.
- Subject-independent programs with curriculum versions, monthly milestones, weekly objectives, and explicit numbered days
- Multiple active programs with isolated context and combined agenda planning
- Quick, standard, and deep research with direct retrieval and topic-specific resource selection
- Short grounded lessons with preparation, concrete practice, expected results and discussion
- Interactive five-question assessments, practical evidence labels, configurable thresholds and spaced revision
- Dated Markdown notes, final summaries, and selective historical-memory search
- Timezone-aware daily agendas and evening check-ins
- Full daily lesson material on demand, plus progress reports that ask for learner input
- Private Telegram and WhatsApp Personal Agent transports
- JSON, JSONL, and Markdown persistence without a database

## How it works

```text
Codex, Telegram, or WhatsApp request
                 │
                 ▼
       Knowledge Agent runtime
        ├─ selectively loads skills
        ├─ selects bounded context
        ├─ calls local Codex CLI
        └─ validates state changes
                 │
                 ▼
     JSON/JSONL state + Markdown notes
```

The agent-local model provider uses `codex exec` through the existing ChatGPT/Codex login. It does not use an OpenAI API key. Model runs are ephemeral and read-only; the runtime owns validation and persistence. An SDK provider may be added behind the same validated provider interface without changing learning persistence or channel behavior.

Telegram and WhatsApp use the same learner and program state. Incoming messages are answered only on their originating channel, and each transport keeps separate cursors and replay protection.

## Requirements

- macOS
- Node.js 22 or later
- ChatGPT desktop with Codex, or a compatible Codex CLI installation
- An active ChatGPT/Codex login
- Internet access for inference, research, and enabled messaging channels
- A Telegram bot when using Telegram
- WhatsApp Personal Agents enabled and an Agent API key when using WhatsApp

Knowledge Agent has no npm package dependencies and uses no database or vector store.

## Initial setup

From the repository root:

```sh
cd agents/knowledge-agent
npm run init
npm test
```

Runtime state is stored under `agents/knowledge-agent/memory/` by default and is ignored by Git. `KNOWLEDGE_AGENT_MEMORY_DIR` may be used for an intentionally separate local profile or tests.

## Using Knowledge Agent

The owner can manage the agent's conversational name naturally:

```text
Set your name to Study Guide.
What is your name?
Reset your name to the default.
```

The learner's `name` and the assistant's `agent_name` are separate profile fields. Renaming the assistant does not rename Telegram or WhatsApp accounts, credentials, files, or memory namespaces.

In the existing Knowledge Agent chat, describe a goal, your experience, your timeline and the time you have. For example:

```text
Build me a four-week distributed systems learning plan. I build backend services and have 45 minutes a day. Prioritize hands-on practice.
What should I study today?
I finished the learning resource and practical exercise.
Start assessment
```

Answer in conversation or prefix an ambiguous answer with `/answer`. Ask a side question or use `/ask` while an assessment is open. The next visit resumes the saved lesson or question. Say `Test my proficiency` when you can demonstrate a topic without doing the reading. Use `Finish rest day` when you are ready to leave a rest slot.

| Request | What it does |
| --- | --- |
| `Roadmap`, `roadmap week 1`, `roadmap coverage` | Show the days, a week's exercises and resource detail, or the teaching and assessment coverage. |
| `Progress`, `log 45 minutes`, `I missed a day` | Review state and revision, record actual study time, or carry unfinished work forward and update the forecast. |
| `Prepare next 3 lessons`, `refresh lesson`, `check curriculum` | Prepare or refresh reading, and check official requirements for changes. |
| `Lesson feedback: shorter labs please` | Save specific feedback for future lesson preparation. |
| `Thresholds 70 85` | Set this module's learning pass and mastery thresholds. |
| `/programs`, `switch to CKAD`, `pause CKAD`, `resume CKAD` | List and manage independent modules. `Complete CKAD` saves a final summary. `Archive CKAD` removes it from routine use. |

The full roadmap is saved to the program's `notes/roadmap.md`. Lessons with no verified reading display that status. The agent prepares the current lesson on demand and can prepare the next one while you assess. You can also request a small batch before studying. The four-month CKAD plan for an experienced engineer includes the reviewed CNCF v1.37 curriculum and the first week's reading. Later weeks get individual source checks as they approach.

Daily delivery is optional. In the channel you want to use, send `/daily setup PROGRAM`, then `/daily YYYY-MM-DD HH:MM`. Each scheduled delivery uses the earliest pending day and waits until the next local day to deliver a successor. A mentored day advances on a passing assessment. Programs created with the earlier plan format retain their explicit completion commands.

Use the same conversation from the local CLI with:


```sh
npm run chat -- --message "What should I study today?"
node knowledge.mjs help
```

Subjects are stored as program data and are never hardcoded into the agent.

## Telegram setup

1. Create a separate bot through Telegram's official `@BotFather` account.
2. Send the new bot a message and determine your numeric Telegram user ID from `message.from.id` in the Bot API updates response.
3. Save the token and owner ID:

```sh
npm run telegram:setup -- --user-id YOUR_NUMERIC_TELEGRAM_USER_ID
```

The hidden macOS Keychain prompt expects the complete Telegram bot token. To replace it later:

```sh
npm run telegram:setup -- --user-id YOUR_NUMERIC_TELEGRAM_USER_ID --replace-token
```

Start or stop Telegram independently:

```sh
npm run telegram:start
npm run telegram:stop
```

Only private messages from the configured owner ID are accepted.

## WhatsApp Personal Agent setup

This integration uses WhatsApp's official Personal Agent Platform. It does not use WhatsApp Web automation, a business webhook, or a browser session.

1. Create a personal agent in WhatsApp and obtain its Agent API key.
2. Save the key in macOS Keychain:

```sh
npm run whatsapp:setup
```

To replace the saved key:

```sh
npm run whatsapp:setup -- --replace-key
```

Start or stop WhatsApp independently:

```sh
npm run whatsapp:start
npm run whatsapp:stop
```

WhatsApp's Personal Agent API restricts the dedicated agent chat to its creator. Ordinary chats, groups, and contacts are not available to Knowledge Agent.

## Running one or both channels

After configuring the desired credentials:

| Mode | Start | Stop |
|---|---|---|
| Telegram only | `npm run telegram:start` | `npm run telegram:stop` |
| WhatsApp only | `npm run whatsapp:start` | `npm run whatsapp:stop` |
| Both channels | `npm run channels:start` | `npm run channels:stop` |

Both channel processes may run together safely. Replies stay on the channel where the request arrived.

Finance OS and Knowledge Agent may also run simultaneously, but each must have its own Telegram bot token and its own WhatsApp Personal Agent API key. Reusing one token or key for two running agents can produce polling conflicts. Knowledge Agent credentials use the `knowledge-agent` macOS Keychain service; Finance OS uses `finance-os`.

## Scheduling and delivery selection

Configure automation from either channel:

```text
/schedule 08:00 20:00 60
```

The arguments are agenda time, evening-check-in time, and combined daily learning minutes. Use `/schedule status` to inspect automation or `/schedule off` to disable both agenda and lesson schedules. The commands above configure the optional legacy agenda and evening check-in; per-program full lessons use `/daily`.

Only one channel sends scheduled messages, preventing duplicate agendas when both processes run. Send this from the channel that should receive future scheduled messages:

```text
/delivery here
```

Ordinary interactive replies continue to work independently on both channels.

## Storage and security

- `memory/profile.json` stores the compact learner profile.
- `memory/programs/<program-id>/` isolates each roadmap, lesson assignment, answered question, assessment, revision, time log, source note and conversation history.
- `memory/automation.json` stores scheduling, delivery, and channel replay state.
- Telegram and WhatsApp credentials stay in macOS Keychain.
- Runtime files, logs, PIDs, notes, and backups under `memory/` are ignored by Git.
- Retrieved pages and messages are treated as untrusted input.
- Research rejects private/local network targets, unsafe redirects, unsupported content, and oversized responses.
- Destructive or externally visible actions require explicit confirmation, except for the direct reply requested by the authenticated owner.

Never commit bot tokens, WhatsApp API keys, Codex login data, private learning history, or runtime memory.

## Development and verification

Run the single essential smoke suite:

```sh
npm test
```

It covers the 112-day CKAD plan, official competency coverage, verified and provisional resources, interactive assessment, failed-attempt adaptation, restart, concurrent answers and module isolation. The existing suite checks storage recovery, notes, automation, authorization and Telegram/WhatsApp independence.

## Current limitations

- The Mac must remain powered on, awake, online, and signed into Codex for messaging and scheduled delivery.
- Sleep is handled through bounded same-day catch-up; stale daily messages are not replayed indefinitely.
- Research quality depends on accessible sources. Inaccessible pages and videos without inspected transcripts remain unverified.
- The agent can review redacted commands, artifacts or output and check the syntax of submitted JSON locally. It does not execute learner-provided commands or treat claimed results as independently validated.
- The CKAD practice assumes a compatible kind cluster and kubectl. Later labs that exercise Ingress, NetworkPolicy or metrics also need a local controller, compatible CNI or metrics service respectively.
- Scheduled delivery targets one selected channel at a time, although interactive use works on both.
- Live Telegram and WhatsApp delivery requires the owner's credentials and cannot be verified with synthetic fixtures alone.
