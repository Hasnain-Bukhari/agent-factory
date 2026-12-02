# Interview Preparation Agent

Interview Preparation Agent is a planned local, single-user companion for evidence-backed technical and behavioral interview preparation. It will support general preparation, one company, or several simultaneous company processes while sharing common work and preserving company-specific requirements, stages, timelines, notes, and feedback.

## Current status

M1 through M4 and the first two M5 slices are implemented and synthetically verified. The runtime supports general, single-company, and multi-company campaign lifecycles with strict scope isolation, shared-work views, correction-aware requirement links, confirmed archival, and audit history. Owner-selected versioned requirement packets can be imported with explicit local competency bindings, strict validation, idempotent replay, and tamper detection. It can preview a bounded, evidence-aware preparation-plan proposal without persistence and save that exact reviewed proposal only after explicit confirmation. Public learning-resource candidates can be safely inspected, cited, assigned to approved plan tasks, stored with freshness metadata, and explicitly refreshed. Approved plans remain immutable while a separate progress history records completion, deferral, reopening, and remaining effort. Combined schedules deduplicate genuinely shared preparation, and unfinished work moves only through a fresh, deadline-safe proposal confirmed by the owner. Module-aware exercises and bounded diagnostics cover all eight preparation modules. Reviewed one-question and full-session mock configurations preserve raw transcripts while keeping interviewer behavior separate from immutable rubric definitions. Completed diagnostics and mocks can be assessed against a separate rubric using exact stored excerpts, explicit uncertainty, runtime-calculated weighted scores, and confirmed immutable findings. Approved findings can then be projected into competency evidence through another exact, confirmed proposal. Proficiency remains a separate update and can improve only from active, non-stale, non-low-confidence observed evidence with a matching source and reference. Actual interview debriefs preserve separately typed recollection, direct feedback, outcomes, and interview-stage changes with exact wording and provenance through a confirmed immutable record. Feedback-linked plan and strategy adaptations now require exact entry citations and an explicitly confirmed accept or reject decision. Only accepted actions enter effective overlay state; rejected proposals remain traceable without changing it. Background automation, scheduled refresh, and later roadmap capabilities remain unavailable.

See `ROADMAP.md` for the governing sequence and `ACCEPTANCE.md` for verification requirements.

## Intended capabilities

- Owner-configurable agent identity that remains separate from user and channel identity.
- General, single-company, and multi-company preparation campaigns.
- Coding and data structures and algorithms, system design, backend engineering, distributed systems, cloud and platform engineering, AI and agentic engineering, behavioral and leadership, and languages and frameworks.
- Sourced requirement intake and consolidation with original wording and provenance preserved.
- An evidence-backed competency profile that distinguishes self-report, study, practice, mock performance, and actual interview feedback.
- Preparation plans that share common work, preserve company-specific work, carry unfinished tasks forward, and respect deadlines.
- Inspected learning resources with access, relevance, freshness, and citation metadata.
- Configurable mock interviews with interviewer behavior separated from assessment rubrics.
- Reviewable adaptations from observed performance and actual interview feedback.
- Private local use with optional owner-only Telegram and WhatsApp adapters.

These are roadmap commitments, not claims of currently implemented functionality.

## Product boundaries

The agent prepares the owner for interviews. It does not discover jobs, submit or track applications, negotiate offers, predict hiring outcomes, impersonate the owner, or provide covert answers during a live interview or assessment.

It remains independent from every other agent. It can import an owner-selected, schema-validated requirement packet from an explicitly supplied file, but it never discovers, reads, or writes another agent's memory.

## Planned operating model

The standalone runtime will use native Node.js 22 and agent-local JSON, JSONL, and Markdown storage. Codex CLI saved-login inference will sit behind an agent-local provider interface. The runtime—not model output or a skill—will own validation, persistence, authentication, idempotency, and confirmation.

Private runtime data will live under this agent's ignored `memory/` namespace. Credentials will remain outside the repository in an approved secret store. Development and tests use only synthetic candidates, companies, requirements, responses, feedback, and outcomes.

## Current development commands

Node.js 22 or later is required. From this directory:

```sh
npm run init
npm test
npm run chat -- --message "How should I structure a system design interview?"
```

`npm run init` creates the private directory structure and default identity. General questions are read-only and do not create campaigns or competency evidence.

Inspect or change the conversational identity:

```sh
node interview-preparation.mjs profile
node interview-preparation.mjs name:set --name "Interview Coach"
node interview-preparation.mjs name:reset
```

The model provider runs `codex exec` ephemerally with a read-only sandbox and validated structured output. It uses the existing ChatGPT/Codex login and does not require an API key.

Read the current competency state without changing it:

```sh
node interview-preparation.mjs competency:profile
node interview-preparation.mjs competency:list --module system-design
node interview-preparation.mjs evidence:list --type practice_result
```

Initialization creates an empty competency profile. It never infers skills, gaps, or mastery from setup, elapsed time, or a general conversation.

Competency and evidence mutations accept a JSON object directly or from a file. These examples use synthetic values:

```sh
node interview-preparation.mjs competency:create --json '{"module":"system-design","name":"Capacity estimation","aliases":[]}'
node interview-preparation.mjs evidence:add --input synthetic-evidence.json
node interview-preparation.mjs competency:proficiency --id competency_STABLE_ID --input synthetic-proficiency.json --confirm
node interview-preparation.mjs evidence:correct --id evidence_STABLE_ID --reason "Incorrect observation" --input corrected-evidence.json
node interview-preparation.mjs evidence:remove --id evidence_STABLE_ID --reason "Incorrect record" --confirm
node interview-preparation.mjs competency:audit
```

Adding evidence never raises proficiency automatically. A confirmed upward proficiency update must cite active, non-expired practice, mock, or actual-interview evidence observed after the prior assessment, with a matching source kind, source reference, and at least medium confidence. Self-assessment, completed study, confidence by itself, and elapsed time cannot validate improvement. Corrections retain the original record; removal requires `--confirm` immediately on the destructive command.

Requirement intake is local and schema-validated. Each record retains its original wording, normalization provenance, company and role scope, source locator, confidence, freshness, uncertainty, and linked competencies. Records with the same explicit normalized key appear in one overlap view, but their source variants remain separate:

```sh
node interview-preparation.mjs requirement:add --input synthetic-requirement.json
node interview-preparation.mjs requirement:list --company "Synthetic Company"
node interview-preparation.mjs requirement:groups
node interview-preparation.mjs requirement:conflict:add --input synthetic-conflict.json
node interview-preparation.mjs requirement:conflict:resolve --id conflict_STABLE_ID --resolution "Keep both variants until clarified"
node interview-preparation.mjs requirement:correct --id requirement_STABLE_ID --reason "Source wording was transcribed incorrectly" --input corrected-requirement.json
node interview-preparation.mjs requirement:remove --id requirement_STABLE_ID --reason "Invalid synthetic record" --confirm
node interview-preparation.mjs requirement:audit
```

Normalization keys and competency links must be supplied explicitly. The runtime does not infer or merge requirements with a model in this slice. Remote retrieval remains unavailable.

Import a versioned requirement packet and its explicit bindings from owner-selected files:

```sh
node interview-preparation.mjs requirement:import --packet synthetic-packet.json --bindings synthetic-bindings.json
node interview-preparation.mjs requirement:imports
```

The import boundary rejects malformed citations, unknown fields, credentials, contacts, CV or resume data, application history, incomplete bindings, and changed content that reuses an imported packet ID. A byte-independent canonical digest makes an exact replay a no-op. The imported records preserve packet identifiers, original wording, citations, stages, freshness, confidence, locations, and notes. The runtime does not search another agent's files or memory for packets.

Campaigns link to existing requirements and competencies by stable ID; they do not copy source records. Campaign type controls allowed scope: general campaigns have no company, single-company campaigns have exactly one, and multi-company campaigns have at least two. A campaign view resolves corrected requirements, reports removed links as unavailable, and exposes shared work only when normalization and competency mappings genuinely match:

```sh
node interview-preparation.mjs campaign:create --input synthetic-campaign.json
node interview-preparation.mjs campaign:list --status active
node interview-preparation.mjs campaign:view --id campaign_STABLE_ID
node interview-preparation.mjs campaign:links --id campaign_STABLE_ID --input synthetic-links.json
node interview-preparation.mjs campaign:transition --id campaign_STABLE_ID --status active
node interview-preparation.mjs campaign:transition --id campaign_STABLE_ID --status archived --confirm
node interview-preparation.mjs campaign:audit
```

Lifecycle states are `draft`, `active`, `paused`, `completed`, and `archived`. Archival is terminal and requires confirmation on the same command.

Preparation-plan input is explicit and local; this slice does not call a model or discover resources. Preview creates a versioned proposal with stable plan and task IDs, active campaign links, requirement and competency snapshots, deadline authority, assumptions, risks, priorities, bounded effort, expected observed evidence, and completion criteria. Preview never persists the proposal:

```sh
node interview-preparation.mjs plan:preview --input synthetic-plan-input.json
```

Review the returned proposal, save it to a file, and then approve that exact proposal:

```sh
node interview-preparation.mjs plan:save --input reviewed-plan-proposal.json --confirm
node interview-preparation.mjs plan:list
node interview-preparation.mjs plan:view --id plan_STABLE_ID
node interview-preparation.mjs plan:audit
```

Saving without `--confirm` is rejected. Saving also fails if a linked campaign, requirement, or competency changed after preview. Tasks must fit the declared time budget and planning window, respect known interview deadlines, link to active campaign state, match their competency module, put genuine shared work before company-specific work, and request practice or mock evidence rather than claiming mastery from completion.

Task progress is an append-only history separate from both the approved plan and competency evidence. Every mutation needs an owner-chosen idempotency key; exact retries are harmless, while changed replays are rejected:

```sh
node interview-preparation.mjs task-progress:record --plan plan_STABLE_ID --task task_STABLE_ID --input synthetic-progress.json
node interview-preparation.mjs task-progress:list --task task_STABLE_ID
node interview-preparation.mjs schedule:view --campaigns campaign_ID_1,campaign_ID_2
```

The combined schedule includes active campaigns, represents genuinely shared preparation once, preserves every source task, and exposes timeline conflicts instead of silently resolving them. Completion updates task state only; it never adds competency evidence or changes proficiency.

Unfinished work can be rescheduled only when its remaining effort was explicitly recorded. Preview is read-only; saving requires confirmation of that exact proposal and fails if progress or a prior carry-forward changed meanwhile:

```sh
node interview-preparation.mjs schedule:carry-forward:preview --input synthetic-carry-forward.json
node interview-preparation.mjs schedule:carry-forward:save --input reviewed-carry-forward.json --confirm
node interview-preparation.mjs schedule:carry-forward:list
node interview-preparation.mjs schedule:audit
```

Carry-forward adjustments must fit the declared time budget and window, retain the original task identity and history, avoid overlap, and finish before every known linked interview deadline. Nothing runs in the background and no notification is created.

Exercises are explicit, module-aware records linked to active campaigns, requirements, and competencies. Their formats are validated against the selected module:

```sh
node interview-preparation.mjs exercise:create --input synthetic-exercise.json
node interview-preparation.mjs exercise:list --module system-design
```

A diagnostic preview selects existing exercises, snapshots the current competency state, and rejects work beyond the declared time budget. Preview does not persist a session. Starting the exact reviewed proposal requires confirmation:

```sh
node interview-preparation.mjs diagnostic:preview --input synthetic-diagnostic.json
node interview-preparation.mjs diagnostic:start --input reviewed-diagnostic.json --confirm
node interview-preparation.mjs diagnostic:respond --session session_STABLE_ID --input synthetic-raw-response.json
node interview-preparation.mjs diagnostic:complete --session session_STABLE_ID
node interview-preparation.mjs diagnostic:view --session session_STABLE_ID
node interview-preparation.mjs practice:audit
```

The runtime stores the submitted response verbatim and idempotently. Completion requires one response for every selected exercise, but it performs no scoring, feedback analysis, evidence creation, proficiency update, or mastery inference. Those remain later M4 slices.

Mock rubrics are immutable definitions with explicit modules, observable dimensions, weights totaling 100, and anchored scales. Creating a rubric does not score any response:

```sh
node interview-preparation.mjs rubric:create --input synthetic-rubric.json
node interview-preparation.mjs rubric:list
```

A mock proposal configures role, seniority, company scope, stage, realism, duration, questions, and interviewer behavior. One-question mode requires exactly one question; full-session mode requires at least two. The selected exercises must fit the duration and the rubric must cover their modules:

```sh
node interview-preparation.mjs mock:preview --input synthetic-mock.json
node interview-preparation.mjs mock:start --input reviewed-mock.json --confirm
node interview-preparation.mjs mock:turn --session mock-session_STABLE_ID --input synthetic-turn.json
node interview-preparation.mjs mock:complete --session mock-session_STABLE_ID
```

The interviewer view contains the reviewed behavior, questions, and raw transcript but omits the rubric. The rubric view contains the immutable rubric snapshot but no interviewer behavior:

```sh
node interview-preparation.mjs mock:interviewer-view --session mock-session_STABLE_ID
node interview-preparation.mjs mock:rubric-view --session mock-session_STABLE_ID
node interview-preparation.mjs mock:audit
```

Transcript speakers must alternate and every configured question needs a candidate response before completion. Completion still creates no score, feedback, competency evidence, or proficiency change.

Assessment preview is available only for a completed diagnostic or mock. Every scored dimension and finding must cite an exact excerpt from a raw response in that session. A recurring mistake needs at least two distinct cited observations; insufficient evidence produces a null score with explicit uncertainty. The runtime calculates weighted scores from the immutable rubric:

```sh
node interview-preparation.mjs assessment:preview --input synthetic-assessment.json
node interview-preparation.mjs assessment:save --input reviewed-assessment.json --confirm
node interview-preparation.mjs assessment:list --source mock --session mock-session_STABLE_ID
node interview-preparation.mjs assessment:view --id assessment_STABLE_ID
node interview-preparation.mjs assessment:audit
```

Preview does not persist anything. Saving requires confirmation of that exact reviewed proposal and fails if the source session or rubric changed. Approved findings remain separate from competency evidence until explicitly projected.

Choose which approved findings should become competency evidence, including the linked competency, confidence, and an expiry no more than 365 days after observation. Preview preserves the approved finding statement and uncertainty exactly:

```sh
node interview-preparation.mjs assessment:evidence:preview --input synthetic-evidence-selection.json
node interview-preparation.mjs assessment:evidence:save --input reviewed-evidence-proposal.json --confirm
node interview-preparation.mjs assessment:evidence:list --assessment assessment_STABLE_ID
node interview-preparation.mjs assessment:evidence:audit
```

Diagnostic findings become `practice_result` evidence and mock findings become `mock_performance` evidence. Exact replay is idempotent. Evidence projection does not update proficiency; use the separate confirmed `competency:proficiency` command with reviewed evidence IDs. Improvement requires active, unexpired practice, mock, or actual-interview evidence observed after the prior assessment, with a matching source kind, a source reference, and at least medium confidence. An assessed proficiency needs a future expiry and cannot outlive any cited expiring evidence. Completion, study, self-assessment, low-confidence evidence, and elapsed time cannot validate improvement.

An actual interview debrief is first previewed as an immutable proposal. Every entry is explicitly typed as owner recollection, direct interviewer or recruiter feedback, an outcome, or an interview-stage change, while retaining the submitted wording, source actor, channel, and observation time:

```sh
node interview-preparation.mjs feedback:preview --input synthetic-interview-debrief.json
node interview-preparation.mjs feedback:save --input reviewed-interview-debrief.json --confirm
node interview-preparation.mjs feedback:list --campaign campaign_STABLE_ID --company "Synthetic Alpha"
node interview-preparation.mjs feedback:view --id feedback_STABLE_ID
node interview-preparation.mjs feedback:audit
```

The company must belong to the selected company campaign, and saving fails if that campaign changed after preview. Exact replay is idempotent. A stage-change entry records interview-process history only; it does not change campaign lifecycle status. Saving the debrief does not revise plans or strategy and does not create competency evidence or update proficiency.

Adaptation proposals cite exact entries from a confirmed debrief. Plan actions must reference an approved plan and its existing tasks; strategy actions remain separate. Review and explicitly accept or reject the entire proposal:

```sh
node interview-preparation.mjs adaptation:preview --input synthetic-adaptation.json
node interview-preparation.mjs adaptation:decide --decision accepted --reason "Reviewed and approved." --input reviewed-adaptation.json --confirm
node interview-preparation.mjs adaptation:list --feedback feedback_STABLE_ID
node interview-preparation.mjs adaptation:strategies
node interview-preparation.mjs adaptation:plan-changes
node interview-preparation.mjs adaptation:audit
```

Approved base plans are never silently rewritten. Accepted plan changes form a separate authoritative overlay, and accepted strategy actions form the effective durable strategy view. Rejected proposals remain in decision history but appear in neither effective view. Decisions are idempotent and cannot later be silently reversed under the same proposal ID.

Resource discovery produces untrusted candidate URLs; search snippets are never treated as inspection evidence. Network inspection requires confirmation and records a runtime-issued receipt only after a successful bounded retrieval:

```sh
node interview-preparation.mjs resource:inspect --url "https://public.example/guide" --confirm
```

The inspector accepts public HTTPS HTML or plain text only. It rejects credentials, custom ports, localhost and private or reserved addresses, compressed or oversized responses, unsupported content types, and more than three redirects. Every redirect is resolved and checked again, and the HTTPS request is pinned to the validated public address. Retrieval is limited to 512 KiB and ten seconds; page text and embedded instructions are treated only as data.

Review the inspection output, combine it with explicit publisher, authority, relevance, assignment, effort, and freshness metadata, and save that input only after confirmation:

```sh
node interview-preparation.mjs resource:save --input reviewed-resource.json --confirm
node interview-preparation.mjs resource:list --campaign campaign_STABLE_ID
node interview-preparation.mjs resource:view --id resource_STABLE_ID
node interview-preparation.mjs resource:refresh --id resource_STABLE_ID --confirm
node interview-preparation.mjs resource:audit
```

Approval requires an unused matching inspection receipt plus active campaign, approved plan, task, requirement, competency, and module links. A refresh reuses the canonical public URL and also requires confirmation. Failed refreshes retain the last successful citation and inspection, record the current access failure honestly, and never claim fresh access. Refresh policies can be queried, but this slice does not run refreshes automatically or schedule them.

The channel-neutral boundary accepts only a configured owner's private conversation, keeps replay cursors and message state separate by channel, routes replies back to the origin, and supports an explicit cross-channel idempotency key. Network and credential access are isolated in the optional adapters; the shared boundary itself remains transport-neutral and independently testable.

## Optional Telegram setup

Create a dedicated Telegram bot with BotFather and determine your numeric Telegram user ID. Then run:

```sh
npm run telegram:setup -- --user-id YOUR_NUMERIC_USER_ID
npm run telegram:start
```

The setup command places the bot token and owner ID in the `interview-preparation-agent` macOS Keychain service. Only private messages from that exact owner and chat are interpreted. Stop the adapter with `npm run telegram:stop`.

## Optional WhatsApp Personal Agent setup

The WhatsApp adapter follows the Personal Agent polling contract already used by this repository. Its public official documentation could not be independently verified during this milestone, so availability and live endpoint compatibility must be confirmed with the owner's enabled WhatsApp account before operational acceptance.

When the account provides a Personal Agent API key and creator ID:

```sh
npm run whatsapp:setup -- --creator-id user:YOUR_CREATOR_ID
npm run whatsapp:start
```

The API key and creator ID are isolated in separate Keychain entries. The adapter accepts only that creator's dedicated private chat. Stop it with `npm run whatsapp:stop`.

Both configured channels can run together with `npm run channels:start` and stop with `npm run channels:stop`. Interactive replies remain on their originating channel.

## Development sequence

Implementation follows `ROADMAP.md` strictly from M0 through M7. Work proceeds only on the first unfinished milestone, and each repository change requires an exact scope proposal and explicit owner confirmation.
