# Agent Factory

Agent Factory is a repository for small, independent personal agents. Each agent is treated as its own product: it owns its instructions, implementation, configuration, tests, integrations, and private data boundary.

The repository currently contains **Finance OS** and **Knowledge Agent**. Both run locally on a Mac, use the existing ChatGPT/Codex login without an OpenAI API key, and support Codex, private Telegram, WhatsApp Personal Agent, or both messaging channels together.

## Project principles

- Keep each agent independent under `agents/<agent-name>/`.
- Keep setup simple and automate everything except unavoidable account consent.
- Store secrets and private runtime data outside Git.
- Validate messages and imports before using them.
- Require explicit confirmation for destructive or externally visible actions.
- Use synthetic fixtures in development and tests.
- Add shared infrastructure only after two agents demonstrate the same stable need.

## Repository structure

```text
agent-factory/
├── AGENTS.md                 # Repository-wide engineering and safety rules
├── AGENT_STANDARD.md         # Mandatory current and future agent contract
├── README.md                 # This project guide
├── templates/agent/          # Starter policies, skill, and acceptance checklist
└── agents/
    ├── finance-os/
    │   ├── AGENT.md          # Finance OS runtime operating policy
    │   ├── AGENTS.md         # Finance OS-specific implementation rules
    │   ├── SKILL.md          # Instructions Codex uses to operate Finance OS
    │   ├── README.md         # Complete user and operator guide
    │   ├── config.json       # Non-secret defaults
    │   ├── finance.mjs       # Command-line entry point
    │   ├── package.json
    │   ├── src/              # Finance, storage, and channel implementation
    │   ├── test/             # Synthetic automated tests
    │   └── memory/           # Private namespace; runtime contents are ignored
    └── knowledge-agent/
        ├── AGENT.md          # Knowledge Agent operating policy
        ├── AGENTS.md         # Agent-specific engineering rules
        ├── ROADMAP.md        # Living implementation record
        ├── README.md         # Complete user and operator guide
        ├── knowledge.mjs     # Command-line entry point
        ├── package.json
        ├── skills/           # Selectively loaded learning skills
        ├── src/              # Learning, persistence, automation, and channels
        ├── test/smoke.test.mjs
        └── memory/           # Private namespace; runtime contents are ignored
```

## Available agents

### Finance OS

[Finance OS](agents/finance-os/) is a local, single-user finance assistant with five focused capabilities:

- Income tracking
- Expense tracking and categorization
- Financial goals and allocations
- Monthly budgets
- Investment activity and valuations

It also supports summaries, corrections, preferences, encrypted backups, and optional Telegram and WhatsApp interfaces. Financial records are encrypted locally with AES-256-GCM, while encryption and channel credentials are held in macOS Keychain.

See the [Finance OS guide](agents/finance-os/README.md) for installation, channel setup, example requests, backups, deletion, troubleshooting, and limitations.

### Knowledge Agent

[Knowledge Agent](agents/knowledge-agent/) creates subject-independent learning programs, researches and reviews sources, provides grounded tutoring, tracks progress and open questions, writes permanent Markdown notes, retrieves relevant prior learning, and schedules daily agendas.

It stores operational state as JSON/JSONL and permanent notes as Markdown. Telegram and WhatsApp share the learner state while keeping transport cursors and replies isolated.

See the [Knowledge Agent guide](agents/knowledge-agent/README.md) for setup, learning commands, channel configuration, scheduling, storage, testing, and limitations.

## Quick start

Requirements:

- macOS
- Node.js 22 or later
- Codex or the ChatGPT desktop app with Codex enabled
- A ChatGPT/Codex login
- Telegram only when a Telegram interface is wanted
- WhatsApp Personal Agents and an Agent API key only when a WhatsApp interface is wanted

Initialize and test Finance OS:

```sh
cd agents/finance-os
node finance.mjs init
npm test
```

Initialize and test Knowledge Agent:

```sh
cd agents/knowledge-agent
npm run init
npm test
```

Open the repository in Codex and ask naturally, for example:

```text
Record an expense of 85 THB for coffee today.
Show my expenses this month by category.
Create an emergency-fund goal of 300,000 THB.
Create a 30-day learning program for distributed systems.
Research reliable material for my selected learning program.
```

Each agent supports Telegram only, WhatsApp only, or both channels:

| Mode | Start command after setup |
|---|---|
| Telegram only | `npm run telegram:start` |
| WhatsApp only | `npm run whatsapp:start` |
| Telegram and WhatsApp | `npm run channels:start` |

When both agents run simultaneously, each agent must have its own Telegram bot token and its own WhatsApp Personal Agent API key. Reusing one credential across two polling agents can cause conflicts. The same human may own every connection because credentials are isolated under separate `finance-os` and `knowledge-agent` Keychain services.

## Security and private data

Never commit any of the following:

- Telegram bot tokens
- WhatsApp Agent API keys
- OpenAI credentials or login files
- Encryption keys or recovery codes
- Decrypted exports or plaintext financial records
- Runtime data or private backups

The checked-in configuration contains only non-secret defaults. Finance OS runtime data is stored outside the repository by default at:

```text
~/Library/Application Support/Finance OS
```

Knowledge Agent runtime data stays in its ignored standalone namespace at `agents/knowledge-agent/memory/` by default.

The source can be kept in a private GitHub repository, but GitHub is not the runtime database and GitHub Actions is not a permanent messaging host.

## Developing an existing agent

Before changing an agent:

1. Read the repository `AGENTS.md` and the agent's nested `AGENTS.md`.
2. Keep changes inside the owning agent directory.
3. Preserve unrelated work and existing private-data boundaries.
4. Use synthetic data for tests.
5. Run the agent's checks before considering the change complete.

For Finance OS:

```sh
cd agents/finance-os
npm test
```

For Knowledge Agent:

```sh
cd agents/knowledge-agent
npm test
```

## Adding another agent

1. Read `AGENT_STANDARD.md` and copy the files from `templates/agent/` into a new lowercase kebab-case `agents/<agent-name>/` boundary.
2. Replace the template's generic domain text with a precise purpose, supported operations, exclusions, authoritative state, and focused skill routing.
3. Keep its source, schemas, references, tests, integrations, credentials, and memory namespace inside its directory.
4. Implement persistent conversational naming and an agent-local model provider boundary. Codex CLI saved login is the default; an SDK provider is optional behind the same validated interface.
5. Implement private owner-only Telegram and WhatsApp adapters so either, both, or neither can be enabled without duplicate mutations.
6. Complete `ACCEPTANCE.md` with synthetic tests, document private runtime and secret locations, and add the agent to this README.

The templates standardize product behavior without creating a central registry, shared memory, shared credentials, or a required shared runtime. Extract common runtime code only after its interface is stable and the affected agents retain independent data and security boundaries.
