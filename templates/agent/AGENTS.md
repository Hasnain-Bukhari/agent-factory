# Domain Agent instructions

- Read the repository `AGENT_STANDARD.md` and preserve every mandatory capability and safety boundary.
- Keep this agent standalone under its own `agents/<agent-name>/` directory. Do not import from or write to another agent's directory or memory namespace.
- Define the precise domain, supported actions, authoritative state, exclusions, and skills before implementation is complete.
- Keep model access behind an agent-local provider boundary. Use Codex CLI saved login by default; add an SDK provider only when explicitly required and keep its credentials outside Git.
- Support private owner-only Telegram and WhatsApp adapters without sharing channel credentials or transport state.
- Use synthetic fixtures. Never add real user data, tokens, keys, login material, decrypted exports, or runtime backups.
- Validate untrusted inputs and model output at the runtime boundary. Require confirmation for destructive or externally visible actions.
- Test identity, domain actions, general domain questions, provider failure, both channel boundaries, replay protection, idempotency, and false-success prevention.
