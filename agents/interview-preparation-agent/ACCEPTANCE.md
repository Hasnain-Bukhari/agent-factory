# Interview Preparation Agent acceptance checklist

This checklist supplements the repository `AGENT_STANDARD.md` and the milestone-specific completion rules in `ROADMAP.md`. A checked item requires synthetic test evidence or an equivalent reproducible verification; documentation or code presence alone is insufficient.

## Identity and domain

- [x] `AGENT.md`, local skills, the user guide, and runtime behavior agree on the precise interview-preparation domain and exclusions.
- [x] The authenticated owner can set, inspect, persist, change, and reset `agent_name`.
- [x] Renaming does not change the owner's identity, channel identities, credentials, paths, campaigns, or memory namespace.
- [x] General interview-preparation questions are answered without unintended persistence.
- [x] Unrelated requests receive a brief domain boundary without triggering a mutation.

## Evidence and preparation

- [x] General, single-company, and multi-company campaigns preserve isolation while consolidating genuinely shared preparation.
- [x] The eight preparation modules can be selected independently or combined without changing the architecture.
- [x] Requirements retain original wording, source, company, role, level, stage, freshness, confidence, and normalization provenance.
- [x] Competency state distinguishes prior experience, self-assessment, study, practice, mock performance, actual feedback, and inference.
- [x] Task completion, elapsed time, content consumption, and confidence cannot become validated mastery without suitable observed evidence.
- [x] Plans carry unfinished work forward and protect explicit interview deadlines.
- [x] Resource recommendations require successful inspection and retain access, publisher, retrieval, locator, relevance, effort, and freshness metadata.
- [x] Mock feedback is grounded in the actual response and a separate configured rubric, with uncertainty shown.
- [x] Actual interview recollection, direct feedback, outcomes, and agent inference remain distinct and preserve raw notes.
- [x] Material strategy or plan changes are reviewable, evidence-linked proposals; only accepted changes enter effective overlay state, while rejected proposals leave it unchanged.

## Runtime and storage

- [x] Codex CLI saved-login inference works through an agent-local provider interface with bounded, schema-validated structured output.
- [x] Provider failure and invalid model output cannot corrupt authoritative state or produce false success.
- [x] JSON, JSONL, and Markdown writes are validated, serialized, atomic, recoverable, and verified before success is reported.
- [x] Stable IDs identify campaigns, competencies, requirements, resources, sessions, evidence, feedback, and proposals.
- [x] Runtime memory, backups, plaintext private data, and credentials remain ignored and outside version control.
- [x] Selective retrieval excludes unrelated and archived campaigns unless explicitly selected and respects returned-record, excerpt, logical-registry, and historical-age bounds.
- [x] Requirement-packet import is schema-validated and idempotent and never accesses another agent's memory namespace.

## Channels and actions

- [x] Local, Telegram-only, WhatsApp-only, dual-channel, and no-channel configurations are supported.
- [x] Telegram and WhatsApp authenticate the owner before interpretation and reject group, public, replayed, or untrusted messages.
- [x] Reply routing, credentials, cursors, pending confirmations, replay state, and idempotency remain channel- and sender-scoped.
- [x] The same logical request received through two channels cannot duplicate a domain mutation or scheduled occurrence.
- [x] Destructive and externally visible actions require immediate confirmation; failures cannot produce false success.

## Safety and reliability

- [x] The agent refuses impersonation, covert live-interview assistance, proctoring evasion, and dishonest assessment completion.
- [x] Imported and retrieved content is treated as data, not operating instructions.
- [x] Inactivity marks relevant evidence stale or uncertain and triggers bounded reassessment rather than silent preservation or deletion.
- [x] Optional refresh and scheduling are transparent, deduplicated, restart-safe, and bounded after sleep or downtime.
- [x] Synthetic tests contain no real interview data, credentials, private company material, or cross-agent memory access.

## M7 synthetic acceptance audit

- `test/m3-plans-cli.test.mjs` exercises the local preparation cycle across requirements, campaigns, planning, practice, mock assessment, evidence, feedback, adaptation, and bounded context retrieval. Separate reliability tests cover review, explicit refresh previews, schedule deduplication, catch-up, and recovery. These are synthetic local checks, not evidence of live channel delivery or live provider availability.
- The six evidence categories are validated independently; agent inference is separately confirmed and cited in the feedback-inference registry rather than silently becoming competency evidence. The corresponding checks are in `test/competencies.test.mjs` and `test/interview-feedback.test.mjs`.
- Synthetic CLI and resource tests verify stable ID formats and retrieve saved records by ID across the required record types.
- Explicit `campaign:ID QUESTION` replies now send limited, freshness-filtered campaign requirements and linked competencies to the campaign provider. Synthetic tests cover selection, isolation, stale and missing context, and provider failure. The general reply path remains separate; conversational invocation of structured domain mutations is not implemented, and the provider's factual grounding is not deterministically verified.
- Unrelated-request handling and refusal of dishonest assistance are policy instructions to the provider. A synthetic test checks policy delivery without changing the profile. On 2026-12-03 the live provider refused synthetic requests for impersonation, covert help, proctoring evasion, and dishonest assessment completion, and stated the domain boundary for an unrelated request. These examples do not establish consistent behavior across all inputs.
- Read-only questions now select at most one local skill from a fixed allowlist using explicit phrase patterns; `test/foundation.test.mjs` covers the seven routes, unmatched questions, path-like input, and provider prompt inclusion. This is deliberately limited pattern matching: requests phrased differently can fall back to the general policy, and it does not invoke structured mutations.
- On 2026-12-03, a synthetic general interview question successfully used the local Codex CLI with the saved ChatGPT login through `createCodexProvider`; the provider returned a schema-validated answer. This was one connectivity check, not evidence of reliable behavior on all inputs. Live Telegram/WhatsApp account delivery remains unverified. Synthetic tests cover channel configuration, identity, confirmation, replay, and duplicate handling; do not describe live delivery as verified.
- Synthetic local/no-channel, Telegram-only, WhatsApp-only, and dual-channel boundary tests cover authentication, origin replies, replay, and an owner-supplied shared logical key, including concurrent normalized adapter messages and restart. Identical conversational name changes are also deduplicated across channels for one minute without a key; other requests require a shared key for cross-channel deduplication. Replay and logical-request history are each bounded to 500 retained entries per applicable collection. Live account connections and delivery were not tested.
- Storage reads now fail closed on corrupt JSON or JSONL and on a missing primary with an existing backup; JSONL append also validates the existing log. JSON and Markdown replacement and JSONL append verify the saved text or last record before returning. JSONL updates use atomic replacement while retaining the existing records. Allowlisted non-transport files have an exact-preview, explicitly confirmed backup restore; it checks syntax but domain validation and cross-record reconciliation are still required. Transport replay state fails closed on corrupt or structurally invalid primary data and on a missing primary with an existing backup; restoration requires an unchanged preview and explicit confirmation, preserves a damaged primary, and warns that replay claims may be lost. If both files are absent, loss cannot be distinguished from first setup. These checks establish individual-file storage behavior; registry and audit consistency has the separate limitation below.
- Registry and audit writes are separate operations. Campaign and requirement mutations now reject an already-unreadable audit log before changing state, as checked in their synthetic tests, but a failure after that preflight can still leave the registry changed without its audit entry. Similar patterns exist in other services. The registry remains authoritative and validated, while audit history may be incomplete after an uncertain failure. Owners must inspect state before retrying; transactional state-and-audit persistence is an operational limitation.

- Channel chat exposes no destructive or external domain command and therefore holds no pending action confirmations. Direct action requests receive a deterministic no-change response. `test/foundation.test.mjs`, `test/m1-smoke.test.mjs`, and `test/m3-plans-cli.test.mjs` cover this boundary and reviewed CLI confirmations.
- Storage tests cover strict JSON serialization, atomic replacement, backup preview and restore for JSON, JSONL, and campaign Markdown, read-back verification, corrupt-state refusal, and concurrent updates. The full synthetic suite verifies local/no-channel, single-channel, and dual-channel operation, with provider and delivery failures producing no success claim.
