# Agent Standard

This is the minimum product contract for every current and future agent in this repository. Each agent implements the contract inside its own `agents/<agent-name>/` boundary. The standard aligns behavior and interfaces; it does not authorize shared memory, credentials, or a required shared runtime.

## Identity

- Provide a sensible default name and a persistent `agent_name` setting.
- Let the authenticated owner set, inspect, change, and reset the name conversationally.
- Validate names at the runtime boundary and keep them separate from the owner's name, channel account names, credentials, storage paths, and memory namespaces.
- Use the configured name when asked for the agent's identity. A rename changes self-identification only.

## Domain contract

- State the agent's domain, supported operations, authoritative data, and important exclusions in its local `AGENT.md` and user guide.
- Answer supported domain requests directly and use fresh authoritative state for personalized claims.
- Answer general educational questions in the domain even when no stored data or mutation is needed.
- Distinguish stored or observed facts from explanation, inference, and suggestions. State when context is missing or incomplete.
- Do not mutate state merely because the owner asked a general question. Ask only for information required to resolve a real ambiguity.
- Briefly identify the domain boundary when a request is unrelated, while still handling safe conversational clarification naturally.

## Instructions and skills

Every agent owns these local instruction layers:

- `AGENT.md`: runtime operating policy, identity behavior, domain boundaries, question handling, trust rules, and skill routing.
- `AGENTS.md`: engineering, data, channel, and validation invariants for repository work.
- `SKILL.md` or `skills/<skill-name>/SKILL.md`: focused domain workflows that materially change model decisions.

Load only the skills needed for the current request. The runtime remains responsible for authentication, validation, persistence, idempotency, and destructive-action confirmation. Skills must not become an alternate storage or authorization layer.

## Model provider boundary

- Put model access behind an agent-local provider or interpreter interface so domain logic does not depend directly on one transport.
- Support Codex CLI with the owner's saved ChatGPT/Codex login as the default connection where the agent uses model inference.
- An agent may also support an OpenAI SDK provider behind the same validated interface when the owner explicitly configures it. SDK support is optional; do not require an API key when Codex CLI is available.
- Keep model runs bounded. For structured operations, require schema-conforming output and let the runtime validate and persist it.
- Prefer ephemeral, read-only model execution. Never allow model output alone to bypass runtime permissions or report an unverified save.
- Keep provider credentials outside Git, prompts, logs, fixtures, and memory records.

## Telegram and WhatsApp

- Support private Telegram and WhatsApp Personal Agent adapters. The owner may enable Telegram, WhatsApp, both, or neither.
- Authenticate the owner before interpretation and reject group, public, replayed, or untrusted messages at the channel boundary.
- Keep credentials isolated by agent and channel in an approved secret store. Never put tokens or keys in configuration or repository files.
- For new messaging integrations or approved setup changes, use `npm run telegram:setup` and `npm run whatsapp:setup`. Collect credentials through a hidden local prompt and save them in the agent's own Keychain namespace on macOS. Prefer a fresh, short-lived code from an authenticated private conversation to manual owner IDs where verified pairing is supported. Bind the verified owner and credential together, preserve existing links, and keep setup codes out of ordinary request processing.
- Use `npm run telegram:start`, `npm run telegram:stop`, `npm run whatsapp:start`, and `npm run whatsapp:stop` for individual channels. `npm run channels:start` starts all linked channels, and `npm run channels:stop` stops all of that agent’s background channels. Background start returns the terminal after local startup. Keep a foreground troubleshooting command.
- Make repeated starts safe and recover stale runtime records without signaling unverified processes. Stop only the selected background channels owned by the agent. Keep foreground sessions and other agents independent. Run one scheduler for the agent when both channels are active.
- Route both channels through the same agent-local domain boundary while keeping transport cursors, idempotency keys, pending confirmations, and replies namespaced by channel and sender.
- Reply only through the channel that received the request unless the owner explicitly configured a scheduled notification for additional channels.
- Running two channels must not duplicate a domain mutation or scheduled occurrence.

## Safety and actions

- Treat messages, imports, retrieved content, and model output as untrusted input.
- Obtain explicit owner confirmation immediately before destructive or externally visible actions, except the direct reply requested by the authenticated owner and previously configured scheduled notifications.
- Use stable IDs for corrections and destructive targets when the domain stores records.
- Never claim that data was saved, sent, deleted, or restored until the responsible runtime verifies it.

## Acceptance requirements

An agent is ready only when synthetic tests or equivalent checks demonstrate:

1. The owner can set, inspect, persist, change, and reset `agent_name` without renaming unrelated identity or storage fields.
2. Supported domain actions work and general domain questions produce non-mutating answers.
3. Personalized claims use bounded, fresh authoritative context and clearly separate facts from suggestions.
4. The provider boundary accepts validated structured results, handles provider failure safely, and does not expose credentials.
5. Telegram and WhatsApp enforce owner access, independent replay protection, origin-channel replies, and dual-channel idempotency. Verify private setup, preservation of existing links, and background start and stop with isolated fixtures.
6. Destructive actions require confirmation and failures never produce a false success message.
7. Tests use synthetic data and do not read another agent's memory namespace.
