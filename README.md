# Agent Factory

Agent Factory contains personal agents you run locally on your Mac. Each agent is a standalone product with its own instructions, skills, runtime, integrations, tests, and private data. The [Agent Standard](AGENT_STANDARD.md) defines common requirements for identity, validated model output, private channel access, and action approvals. Each runtime keeps its own storage and credentials.

## Choose an agent

| Agent | Use it for | Guide |
|---|---|---|
| Finance OS | Track income, expenses, budgets, goals, and investments with encrypted local records. | [Finance OS](agents/finance-os/README.md) |
| Knowledge Agent | Build learning programs, study reviewed sources, receive daily lessons, and track understanding. | [Knowledge Agent](agents/knowledge-agent/README.md) |
| Interview Preparation Agent | Turn interview requirements into preparation plans, practice and mock interviews, evidence-backed assessment, and debriefs. | [Interview Preparation Agent](agents/interview-preparation-agent/README.md) |
| Personal Assistant Agent | Organize tasks, reminders, daily plans, deadlines, and trips. Add Calendar or Gmail when needed, and include an approved Interview Preparation schedule handoff. | [Personal Assistant Agent](agents/personal-assistant-agent/README.md) |

Use the linked guide for each agent's commands and optional channel setup. Interview Preparation Agent handles interview readiness; it does not search for jobs or submit applications.

[Job Search Agent](agents/job-search-agent/ROADMAP.md) is planned but has no runnable implementation yet. Its roadmap defines the work still to be built.

## Run locally

The agents require macOS, Node.js 22 or later, and a signed-in Codex CLI for model-backed features. The default provider uses your existing ChatGPT/Codex login. Telegram and WhatsApp are optional and require separate account setup.

From the repository root, start with the Personal Assistant.

```sh
cd agents/personal-assistant-agent
npm run init
npm run chat -- --message "Show my daily plan"
```

For Interview Preparation Agent and Knowledge Agent, open the respective agent directory and run `npm run init`. For Finance OS, use `cd agents/finance-os && node finance.mjs init`. Each linked guide lists its chat commands, validation steps, and optional connections. Local use is available before you connect a messaging channel.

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
    ├── personal-assistant-agent/
    └── job-search-agent/     # Planned agent roadmap
```

Each runnable agent directory contains its own `AGENT.md`, `AGENTS.md`, user guide, entry point, source, and synthetic tests. Private runtime data stays in the agent's ignored memory directory or, for Finance OS, its documented application-support location. Channel and encryption credentials stay in macOS Keychain.

## Safety and development

- Do not commit credentials, private records, exports, backups, or runtime memory.
- Authenticate channel messages and validate imports and model output before using them.
- Require explicit owner confirmation for destructive or externally visible actions.
- Keep agent changes inside the owning directory and use synthetic test data.

Before changing an agent, read [AGENTS.md](AGENTS.md), [AGENT_STANDARD.md](AGENT_STANDARD.md), and that agent's `AGENTS.md`. Run `npm test` in the changed agent directory. New agents start from `templates/agent/` and must replace the generic guidance with a specific domain contract before use.
