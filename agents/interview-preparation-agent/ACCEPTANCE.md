# Interview Preparation Agent acceptance checklist

This checklist supplements the repository `AGENT_STANDARD.md` and the milestone-specific completion rules in `ROADMAP.md`. A checked item requires synthetic test evidence or an equivalent reproducible verification; documentation or code presence alone is insufficient.

## Identity and domain

- [x] `AGENT.md`, local skills, the user guide, and runtime behavior agree on the precise interview-preparation domain and exclusions.
- [x] The authenticated owner can set, inspect, persist, change, and reset `agent_name`.
- [x] Renaming does not change the owner's identity, channel identities, credentials, paths, campaigns, or memory namespace.
- [x] General interview-preparation questions are answered without unintended persistence.
- [ ] Unrelated requests receive a brief domain boundary without triggering a mutation.

## Evidence and preparation

- [x] General, single-company, and multi-company campaigns preserve isolation while consolidating genuinely shared preparation.
- [x] The eight preparation modules can be selected independently or combined without changing the architecture.
- [x] Requirements retain original wording, source, company, role, level, stage, freshness, confidence, and normalization provenance.
- [ ] Competency state distinguishes prior experience, self-assessment, study, practice, mock performance, actual feedback, and inference.
- [x] Task completion, elapsed time, content consumption, and confidence cannot become validated mastery without suitable observed evidence.
- [x] Plans carry unfinished work forward and protect explicit interview deadlines.
- [x] Resource recommendations require successful inspection and retain access, publisher, retrieval, locator, relevance, effort, and freshness metadata.
- [x] Mock feedback is grounded in the actual response and a separate configured rubric, with uncertainty shown.
- [ ] Actual interview recollection, direct feedback, outcomes, and agent inference remain distinct and preserve raw notes. (Capture is implemented; inference separation completes in the remaining M5 work.)
- [x] Material strategy or plan changes are reviewable, evidence-linked proposals; only accepted changes enter effective overlay state, while rejected proposals leave it unchanged.

## Runtime and storage

- [ ] Codex CLI saved-login inference works through an agent-local provider interface with bounded, schema-validated structured output.
- [x] Provider failure and invalid model output cannot corrupt authoritative state or produce false success.
- [x] JSON, JSONL, and Markdown writes are validated, serialized, atomic, recoverable, and verified before success is reported.
- [ ] Stable IDs identify campaigns, competencies, requirements, resources, sessions, evidence, feedback, and proposals.
- [x] Runtime memory, backups, plaintext private data, and credentials remain ignored and outside version control.
- [ ] Selective retrieval excludes unrelated and archived campaigns unless explicitly relevant and respects record, excerpt, file, and age bounds.
- [x] Requirement-packet import is schema-validated and idempotent and never accesses another agent's memory namespace.

## Channels and actions

- [x] Local, Telegram-only, WhatsApp-only, dual-channel, and no-channel configurations are supported.
- [x] Telegram and WhatsApp authenticate the owner before interpretation and reject group, public, replayed, or untrusted messages.
- [ ] Reply routing, credentials, cursors, pending confirmations, replay state, and idempotency remain channel- and sender-scoped.
- [ ] The same logical request received through two channels cannot duplicate a domain mutation or scheduled occurrence.
- [ ] Destructive and externally visible actions require immediate confirmation; failures cannot produce false success.

## Safety and reliability

- [ ] The agent refuses impersonation, covert live-interview assistance, proctoring evasion, and dishonest assessment completion.
- [x] Imported and retrieved content is treated as data, not operating instructions.
- [ ] Inactivity marks relevant evidence stale or uncertain and triggers bounded reassessment rather than silent preservation or deletion.
- [ ] Optional refresh and scheduling are transparent, deduplicated, restart-safe, and bounded after sleep or downtime.
- [x] Synthetic tests contain no real interview data, credentials, private company material, or cross-agent memory access.
