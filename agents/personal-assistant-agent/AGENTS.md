# Personal Assistant Agent instructions

- Follow the repository [Agent Standard](../../AGENT_STANDARD.md) and the current phase in [ROADMAP.md](ROADMAP.md).
- Keep this product standalone under its own agent directory. Use native Node.js, the macOS system tools, an agent-local Codex provider and the existing ignored memory convention. Never read another agent's memory or credentials.
- Keep authentication, operation validation, confirmations, persistence and delivery claims in the runtime. Use Google Calendar as the authority for synchronized events and Gmail as the authority for mailbox data.
- Authenticate private Telegram and WhatsApp owners before interpreting messages. Keep delivery credentials in this agent's Keychain namespace.
- Keep Gmail OAuth separate from Calendar consent. Route message content only to bounded read-only analysis. Validate generated citations, reply addresses and headers in the runtime. Require immediately prior origin approval and a persistent, per-target claim for a Gmail send. Resolve uncertain sends through a read-only Sent check.
- Keep research retrieval to bounded HTTPS reads of public pages, with validated destinations, no credentials and no forwarding of personal records. Research excerpts go only to the evidence model. Verify provenance before rendering. Reuse the shared private destination and delivery claims for owner-approved weekly reports.
- Serialize all state mutations with the same lock, and never put network I/O inside a state transaction. Validate failures and retries using synthetic data.
- Use the roadmap to record progress and limitations. Run npm test before claiming validation.
