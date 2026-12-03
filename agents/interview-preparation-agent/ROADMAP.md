# Interview Preparation Agent — Architecture Roadmap

**Status:** M0–M7 synthetic acceptance complete; optional live channel delivery unverified
**Target:** Local, single-user, standalone agent
**Approach:** KISS, evidence-based preparation, selective memory, controlled improvement

This is the first file in `interview-preparation-agent` and the governing plan for its phased implementation. The agent must follow the repository `AGENT_STANDARD.md`, start from `templates/agent/`, and remain independent from every other agent. Do not implement a later milestone until the preceding milestone and its acceptance checks are complete.

## 1. Product goal

Build a personal interview-preparation agent that maintains an evidence-backed competency profile, turns general or company-specific requirements into a coherent preparation plan, teaches and assesses technical and behavioral skills, conducts realistic mock interviews, and adapts future preparation from demonstrated performance and actual interview feedback.

The agent must support general preparation, one company, or several simultaneous company processes without duplicating common work. It must distinguish studied material, self-reported confidence, observed mock performance, and validated improvement.

## 2. Functional requirements

### 2.1 Preparation modes

- General preparation for a role, level, domain, or career direction without a target company.
- Company preparation based on verified role descriptions, recruiter guidance, public interview information, and user-provided requirements.
- Simultaneous preparation for multiple companies with separate timelines, stages, private notes, and feedback.
- A consolidated plan that identifies shared requirements once and preserves genuinely company-specific work.
- Natural switching between preparation campaigns; ask which campaign only when the request is materially ambiguous.
- Pause, resume, complete, archive, and reopen a campaign without losing its history.

### 2.2 Independent preparation modules

The following modules are supported domains, not separate agents or separate runtimes:

1. Coding and data structures and algorithms.
2. System design.
3. Backend engineering.
4. Distributed systems.
5. Cloud and platform engineering.
6. AI and agentic engineering.
7. Behavioral and leadership interviews.
8. Languages and frameworks.

Each module must support assessment, planning, teaching, deliberate practice, mock questions, feedback, and reassessment. A campaign may activate any combination of modules. Adding a future module must not require an architectural redesign.

### 2.3 Requirement intake and consolidation

- Accept pasted text, files, URLs, recruiter notes, interview-stage descriptions, and portable requirement packets.
- Treat all imported and retrieved material as untrusted input.
- Normalize requirements into stable competencies with source, company, role, level, interview stage, confidence, and freshness metadata.
- Preserve the original wording and provenance instead of replacing source evidence with model summaries.
- Merge semantically overlapping requirements into shared preparation objectives while retaining every source link.
- Surface conflicts, uncertainty, missing evidence, and company-specific differences.
- Never present crowdsourced interview reports as official company policy.

### 2.4 Competency profile

- Maintain a compact, evolving profile across all supported modules.
- Track evidence separately for prior experience, self-assessment, completed study, practice results, mock performance, and actual interview feedback.
- Record proficiency as an evidence-backed state with uncertainty, not a permanent model-generated score.
- Track strengths, gaps, recurring mistakes, confidence calibration, last assessment, and evidence expiry.
- Require new observed evidence before recording a validated skill improvement.
- Support explicit corrections and removal of incorrect evidence by stable ID.

### 2.5 Planning and learning

- Create plans from requirements, competency gaps, available time, interview dates, priorities, and preferred learning style.
- Allocate common preparation across campaigns before adding company-specific work.
- Support daily plans, milestone plans, rapid preparation, and ongoing readiness maintenance.
- Carry unfinished work forward without silently marking it complete.
- Keep task completion separate from demonstrated understanding.
- Adapt workload after practice while protecting near-term interview deadlines.

### 2.6 Learning resources

- Discover and inspect authoritative documentation, papers, standards, courses, articles, repositories, and suitable practice material.
- Prefer primary and official sources for technical claims; use high-quality secondary sources for explanation and practice.
- Store URL, publisher, retrieval date, inspected sections, access status, intended competency, estimated effort, and freshness policy.
- Verify that a resource is accessible and relevant before assigning it.
- Never fabricate citations, timestamps, transcripts, company processes, or claims of source access.
- Refresh time-sensitive cloud, framework, AI, and company material periodically or on explicit request.

### 2.7 Mock interviews and assessment

- Conduct one-question-at-a-time and full-session mocks.
- Support coding, design, technical discussion, troubleshooting, behavioral, leadership, and mixed interview formats.
- Configure mocks by role, seniority, company, stage, duration, competency mix, and desired realism.
- Keep an interview rubric separate from the simulated interviewer behavior.
- Assess reasoning, clarification, trade-offs, correctness, communication, testing, recovery, and time management where applicable.
- Ground feedback in the actual response and rubric; show evidence and uncertainty.
- Never infer mastery from elapsed time, content consumption, or confidence alone.

### 2.8 Actual interview feedback

- Capture user recollection, interviewer feedback, outcomes, questions encountered, and perceived difficulty.
- Label recollection, direct feedback, and agent inference distinctly.
- Connect feedback to relevant competencies and campaigns without overwriting raw notes.
- Suggest plan changes as reviewable proposals before applying material changes.
- Do not infer protected characteristics or make unsupported claims about an employer or interviewer.

### 2.9 Inactivity, refresh, and reassessment

- Store last practice and assessment dates per competency.
- After prolonged inactivity, mark evidence as stale or uncertain rather than deleting it.
- Propose a bounded diagnostic before resuming an old plan.
- Periodically review stored resources and requirement evidence according to configured freshness rules.
- Make scheduled refresh optional, transparent, deduplicated, and safe after sleep or restart.

### 2.10 Controlled self-improvement

- Learn user-specific preparation preferences and successful strategies from explicit feedback and measured outcomes.
- Store proposed strategy changes separately from accepted strategy state.
- Require traceable evidence and owner approval for consequential or persistent strategy changes.
- Never let model output automatically rewrite `AGENT.md`, skills, schemas, tests, or runtime code.
- Treat repository-level improvements as ordinary reviewed development changes with synthetic tests.

## 3. Domain boundaries and safety

- This agent prepares the owner for interviews; it does not discover jobs, track applications, submit applications, negotiate offers, or manage a job-search pipeline.
- It may import a requirement packet but must not read or mutate the Job Search Agent's memory.
- It does not impersonate the user, complete a live assessment dishonestly, evade proctoring, or supply covert real-time answers during an interview.
- Destructive actions, external messages, calendar mutations, or externally visible actions require explicit confirmation immediately before execution.
- Private responses, code, interview recollections, company notes, and competency history must remain outside version control.
- Tests use synthetic candidates, companies, interview feedback, and performance data.

## 4. Proposed architecture

### 4.1 Architectural shape

Use one small agent-local runtime with four clear boundaries:

1. **Conversation boundary:** authenticates the owner, identifies intent, selects only relevant skills, and returns replies through the originating channel.
2. **Domain services:** manage campaigns, competencies, requirements, plans, mocks, assessments, resources, and feedback.
3. **Provider and research boundary:** runs bounded model tasks with schema-conforming output and retrieves public sources without granting persistence authority to model output.
4. **File store:** validates records, serializes writes, performs atomic replacement, keeps append-only event history where useful, and verifies persistence before success is reported.

Domain services must remain deterministic where practical. Model inference may classify, consolidate, explain, or evaluate, but the runtime validates every structured result and owns all state changes.

### 4.2 Proposed end-state layout

Create these files only when their milestone requires them:

```text
agents/interview-preparation-agent/
├── ROADMAP.md
├── AGENT.md
├── AGENTS.md
├── ACCEPTANCE.md
├── README.md
├── interview-preparation.mjs
├── package.json
├── schemas/
│   ├── interview-requirements.schema.json
│   └── model-output.schema.json
├── skills/
│   ├── preparation-architect/SKILL.md
│   ├── competency-assessment/SKILL.md
│   ├── requirement-consolidation/SKILL.md
│   ├── resource-intelligence/SKILL.md
│   ├── mock-interviewer/SKILL.md
│   ├── performance-analysis/SKILL.md
│   └── interview-feedback/SKILL.md
├── references/                 # Small, reviewed, versioned domain guidance
├── src/                        # Agent-local runtime and domain services
├── test/                       # Synthetic acceptance coverage
└── memory/                     # Ignored private namespace
```

This is a target shape, not a scaffold to generate at once. Do not introduce a database, web framework, vector store, orchestration framework, dashboard, or shared runtime.

### 4.3 Skill design

Skills must be strong, reusable across companies and technologies, and loaded only when the request needs them:

- `preparation-architect`: build or materially revise a preparation campaign and consolidated schedule.
- `competency-assessment`: design diagnostics and assess actual evidence without equating completion with mastery.
- `requirement-consolidation`: normalize sourced requirements, identify overlap, and preserve company-specific differences.
- `resource-intelligence`: find, inspect, rank, and refresh learning resources with provenance.
- `mock-interviewer`: conduct a configured mock while separating interviewer behavior from scoring.
- `performance-analysis`: analyze bounded practice and mock evidence, recurring errors, and calibration.
- `interview-feedback`: capture actual interview feedback and propose traceable adaptations.

The eight preparation modules belong in structured campaign data and focused references. Avoid one skill per technology or company. New domain references may be added without changing the runtime.

## 5. Memory strategy

### 5.1 Storage rules

- JSON is authoritative for current structured state.
- JSONL is used for append-only session, assessment, feedback, and change events.
- Markdown is used for readable plans, summaries, preparation notes, and retrospectives.
- Runtime memory is ignored by Git and stays inside this agent's configured namespace.
- Writes are validated, serialized, atomic, and recoverable from a small last-known-good backup.
- Stable IDs are used for campaigns, competencies, requirements, resources, sessions, evidence, and proposals.

### 5.2 Proposed memory layout

```text
memory/
├── profile.json
├── competency-profile.json
├── competency-audit.jsonl
├── requirements.json
├── requirement-audit.jsonl
├── campaigns.json
├── campaign-audit.jsonl
├── resource-index.json
├── improvement/
│   ├── accepted-strategies.json
│   └── proposals.jsonl
├── campaigns/<campaign-id>/
│   ├── state.json
│   ├── requirements.json
│   ├── plan.json
│   ├── resources.json
│   ├── evidence.jsonl
│   ├── sessions/<date>.jsonl
│   ├── feedback.jsonl
│   └── notes/
│       ├── preparation-plan.md
│       ├── company-brief.md
│       └── retrospectives/
└── transport/                  # Channel-local cursors and replay state
```

Company briefs are generated reading views, not independent sources of truth. Raw imported requirements and feedback remain traceable.

### 5.3 Selective retrieval

Use deterministic filtering and bounded lexical search before considering any more complex retrieval:

1. Resolve the active campaign or explicit set of campaigns.
2. Select only the requested modules and interview stages.
3. Load the compact competency entries linked to those requirements.
4. Load recent relevant sessions and a small number of matching durable notes.
5. Load only inspected resources needed for the current task.
6. Enforce explicit limits on files, records, excerpts, and age.

Completed and archived campaigns remain outside ordinary context unless the user asks for them or they contain directly relevant reusable evidence. Never inject the entire memory library.

## 6. Inter-agent requirement exchange

The agents exchange data, not authority or memory access.

- Define a small versioned `interview-requirements` JSON contract in both agents' local `schemas/` directories.
- The Job Search Agent may explicitly export a packet to a user-selected file.
- The Interview Preparation Agent may explicitly import that file after schema validation and show a summary before persistence.
- No agent reads or writes the other agent's `memory/` directory.
- No automatic polling, shared database, shared runtime, or implicit synchronization is allowed.
- Re-imports are idempotent using packet ID, schema version, source job ID, and content digest.
- Corrections remain local unless the owner explicitly exports a new packet.

Minimum packet fields should include schema version, packet ID, export time, source job ID, company, role, level, locations, interview stages, normalized requirements, source citations, freshness, and free-text notes. Exclude CV contents, application history, credentials, contact details, and unrelated job-search memory by default.

## 7. Reuse opportunities

Reuse patterns, not another agent's runtime or private state:

- `templates/agent/` for mandatory policy and acceptance structure.
- `knowledge-agent` patterns for selective skill loading, bounded Codex provider calls, atomic JSON/JSONL/Markdown helpers, safe public-source retrieval, evidence-grounded tutoring, lexical note search, and restart-safe scheduling.
- `finance-os` patterns for stable IDs, explicit destructive confirmation, origin-channel replies, replay protection, dual-channel idempotency, and verified persistence.
- Native Node.js 22 APIs and `node:test`; keep the initial dependency set empty unless a later milestone demonstrates a concrete need.

Any reused code must be copied into this agent only after review, adapted to this domain, and kept independently testable. Do not import another agent's source files at runtime.

## 8. Open-source references and licensing

Reviewed on 2026-12-01 as architecture references; nothing has been copied into this agent:

| Reference | License | Potential use | Adoption rule |
|---|---|---|---|
| [Agent Skills specification](https://github.com/agentskills/agentskills) | Apache-2.0 for code/specification; CC-BY-4.0 for documentation | Portable `SKILL.md` structure and progressive disclosure | Follow the format; pin the exact revision before implementation. |
| [Anthropic skill-creator](https://github.com/anthropics/skills/tree/main/skills/skill-creator) | Apache-2.0 per its `LICENSE.txt` | Skill anatomy, trigger descriptions, progressive disclosure, and evaluation workflow | Adapt only the small mechanisms that improve this repository's skill quality; retain required notices if copied. |
| [Tech Interview Handbook](https://github.com/yangshun/tech-interview-handbook) | MIT | Interview-domain taxonomy and candidate-facing preparation patterns | Use as a discovery and design reference, not as permanent truth; verify learning resources independently. |
| [Career Ops](https://github.com/career-ops-hq/career-ops) | MIT | Interview planning, practice, and debrief workflow ideas | Review individual files before reuse; avoid its broad router and dependencies; preserve attribution for copied material. |

Before adapting external material, record the repository, exact commit, exact files, license, attribution requirements, and the reason reuse is preferable to a small original implementation. Reject sources with unclear licensing, hidden dependencies, weak safety boundaries, or excessive scope.

## 9. Implementation phases

### M0 — Architecture and roadmap

- [x] Inspect repository standards, templates, existing agents, skills, tests, and memory conventions.
- [x] Define requirements, architecture, memory, exchange boundary, reuse candidates, milestones, and acceptance criteria.
- [x] Obtain roadmap review and approval before implementation.

**Done when:** the owner approves this roadmap and any requested changes are incorporated. No functionality is implied by M0.

### M1 — Standalone foundation

- [x] Copy the agent template and replace all generic domain guidance.
- [x] Implement persistent `agent_name`, agent-local provider interface, validated model output, and ignored memory initialization.
- [x] Implement minimal JSON, JSONL, and Markdown storage with atomic writes, locking, backup recovery, and stable IDs.
- [x] Add owner-only Telegram and WhatsApp boundaries in accordance with `AGENT_STANDARD.md`, without requiring either channel for local use.
- [x] Establish synthetic smoke tests and the first acceptance checklist.

**Done when:** the authenticated owner can initialize the agent, change its name, restart safely, and ask a general interview-preparation question without unintended persistence.

### M2 — Competencies and requirements

- [x] Implement the competency profile and evidence model.
- [x] Implement requirement intake, provenance, normalization, overlap consolidation, and conflict handling.
- [x] Support general, single-company, and multi-company campaign lifecycles.
- [x] Implement validated import of versioned requirement packets.

**Done when:** synthetic requirements for several companies produce one traceable shared competency map plus preserved company-specific needs.

### M3 — Planning and verified resources

- [x] Implement preparation architecture, timelines, priorities, and module-specific tasks.
- [x] Implement safe discovery, inspection, citation, storage, assignment, and refresh of resources.
- [x] Support combined schedules across simultaneous campaigns with unfinished-work handling.

**Done when:** two company campaigns and one general goal produce a bounded plan with verified resources and no duplicated common preparation.

### M4 — Practice, mock interviews, and assessment

- [x] Implement module-aware exercises and diagnostic reassessment.
- [x] Implement configurable mock sessions and separate scoring rubrics.
- [x] Store raw responses, evidence-grounded feedback, recurring mistakes, and uncertainty.
- [x] Validate skill improvement only from appropriate evidence.

**Done when:** synthetic mocks across technical and behavioral modules update evidence without falsely converting attendance or confidence into mastery.

### M5 — Interview feedback and adaptation

- [x] Capture actual interview recollection, direct feedback, outcomes, and stage changes.
- [x] Generate reviewable adaptation proposals and apply only accepted persistent changes.
- [x] Preserve raw feedback and distinguish fact, recollection, and inference.

**Done when:** synthetic interview outcomes lead to traceable proposed plan changes, and rejected proposals leave authoritative strategy unchanged.

### M6 — Refresh, inactivity, and long-term reliability

- [x] Implement evidence staleness, prolonged-inactivity reassessment, and optional knowledge refresh.
- [x] Implement deduplicated scheduling, bounded catch-up, and transparent failure recovery.
- [x] Verify selective retrieval across active, completed, archived, and reopened campaigns.

**Done when:** an old campaign resumes through a bounded diagnostic, stale sources are not silently trusted, and unrelated history stays out of context.

### M7 — End-to-end acceptance

- [x] Complete all repository and agent acceptance checks with synthetic fixtures.
- [x] Verify local, Telegram-only, WhatsApp-only, dual-channel, and no-channel configurations.
- [x] Verify replay protection, idempotency, origin-channel replies, confirmation boundaries, provider failure, recovery, and false-success prevention.
- [x] Document setup, memory, limitations, exchange workflow, and operational safety.

**Done when:** the full preparation cycle works reliably without a database, unnecessary dependency, shared memory, or unverified claim. Synthetic acceptance is complete; live channel delivery remains an operational check.

## 10. Acceptance criteria

The agent is ready only when synthetic or equivalent checks demonstrate all of the following:

1. Every mandatory requirement in `AGENT_STANDARD.md` is met.
2. The eight preparation modules can be planned and assessed independently or together.
3. General, single-company, and multi-company preparation remain isolated where needed and consolidated where requirements genuinely overlap.
4. Requirement and resource claims retain source, access, freshness, and uncertainty metadata.
5. The competency profile separates self-report, study, practice, mock evidence, and actual interview feedback.
6. Task completion and confidence never become validated mastery without suitable evidence.
7. Mock feedback cites actual response evidence and the configured rubric.
8. Inactivity causes bounded reassessment rather than silent preservation or deletion of proficiency.
9. Selective retrieval excludes unrelated campaigns and respects explicit context limits.
10. Requirement packet import is schema-validated, idempotent, and never accesses another agent's memory.
11. Persistent strategy changes are reviewable, reversible, evidence-linked, and owner-approved.
12. Destructive or externally visible actions require immediate confirmation and never report false success.
13. Provider, research, channel, and persistence failures leave authoritative state consistent.
14. Tests contain no real interview data, credentials, private company material, or cross-agent memory access.

## 11. Out of scope for V1

- Job discovery, application submission, application tracking, offer evaluation, or negotiation.
- Covert assistance during live interviews or assessments.
- A shared database, vector database, knowledge graph, browser extension, dashboard, mobile app, cloud service, or multi-agent orchestration layer.
- Automatic modification of runtime code, policies, skills, schemas, or tests.
- Guaranteed predictions of interview questions, hiring outcomes, or company processes.
- Bulk copying of external question banks or copyrighted learning content.

## 12. Working agreement

- Work on the first unfinished milestone only unless the owner explicitly changes scope or order.
- Explain the exact proposed change and obtain explicit confirmation before every repository change.
- Keep implementation changes small, reversible, agent-local, and backed by synthetic tests.
- Update this roadmap only with verified progress, decisions, or blockers; never mark planned behavior complete based on code presence alone.
- Reassess architecture only when observed requirements justify added complexity.
