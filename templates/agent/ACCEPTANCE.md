# Agent acceptance checklist

- [ ] The agent has a precise domain and exclusions in `AGENT.md`, its skill, and its user guide.
- [ ] The authenticated owner can set, inspect, persist, change, and reset `agent_name`.
- [ ] Renaming does not change the owner's profile, channel identities, credentials, paths, or memory namespace.
- [ ] Supported domain actions use validated runtime operations and verified persistence.
- [ ] General domain questions are answered without unintended state changes.
- [ ] Personalized answers use fresh bounded authoritative context and distinguish facts from suggestions.
- [ ] Codex CLI saved-login inference works through an agent-local provider boundary.
- [ ] Any optional SDK provider implements the same validated boundary and keeps credentials outside Git.
- [ ] Telegram-only, WhatsApp-only, both-channel, and no-channel configurations are supported.
- [ ] Both channel adapters authenticate the owner before interpretation and reject replayed or public messages.
- [ ] Reply routing, cursors, pending confirmations, and idempotency remain channel- and sender-scoped.
- [ ] Destructive and externally visible actions require confirmation; failures cannot produce false success.
- [ ] Synthetic tests pass without reading real data or another agent's memory.
