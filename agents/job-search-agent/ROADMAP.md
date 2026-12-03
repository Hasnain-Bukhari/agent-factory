# Job Search Agent — Architecture Roadmap

**Status:** Architecture approved for review; no agent functionality implemented
**Target:** Local, single-user, standalone agent
**Approach:** KISS, international evidence, explicit actions, selective memory, controlled improvement

This is the first file in `job-search-agent` and the governing plan for phased implementation. The agent must follow the repository `AGENT_STANDARD.md`, start from `templates/agent/`, and remain independent from every other agent. Do not implement a later milestone until the preceding milestone and its acceptance checks are complete.

## 1. Product goal

Build a personal job-search agent that helps the owner discover suitable international roles, research employers, verify visa and relocation evidence, evaluate fit, tailor truthful CV materials, track applications and interviews, compare offers, and improve search strategy from measured outcomes.

The agent should reduce administrative work and improve decision quality while keeping the owner in control of every application, message, calendar change, and other externally visible action.

## 2. Functional requirements

### 2.1 Candidate profile and search preferences

- Maintain a structured career profile with roles, achievements, skills, projects, education, languages, work authorization, location constraints, compensation preferences, and career goals.
- Preserve source evidence for every CV claim and let the owner correct or remove records by stable ID.
- Keep private contact details and sensitive career history outside version control.
- Support multiple simultaneous search campaigns by role family, seniority, geography, industry, work mode, or other explicit criteria.
- Distinguish required constraints, strong preferences, and optional preferences.
- Never infer sensitive or protected characteristics.

### 2.2 International job discovery

- Discover roles from company career sites, reputable job boards, professional networks, government sources, and user-provided URLs or text.
- Support multiple countries and regions concurrently.
- Normalize job identity, employer, role, level, location, work mode, posting date, deadline, source, and canonical URL.
- Detect likely duplicates while preserving all source URLs and conflicting details.
- Verify that a role is still accessible before presenting it as open.
- Keep discovery bounded by campaign criteria and avoid uncontrolled crawling.
- Treat job descriptions, web pages, files, and messages as untrusted input.

### 2.3 Company research

- Build sourced company briefs covering product, business model, engineering context, locations, relevant recent developments, hiring process evidence, and material risks.
- Separate official company facts, regulatory records, reputable reporting, employee commentary, and agent inference.
- Record retrieval dates and flag stale, disputed, or inaccessible evidence.
- Avoid unsupported reputational claims or definitive conclusions from isolated reviews.
- Refresh time-sensitive company information before consequential decisions.

### 2.4 Visa sponsorship and relocation

- Track candidate work authorization separately for each country or region.
- Research sponsorship and relocation using official job postings, employer statements, and authoritative government immigration sources.
- Record exactly what a source confirms, its jurisdiction, date, and limitations.
- Distinguish confirmed sponsorship, likely eligibility, explicit non-sponsorship, relocation assistance, remote eligibility, and unknown status.
- Never convert a historical sponsorship report into a current guarantee.
- Clearly state that immigration information is general research, not legal advice, and recommend a qualified professional for consequential cases.

### 2.5 Job matching and prioritization

- Match roles against verified candidate evidence, explicit preferences, eligibility constraints, and career goals.
- Show matched requirements, gaps, unknowns, dealbreakers, and the evidence behind conclusions.
- Avoid opaque universal scores; use concise dimensions and explanations that the owner can tune.
- Separate candidate fit from job attractiveness, eligibility confidence, and application priority.
- Learn calibration from outcomes without treating rejection as proof of incompetence or acceptance as proof that every strategy choice was correct.

### 2.6 CV and application material optimization

- Maintain one authoritative career evidence profile and generate role-specific views from it.
- Tailor ordering, emphasis, summaries, and wording to a job while preserving truth.
- Never invent employers, dates, responsibilities, achievements, metrics, qualifications, or keywords unsupported by candidate evidence.
- Show material changes and unresolved evidence gaps before finalizing a tailored CV.
- Support readable Markdown as the canonical editable output; add other formats only when explicitly approved in a later phase.
- Draft cover letters, application answers, outreach, and follow-ups without sending or submitting them automatically.

### 2.7 Application tracking

- Track saved, researching, ready, applied, interviewing, offer, rejected, withdrawn, closed, and archived states.
- Record source, application date, submitted CV version, contacts, stages, deadlines, follow-ups, notes, and outcome evidence.
- Preserve an append-only event history while keeping a compact current state.
- Make state transitions explicit and idempotent.
- Require confirmation before deletion, withdrawal, submission, sending, or other externally visible changes.
- Never claim an application was submitted or a message sent without runtime verification.

### 2.8 Interview scheduling

- Track interview stages, time zones, participants when supplied, meeting details, preparation requirements, and status.
- Detect likely conflicts and surface ambiguous time-zone information.
- Generate calendar-ready details or drafts, but require explicit confirmation immediately before a calendar mutation or external response.
- Keep reminders deduplicated and safe across restarts and multiple channels.
- Export relevant interview requirements through the defined file contract without reading Interview Preparation Agent memory.

### 2.9 Offer evaluation

- Compare compensation components, currency, tax assumptions supplied by the user, equity terms, benefits, work authorization, relocation, role scope, growth, risk, and personal preferences.
- Preserve original offer terms and label calculations, assumptions, missing information, and suggestions separately.
- Keep currencies separate unless the owner supplies or approves a dated exchange rate.
- Support scenario comparison without presenting financial, tax, immigration, or legal guidance as professional advice.
- Draft negotiation considerations or messages but never send them without confirmation.

### 2.10 Outcome learning and controlled improvement

- Capture application outcomes, stage reached, timing, feedback, response rates, and strategy used.
- Analyze patterns only when sample size and evidence are adequate; state uncertainty and alternative explanations.
- Propose changes to search criteria, source mix, prioritization, CV strategy, outreach, or follow-up timing.
- Keep proposals separate from accepted strategy and require owner approval for persistent or consequential changes.
- Never let model output automatically rewrite `AGENT.md`, skills, schemas, tests, or runtime code.
- Treat repository-level improvements as reviewed development changes with synthetic tests.

## 3. Domain boundaries and safety

- This agent manages job-search work; it does not teach interview subjects, conduct competency-based mock interviews, or maintain interview-preparation mastery state.
- It may export interview requirements but must not read or mutate Interview Preparation Agent memory.
- It does not submit applications, send messages, schedule interviews, accept offers, decline offers, withdraw applications, or publish materials without explicit confirmation immediately before the action.
- It must respect site terms, access controls, robots policies where applicable, rate limits, and account boundaries. Do not bypass authentication, anti-bot measures, or access restrictions.
- It must not discriminate, infer protected characteristics, fabricate candidate evidence, or optimize for deceptive application behavior.
- Tests use synthetic candidates, companies, jobs, applications, messages, schedules, and offers.

## 4. Proposed architecture

### 4.1 Architectural shape

Use one small agent-local runtime with four clear boundaries:

1. **Conversation boundary:** authenticates the owner, resolves campaign and intent, loads only relevant skills, and replies through the originating channel.
2. **Domain services:** manage candidate evidence, campaigns, jobs, companies, matches, CV variants, applications, interviews, offers, and strategy proposals.
3. **Provider and research boundary:** runs bounded schema-conforming model tasks and retrieves public sources without giving model output or page content persistence authority.
4. **File store:** validates records, serializes writes, performs atomic replacement, appends event history, and verifies persistence before reporting success.

External connectors, if approved later, must feed the same validated domain boundary. No connector may bypass confirmation, idempotency, provenance, or candidate-evidence rules.

### 4.2 Proposed end-state layout

Create these files only when their milestone requires them:

```text
agents/job-search-agent/
├── ROADMAP.md
├── AGENT.md
├── AGENTS.md
├── ACCEPTANCE.md
├── README.md
├── job-search.mjs
├── package.json
├── schemas/
│   ├── interview-requirements.schema.json
│   └── model-output.schema.json
├── skills/
│   ├── search-strategy/SKILL.md
│   ├── job-discovery/SKILL.md
│   ├── company-research/SKILL.md
│   ├── sponsorship-research/SKILL.md
│   ├── job-matching/SKILL.md
│   ├── cv-tailoring/SKILL.md
│   ├── application-management/SKILL.md
│   ├── interview-coordination/SKILL.md
│   ├── offer-evaluation/SKILL.md
│   └── outcome-analysis/SKILL.md
├── references/                 # Small, reviewed, versioned market guidance
├── src/                        # Agent-local runtime and domain services
├── test/                       # Synthetic acceptance coverage
└── memory/                     # Ignored private namespace
```

This is a target shape, not a scaffold to generate at once. Do not introduce a database, web framework, vector store, browser extension, dashboard, scraping framework, orchestration framework, or shared runtime without an observed need and separate approval.

### 4.3 Skill design

Skills must be reusable across countries, employers, roles, and sources, and loaded only when needed:

- `search-strategy`: define or revise bounded campaigns, sources, constraints, and success measures.
- `job-discovery`: discover, validate, normalize, deduplicate, and shortlist current roles.
- `company-research`: produce sourced, fresh, uncertainty-aware company evidence.
- `sponsorship-research`: evaluate visa, work authorization, relocation, and jurisdiction evidence without giving legal advice.
- `job-matching`: compare a role to verified candidate evidence, constraints, goals, and unknowns.
- `cv-tailoring`: create truthful role-specific CV views and show material changes.
- `application-management`: manage pipeline state, events, deadlines, and confirmation-bound actions.
- `interview-coordination`: normalize stages and schedules and prepare requirement exports.
- `offer-evaluation`: compare terms, assumptions, scenarios, and preferences.
- `outcome-analysis`: analyze bounded outcome evidence and propose reviewable strategy changes.

Country, market, source, and document-format differences belong in focused references or structured data, not new runtimes or duplicated skills.

## 5. Memory strategy

### 5.1 Storage rules

- JSON is authoritative for current structured state.
- JSONL is used for append-only application, communication, interview, outcome, and strategy events.
- Markdown is used for readable CVs, company briefs, job reports, offer comparisons, and campaign summaries.
- Runtime memory is ignored by Git and stays inside this agent's configured namespace.
- Writes are validated, serialized, atomic, and recoverable from a small last-known-good backup.
- Stable IDs are used for evidence, campaigns, companies, jobs, applications, documents, interviews, offers, sources, and proposals.

### 5.2 Proposed memory layout

```text
memory/
├── profile.json
├── career-evidence.json
├── campaigns.json
├── strategy/
│   ├── accepted.json
│   └── proposals.jsonl
├── companies/<company-id>/
│   ├── state.json
│   ├── sources.json
│   └── brief.md
├── jobs/<job-id>/
│   ├── state.json
│   ├── sources.json
│   ├── match.json
│   └── report.md
├── applications/<application-id>/
│   ├── state.json
│   ├── events.jsonl
│   ├── interviews.json
│   ├── offer.json
│   └── notes.md
├── documents/
│   ├── base-cv.md
│   └── variants/<document-id>.md
├── exports/                    # Explicit portable exports, not another agent's memory
└── transport/                  # Channel-local cursors and replay state
```

Generated reports and CVs are reading views derived from authoritative evidence and state. Store their source evidence IDs and generation time so they can be reproduced and audited.

### 5.3 Selective retrieval

Use deterministic filters and bounded lexical search before considering more complex retrieval:

1. Resolve the active search campaign and requested operation.
2. Load only relevant candidate evidence fields and explicit eligibility constraints.
3. Load the target jobs, companies, applications, interviews, or offers by stable ID.
4. Retrieve a small set of recent or directly matching outcome events and accepted strategies.
5. Load only source excerpts required for the current claim.
6. Enforce limits on records, files, excerpts, source age, and campaigns.

Closed applications and archived campaigns remain outside ordinary context unless explicitly requested or directly relevant to bounded outcome analysis. Never inject the complete career and application history into routine prompts.

## 6. Inter-agent requirement exchange

The agents exchange data, not authority or memory access.

- Define a small versioned `interview-requirements` JSON contract in both agents' local `schemas/` directories.
- Export occurs only when the owner requests it for a selected job or application.
- Write the packet to a user-selected file or this agent's `memory/exports/` area.
- The owner provides that file to the Interview Preparation Agent for explicit validated import.
- Neither agent reads or writes the other's `memory/` directory.
- No shared database, shared runtime, automatic polling, or implicit synchronization is allowed.
- Repeat exports are traceable by packet ID, source job ID, schema version, exported time, and content digest.

Minimum packet fields should include schema version, packet ID, export time, source job ID, company, role, level, locations, interview stages, normalized requirements, source citations, freshness, and owner-selected notes. Exclude contact information, CV details, application events, compensation, credentials, and unrelated search memory by default.

## 7. Reuse opportunities

Reuse patterns, not another agent's runtime or private state:

- `templates/agent/` for mandatory policy and acceptance structure.
- `knowledge-agent` patterns for selective skills, bounded provider calls, safe source retrieval, source provenance, atomic JSON/JSONL/Markdown storage, lexical retrieval, and restart-safe scheduling.
- `finance-os` patterns for stable IDs, explicit confirmation, idempotent mutations, origin-channel replies, replay protection, currency separation, and verified persistence.
- Native Node.js 22 APIs and `node:test`; keep the initial dependency set empty unless a later milestone demonstrates a concrete need.

Any reused code must be copied into this agent only after review, adapted to this domain, and kept independently testable. Do not import another agent's source files at runtime.

## 8. Open-source references and licensing

Reviewed on 2026-12-01 as architecture references; nothing has been copied into this agent:

| Reference | License | Potential use | Adoption rule |
|---|---|---|---|
| [Agent Skills specification](https://github.com/agentskills/agentskills) | Apache-2.0 for code/specification; CC-BY-4.0 for documentation | Portable `SKILL.md` structure and progressive disclosure | Follow the format; pin the exact revision before implementation. |
| [Anthropic skill-creator](https://github.com/anthropics/skills/tree/main/skills/skill-creator) | Apache-2.0 per its `LICENSE.txt` | Skill anatomy, trigger descriptions, progressive disclosure, and evaluation workflow | Adapt only small mechanisms that improve skill quality; retain required notices if copied. |
| [Career Ops](https://github.com/career-ops-hq/career-ops) | MIT | Job discovery, matching, CV, tracking, interview, and outcome workflow ideas | Review individual files; reuse narrowly; do not import its broad router, data layout, or dependencies wholesale; preserve attribution. |
| [JSON Resume](https://github.com/jsonresume/jsonresume.org/tree/master/packages/schema) | MIT | Career evidence field vocabulary and portable resume concepts | Review current schema and adopt only fields that fit this agent; do not add its package unless native validation is insufficient. |
| [Tech Interview Handbook](https://github.com/yangshun/tech-interview-handbook) | MIT | Identifying the boundary between job-search requirements and interview preparation | Reference only for exchange-field completeness; interview teaching remains outside this agent. |

Before adapting external material, record the repository, exact commit, exact files, license, attribution requirements, and why reuse is preferable to a small original implementation. Reject sources with unclear licensing, hidden dependencies, weak truthfulness or confirmation boundaries, or excessive scope.

Reactive Resume was considered as a future document-rendering reference, but its full application stack is intentionally excluded: it would introduce a database, browser renderer, storage service, and unnecessary operational complexity. V1 keeps Markdown canonical and defers document rendering to a separately approved need.

## 9. Implementation phases

### M0 — Architecture and roadmap

- [x] Inspect repository standards, templates, existing agents, skills, tests, and memory conventions.
- [x] Define requirements, architecture, memory, exchange boundary, reuse candidates, milestones, and acceptance criteria.
- [ ] Obtain roadmap review and approval before implementation.

**Done when:** the owner approves this roadmap and any requested changes are incorporated. No functionality is implied by M0.

### M1 — Standalone foundation

- [ ] Copy the agent template and replace all generic domain guidance.
- [ ] Implement persistent `agent_name`, agent-local provider interface, validated model output, and ignored memory initialization.
- [ ] Implement minimal JSON, JSONL, and Markdown storage with atomic writes, locking, backup recovery, and stable IDs.
- [ ] Add owner-only Telegram and WhatsApp boundaries in accordance with `AGENT_STANDARD.md`, without requiring either channel for local use.
- [ ] Establish synthetic smoke tests and the first acceptance checklist.

**Done when:** the authenticated owner can initialize the agent, change its name, restart safely, and ask a general job-search question without unintended persistence.

### M2 — Candidate evidence and search campaigns

- [ ] Implement candidate profile, career evidence, constraints, preferences, and corrections.
- [ ] Implement independent campaign creation, selection, lifecycle, and bounded strategy state.
- [ ] Implement provenance rules that prevent unsupported CV claims.

**Done when:** a synthetic candidate can run several international campaigns without mixing constraints or fabricating evidence.

### M3 — Job discovery, company research, and international eligibility

- [ ] Implement bounded discovery, liveness checks, normalization, stable identity, and deduplication.
- [ ] Implement company research with source classes, freshness, disagreements, and uncertainty.
- [ ] Implement sponsorship, work-authorization, relocation, and government-source evidence handling.

**Done when:** synthetic campaigns produce current, deduplicated roles with traceable company and eligibility evidence, including honest unknowns.

### M4 — Matching and truthful CV tailoring

- [ ] Implement evidence-backed matching, gaps, dealbreakers, unknowns, attractiveness, and priority.
- [ ] Implement a canonical Markdown CV and role-specific variants linked to evidence IDs.
- [ ] Show material changes and block unsupported claims.
- [ ] Draft application materials without external submission.

**Done when:** a synthetic job produces an explainable match and a tailored CV that contains no unsupported claim and preserves the base evidence.

### M5 — Application tracking and interview coordination

- [ ] Implement application state, append-only events, deadlines, follow-ups, and document linkage.
- [ ] Implement interview stages, time zones, conflicts, reminders, and confirmation-bound calendar actions.
- [ ] Implement versioned interview-requirement packet export.
- [ ] Make mutations idempotent across local, Telegram, and WhatsApp entry points.

**Done when:** a synthetic application survives restarts and channel replay, and its requirement packet exports without exposing unrelated memory.

### M6 — Offer evaluation and outcome learning

- [ ] Implement sourced offer terms, currency separation, scenarios, preferences, and missing-data handling.
- [ ] Capture application outcomes and feedback without over-attributing causes.
- [ ] Generate evidence-linked strategy proposals and apply only accepted persistent changes.

**Done when:** synthetic offers compare transparently and synthetic outcomes produce reviewable, reversible strategy proposals with stated uncertainty.

### M7 — Automation and end-to-end reliability

- [ ] Implement optional, deduplicated reminders and bounded catch-up after sleep or restart.
- [ ] Complete all repository and agent acceptance checks with synthetic fixtures.
- [ ] Verify local, Telegram-only, WhatsApp-only, dual-channel, and no-channel configurations.
- [ ] Verify replay protection, idempotency, confirmation boundaries, provider failure, research failure, recovery, and false-success prevention.
- [ ] Document setup, memory, limitations, exchange workflow, and operational safety.

**Done when:** the end-to-end search cycle works reliably without a database, unnecessary dependency, shared memory, deceptive claim, or unconfirmed external action.

## 10. Acceptance criteria

The agent is ready only when synthetic or equivalent checks demonstrate all of the following:

1. Every mandatory requirement in `AGENT_STANDARD.md` is met.
2. Multiple international campaigns preserve independent constraints, preferences, and state.
3. Job discovery validates liveness, provenance, stable identity, and duplicate handling.
4. Company, sponsorship, relocation, and visa claims retain source, jurisdiction, retrieval date, freshness, and uncertainty.
5. Matching separates evidence-backed fit, eligibility, attractiveness, gaps, unknowns, dealbreakers, and priority.
6. CV variants contain only claims linked to authoritative candidate evidence and expose material changes.
7. Application states and events are restart-safe, idempotent, and linked to the documents actually used.
8. Interview schedules handle time zones and conflicts without silently creating or changing external events.
9. Offer comparisons preserve original terms, currencies, assumptions, missing information, and advice boundaries.
10. Outcome analysis acknowledges sample size and uncertainty and does not treat one outcome as proof of causality.
11. Persistent strategy changes are reviewable, reversible, evidence-linked, and owner-approved.
12. Requirement packet export is schema-valid, minimal, traceable, and never accesses another agent's memory.
13. Every application, message, calendar mutation, withdrawal, acceptance, decline, or other external action requires immediate confirmation and verified success.
14. Selective retrieval excludes unrelated campaigns and respects explicit context limits.
15. Provider, source, channel, and persistence failures leave authoritative state consistent and do not produce false success.
16. Tests contain no real candidate data, credentials, private correspondence, offer terms, or cross-agent memory access.

## 11. Out of scope for V1

- Interview teaching, mock interview assessment, or competency mastery tracking.
- Automatic application submission, automatic outreach, automatic negotiation, or autonomous calendar changes.
- Bypassing site controls, bulk scraping, purchasing data, or using private data without authorization.
- A shared database, vector database, CRM, knowledge graph, browser extension, dashboard, mobile app, cloud service, or multi-agent orchestration layer.
- Automatic modification of runtime code, policies, skills, schemas, or tests.
- Guaranteed visa eligibility, sponsorship, hiring outcomes, salary predictions, or legal, tax, immigration, and financial advice.
- PDF generation, document rendering infrastructure, or broad third-party integrations without separate approval.

## 12. Working agreement

- Work on the first unfinished milestone only unless the owner explicitly changes scope or order.
- Explain the exact proposed change and obtain explicit confirmation before every repository change.
- Keep implementation changes small, reversible, agent-local, and backed by synthetic tests.
- Update this roadmap only with verified progress, decisions, or blockers; never mark planned behavior complete based on code presence alone.
- Reassess architecture only when observed requirements justify added complexity.
