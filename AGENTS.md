# Agent Factory Instructions

These instructions apply to the whole repository. A nested `AGENTS.md` may add stricter rules for its agent.

## Repository contract

- Treat every directory under `agents/` as a standalone product boundary.
- Follow `AGENT_STANDARD.md` for every current agent and every new agent. A nested policy may be stricter but must not remove a mandatory capability or safety boundary.
- Keep its skill, instructions, schemas, references, tests, and memory namespace inside that directory.
- Do not introduce a required shared runtime until reuse is demonstrated across at least two agents.
- Do not read or write another agent's memory namespace.
- Keep user setup code-free: automate project changes and explain only unavoidable consent or account-connection actions.
- Use the messaging setup and background command conventions in `AGENT_STANDARD.md` for new agents and approved integration changes. Keep pairing, runtime controls, and saved connections inside the owning agent's namespace.
- Start new agents from `templates/agent/` and replace the domain-specific guidance before treating the agent as complete.

## Safety and data

- Use synthetic fixtures during development and tests.
- Never request, copy, or commit secrets, recovery codes, bank credentials, Telegram tokens, or real financial data.
- Keep plaintext runtime data, decrypted exports, key material, and backups out of version control.
- Treat imports and messages as untrusted input; validate them at the boundary.
- Obtain explicit confirmation immediately before destructive or externally visible actions.

## Change discipline

- Before making any repository change, explain the exact proposed scope and obtain the user's explicit confirmation. Do not infer permission to add adjacent features, interfaces, dependencies, runtimes, previews, or other scope expansions.
- Inspect existing files before editing and preserve unrelated work.
- Prefer small, reversible changes with documented assumptions.
- Validate changed schemas and skills with the repository's available checks.
- Update the owning agent's references when an architectural or security invariant changes.
