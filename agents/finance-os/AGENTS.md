# Finance OS instructions

- Follow the repository `AGENT_STANDARD.md`; keep `AGENT.md`, `SKILL.md`, the user guide, runtime behavior, and synthetic tests aligned with it.
- Scope is limited to income, expenses, goals, budgets, investments, and confirmed preferences.
- Keep the encrypted local store authoritative and this agent independent of other agents.
- Use synthetic data in development and tests. Never commit financial data, credentials, tokens, or keys.
- Preserve integer minor units, source currencies, authenticated encryption, atomic writes, and write locking.
- Keep messaging adapters channel-neutral at the finance boundary: namespace idempotency and pending confirmations by channel and sender, and reply only through the adapter that received the message.
- Keep Telegram tokens and WhatsApp Agent API keys in macOS Keychain; never place credentials in configuration, logs, tests, or repository files.
- Require confirmation before record deletion, restore, or external transmission. Never report a save before persistence verifies.
- Keep implementation and documentation small; do not add ledgers, MCP servers, dashboards, registries, migration frameworks, or enterprise accounting.
