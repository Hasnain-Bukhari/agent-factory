# Agent Factory

Agent Factory contains independent, local personal agents. Each agent owns its instructions, runtime, tests, integrations, and private data. The agents do not share a database, credentials, or memory.

## Choose an agent

| Agent | Use it for | Guide |
|---|---|---|
| Finance OS | Track income, expenses, budgets, goals, and investments with encrypted local records. | [Finance OS](agents/finance-os/README.md) |
| Knowledge Agent | Build learning programs, study reviewed sources, receive daily lessons, and track understanding. | [Knowledge Agent](agents/knowledge-agent/README.md) |
| Interview Preparation Agent | Turn interview requirements into preparation plans, practice and mock interviews, evidence-backed assessment, and debriefs. | [Interview Preparation Agent](agents/interview-preparation-agent/README.md) |

Use the linked guide for each agent's commands and optional channel setup. Interview Preparation Agent handles interview readiness; it does not search for jobs or submit applications.

[Job Search Agent](agents/job-search-agent/ROADMAP.md) is planned but has no runnable implementation yet. Its roadmap defines the work still to be built.

## Run locally

The agents require macOS, Node.js 22 or later, and a signed-in Codex CLI for model-backed features. The default provider uses the existing ChatGPT/Codex login; no OpenAI API key is required. Telegram and WhatsApp are optional and require separate account setup.

From the repository root, initialize the agent you want to use:

```sh
cd agents/interview-preparation-agent
npm run init
npm run chat -- --message "How should I structure a system design interview?"
```

For Knowledge Agent, use `cd agents/knowledge-agent && npm run init`. For Finance OS, use `cd agents/finance-os && node finance.mjs init`. Each guide explains its supported requests and command-line workflow. You can run an agent locally without connecting a messaging channel.

## Repository layout

```text
agent-factory/
├── AGENTS.md                 # Repository engineering and safety rules
├── AGENT_STANDARD.md         # Contract for every agent
├── templates/agent/          # Starter policies and checklist
└── agents/
    ├── finance-os/           # Finance OS product boundary
    ├── knowledge-agent/      # Knowledge Agent product boundary
    ├── interview-preparation-agent/
    └── job-search-agent/     # Planned agent roadmap
```

Each runnable agent directory contains its own `AGENT.md`, `AGENTS.md`, user guide, entry point, source, and synthetic tests. Private runtime data stays in its ignored memory namespace or, for Finance OS, its documented application-support location. Channel and encryption credentials stay in macOS Keychain.

## Safety and development

- Do not commit credentials, private records, exports, backups, or runtime memory.
- Authenticate channel messages and validate imports and model output before using them.
- Require explicit owner confirmation for destructive or externally visible actions.
- Keep agent changes inside the owning directory and use synthetic test data.

Before changing an agent, read [AGENTS.md](AGENTS.md), [AGENT_STANDARD.md](AGENT_STANDARD.md), and that agent's `AGENTS.md`. Run `npm test` in the changed agent directory. New agents start from `templates/agent/` and must replace the generic guidance with a specific domain contract before use.
