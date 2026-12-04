# Knowledge Agent — Development Roadmap

**Status:** M1–M7 and dual-channel compatibility implemented. Live Telegram and WhatsApp delivery remains unverified. **Target:** Local, single-user agent.

This is the living development roadmap for `knowledge-agent`, a standalone sibling of `finance-agent`. It is the first file in the project and the reference for every implementation milestone. Do not modify the Finance Agent or introduce shared infrastructure to build this agent.

## 1. Product goal

Build a personal learning companion that researches reliable material, creates personalized learning programs, teaches through Telegram or WhatsApp, remembers meaningful discussions and produces permanent study notes readable in Obsidian.

The daily experience: receive a manageable agenda → read/watch assigned resources → discuss them with the agent throughout the day → close the session → save notes and update progress → adapt the next lesson.

Support any subject and multiple simultaneous programs, such as Agentic AI and AWS certification. Programs are data, not separate agents or hardcoded modules.

## 2. Non-negotiable design rules

- One standalone agent and one local memory boundary, with private Telegram and WhatsApp transports. Prefer the existing project conventions when they are simple and suitable; do not couple to the Finance Agent.
- Use native Node.js file operations, JSON for structured state, JSONL for session events, and Markdown for readable knowledge. No SQLite, vector database, database service or external storage dependency.
- Use Node.js/TypeScript unless the existing local agent runtime provides a simpler compatible approach. Reuse proven tools rather than building abstractions speculatively.
- Keep skills strong, composable, subject-independent and selectively loaded. Keep infrastructure small; invest effort in teaching and research quality.
- Retrieve only the relevant program, session, resources and historical notes. Never inject the entire library into the model context.
- Use real sources. Inspect assigned content before recommending it; never fabricate citations, links, transcripts, timestamps or claims of access.
- Add a file, dependency or abstraction only to meet an actual requirement. Keep essential reliability and security checks, not elaborate audit/reporting frameworks.
- Run on the MacBook. Telegram, WhatsApp, internet research and model inference still require suitable connectivity/providers; local scheduling requires the runtime to be awake. Keep secrets out of notes, memory and version control.

## 3. Minimal target layout

Create folders and files only when their milestone needs them. This is a proposed end state, not a scaffold to generate up front.

```text
agent-factory/
├── finance-agent/                 # unchanged
└── knowledge-agent/
    ├── ROADMAP.md                  # this file
    ├── AGENT.md                    # role, policies, skill selection
    ├── skills/<skill>/SKILL.md
    ├── tools/                      # only necessary reusable integrations
    ├── src/                        # minimal runtime
    └── memory/
        ├── profile.json            # compact global learning profile
        ├── programs.json           # program IDs, statuses, priorities
        └── programs/<program-id>/
            ├── state.json          # roadmap, schedule, tasks, progress, gaps
            ├── resources.json      # source metadata and analyzed content index
            ├── sources/            # permitted extracted content, by source ID
            ├── sessions/<date>.jsonl
            └── notes/
                ├── roadmap.md
                ├── <date>.md
                └── final-summary.md
```

JSON is authoritative for operational state; Markdown is authoritative for permanent human-readable notes. Roadmap Markdown is a generated reading view of the program state. Open `memory/programs/` as an Obsidian vault, or access individual Markdown files directly; no Obsidian plugin or sync service is required. Optional sync is for notes, not live runtime state. Separate storage paths or additional files are justified only by actual scale or usability needs.

## 4. Development milestones

Complete one milestone at a time. Each milestone must work before moving to the next. Check items only after verifying them; do not mark a planned capability as implemented.

### M1 — Minimal agent foundation

- [x] Inspect the existing Agent Factory locally; create the sibling directory without modifying `finance-agent`.
- [x] Establish `AGENT.md`, a minimal runtime and a skill-loading convention.
- [x] Configure one model provider and private single-owner Telegram and WhatsApp transports; keep provider and channel credentials outside the repository.
- [x] Implement native JSON/JSONL/Markdown read/write helpers, serialized writes, atomic state replacement and simple backup/recovery.
- [x] Persist and restore a compact learner profile and basic chat history across restarts.

**Done when:** an authorized owner can chat through either configured channel, restart the runtime and continue with relevant context. No database dependency exists.

**Actual progress (2026-11-29):** Created `agents/knowledge-agent/` as a standalone product boundary with a dependency-free Node.js runtime, local Codex CLI model adapter using the owner's existing ChatGPT login, private owner-restricted channel handling, selective skill loading, and ignored local memory. Restart context, profile persistence, JSON backup recovery, serialized JSONL and Markdown helpers, skill path isolation, structured Codex execution, and owner isolation are covered by synthetic tests. CLI initialization, profile restoration, `codex login status` reporting `Logged in using ChatGPT`, and a live Codex chat response were verified. Credentialed Telegram and WhatsApp round trips remain pending because channel credentials were intentionally not requested or stored.

### M2 — Learning programs and planning

- [x] Implement learning-architect and learning-management skills.
- [x] Create a program from a goal, current knowledge, time budget and optional deadline; ask only for missing essential inputs.
- [x] Generate a structured roadmap, milestones and daily tasks; support arbitrary subjects.
- [x] Support multiple programs with separate context, progress, priorities, pause/resume/complete/archive and combined agenda planning.
- [x] Let the user switch programs naturally; ask which program only when ambiguous.

**Done when:** Agentic AI and AWS certification can run in parallel, each with its own roadmap and daily plan; pausing either preserves progress and removes it from the agenda.

**Actual progress (2026-11-29):** Added subject-independent learning-architect and learning-management skills, a native JSON program registry with isolated per-program state, validated structured planning through ephemeral read-only Codex CLI runs, selected-program context, lifecycle and priority controls, natural unambiguous switching, combined active-program agendas, and matching CLI commands. Synthetic tests verify arbitrary parallel programs, restart persistence and isolation, missing-input handling, collision-safe IDs, priority ordering, lifecycle preservation, ambiguous selection, and structured-provider safety. Live plan generation was verified; credentialed channel command delivery remains pending.

**Planning refinement (2026-11-30):** Fixed-duration requests now persist and display every numbered day up front. Morning agendas remain on the earliest unfinished day; starting a day returns its complete lesson, examples, practice, understanding check, and available reviewed resources. Progress reports separate recorded completion from demonstrated understanding and explicitly request learner input before state changes.

### M3 — Deep research and source intelligence

- [x] Implement deep-research and content-intelligence skills.
- [x] Discover articles, official documentation, videos, papers and repositories through actual research tools.
- [x] Retrieve and analyze assigned material; store source IDs, URLs, retrieval dates, sections or timestamps, access status and useful content or permitted extracts.
- [x] Cross-check important claims, prioritize primary sources, flag disagreements and stale information, and choose resources suitable for the learner's level and time budget.
- [x] Support quick, standard and deep research with bounded time, tool calls and model cost. Reuse valid prior findings; refresh when necessary.
- [x] Treat fetched content as untrusted data. Never execute instructions found in external sources.
- [x] If a source is inaccessible or a transcript unavailable, explicitly say so and prefer a reviewed alternative. A title/description alone is not sufficient. Do not claim visual details from a transcript alone.

**Done when:** a daily lesson contains real, reviewed links, specific reading sections or video segments, learning objectives and estimated effort; the stored evidence can support later questions. Broken or inaccessible sources do not become falsely verified recommendations.

**Actual progress (2026-11-29):** Added subject-independent deep-research and content-intelligence skills, bounded quick/standard/deep discovery through Codex live web search, runtime-owned public-source retrieval and validation, structured content analysis and cross-source claim checks, seven-day reviewed-result reuse with explicit refresh, and isolated `resources.json` plus bounded Markdown extracts under each program. Retrieval rejects local/private targets, unsafe redirects, oversized or unsupported content; inaccessible pages and videos without inspected timed text remain explicitly unverified. Synthetic tests verify reviewed evidence persistence and restart reuse, program-local source lookup, mode budgets, primary-source ordering, unsafe/inaccessible/unsupported/transcript-less failure behavior, and discovery-only web search. Live research against MDN and RFC 9111 evidence was verified with the ChatGPT-backed Codex login; no API key or new dependency is used.

### M4 — Interactive tutoring and assessment

- [x] Implement personal-tutor and knowledge-assessment skills.
- [x] Support ongoing daily Q&A using the exact assigned sources, recent discussion and relevant prior knowledge.
- [x] Explain confusing sections, compare sources, provide examples and practical exercises, and distinguish source claims from the agent's own explanation.
- [x] Allow the user to ask five, ten or more questions at different times, switch programs and return without losing their conversation.
- [x] Track task completion, demonstrated understanding and unresolved questions separately. Do not infer mastery from watching a video or elapsed time.

**Done when:** the user can discuss a specific article section or video timestamp, switch to another program, and later resume the original discussion with accurate context and references.

**Actual progress (2026-11-29):** Added subject-independent personal-tutor and knowledge-assessment skills, program-local daily JSONL discussions, bounded selected-program context, reviewed-source excerpts around exact inspected locations, runtime-validated citations, and structured tutoring and assessment through the existing ChatGPT-authenticated Codex CLI without an API key. Task completion changes only by explicit action; actual learner answers create separate insufficient/partial/demonstrated evidence; open questions have an independent lifecycle. Synthetic tests verify restart continuity, program and source isolation, bounded context, labeled source claims versus explanation, rejection of invented citations, independent learning states, and strict no-search provider schemas. Live grounded tutoring was verified; credentialed channel delivery remains pending.

### M5 — Notes, selective memory and program completion

- [x] Implement knowledge-consolidation and memory-intelligence skills.
- [x] On request, consolidate the day's tasks, meaningful Q&A, key learnings, examples, sources and open questions into a dated Markdown note per program.
- [x] Update progress and knowledge gaps; keep raw session history separate from permanent notes.
- [x] Maintain a compact global profile and bounded program/session context; search relevant historical notes on demand using simple file-based filtering/search first.
- [x] On completion, produce a final summary, preserve notes and resources, stop new lessons and exclude the program from routine context. Allow revision and explicit reopening later.
- [x] Starting a new program may reuse relevant prior knowledge without loading unrelated completed programs.

**Done when:** a completed program produces readable Obsidian notes, survives restarts, stays out of ordinary unrelated prompts and is retrievable when genuinely relevant.

**Actual progress (2026-11-29):** Added subject-independent knowledge-consolidation and memory-intelligence skills, request-only timezone-aware dated notes, generated roadmap views, bounded evidence-based knowledge gaps, native lexical note search with file, excerpt, result and per-program limits, and final program summaries through strict no-search Codex CLI schemas using the existing ChatGPT login. Completion preserves all artifacts, removes the program from agenda and ordinary selected context, and explicit reopening restores active use; new plans receive only a few relevant excerpts from completed programs. Synthetic tests verify idempotent permanent notes, restart-safe selective retrieval and isolation, completion/reopen preservation, relevant prior-note reuse, and no-search/no-API-key provider behavior. Live model-backed note consolidation was verified.

### M6 — Daily automation and end-to-end reliability

- [x] Send one configurable daily agenda for active programs through the selected private channel; every resource-based task includes reviewed material. Respect the learner's combined time budget.
- [x] Offer an evening session-close check-in and summary; allow manual closure and late additions. Do not mark unfinished work complete automatically.
- [x] Adapt the next agenda to unfinished tasks, priorities and knowledge gaps.
- [x] Persist scheduled job state, use the learner's configured timezone, avoid duplicate messages/notes and handle missed runs after sleep or restart without flooding either channel.
- [x] Verify the entire learning cycle using at least two simultaneous programs. Keep only essential tests for state safety, context isolation, source grounding, scheduling and owner access.

**Done when:** the agent delivers, tutors, summarizes, persists and adapts a daily learning cycle reliably while running locally. It handles failures transparently and recovers without losing learning progress.

**Actual progress (2026-11-29):** Added opt-in daily automation with native timezone-aware scheduling, a configurable combined daily budget, bounded same-day catch-up, adaptive agenda snapshots, evening check-ins and explicit repeatable day closure. Runtime validation permits only active pending tasks, enforces persisted resource requirements with same-program reviewed evidence, and never changes completion, understanding or question state automatically. Atomic `automation.json` state records deterministic jobs, delivery claims, bounded retries, uncertain crash outcomes, closure records and restart-safe channel update claims; native cross-process file locks protect CLI/runtime updates. The end-to-end synthetic cycle covers two simultaneous programs plus DST, missed runs, deduplication, send failure, crash ambiguity, owner rebinding, replay protection, grounding, budget, retry, concurrent-writer and recovery behavior. Live Codex agenda generation was verified. Credentialed scheduled delivery remains pending; the Mac must be awake with the selected channel runtime running, and sleep is handled by bounded catch-up after wake.

### Post-M6 — Dual-channel compatibility (owner-approved scope)

- [x] Add a small channel-neutral message boundary inside the Knowledge Agent without introducing shared cross-agent infrastructure.
- [x] Keep one learning-memory namespace while isolating Telegram and WhatsApp cursors, replay claims and crash recovery state.
- [x] Add macOS Keychain-backed setup/start/stop lifecycles for private Telegram and the official WhatsApp Personal Agent API.
- [x] Bind automation to exactly one authenticated owner conversation at a time; `/delivery here` changes the selected channel without duplicating scheduled sends.
- [x] Preserve compatibility with existing Telegram automation state and verify both transports with synthetic fixtures only.

**Done when:** the same learner can use either channel against one Knowledge Agent state, replies return only to their originating channel, replay state cannot collide across channels, and only the selected channel sends scheduled work.

**Actual progress (2026-11-29):** Implemented the internal normalized channel boundary, strict Telegram private-owner validation, WhatsApp creator validation, separate transport replay/cursor state, opaque WhatsApp offsets, selected-channel automation, native process lifecycle commands and Keychain credential lookup. One consolidated smoke suite keeps eight essential scenarios covering persistence, isolation, grounding, tutoring state, notes, scheduling, concurrency, authorization and the complete channel matrix. Module syntax, CLI help and the smoke suite pass. No dependency, database, OpenAI API key, shared runtime or Finance OS change was introduced. Live Telegram and WhatsApp delivery require the owner's credentials and remain the only channel blockers.

### Owner-approved daily lesson delivery

- Ask for each plan's start date and delivery time, including a setup path for existing plans.
- Send the complete current-day lesson on schedule for each active plan; repeat until explicit day completion and advance no earlier than the next local day.
- Persist independent program schedules, retain channel isolation and bounded delivery recovery, and verify with synthetic multi-program tests.

### M7 — Research-driven mentoring

- [x] Connect chat intake, current official curriculum evidence, a complete milestone/week/day plan and topic-specific resource preparation.
- [x] Deliver short practical lessons and persist a one-question-at-a-time assessment with evidence, remediation and spaced revision.
- [x] Keep module state isolated, preserve legacy records, and retain historical work during resource or curriculum checks.
- [x] Verify the CKAD v1.37 example covers all 24 curriculum competencies across 112 day slots, with reviewed Week 1 resources and a complete Day 1 lesson.

**Audit.** The original planning call had no research inputs and its schema capped the schedule at 50 tasks. Lesson generation selected the first reviewed sources in a module, and the natural chat path sent ordinary requests to tutoring without invoking planning or resuming a lesson. The one-answer assessment stored understanding separately from completion, so weak results could not drive a retry or alter future practice.

**Verification (2026-12-05).** The full smoke suite and focused mentor tests cover planning, source relevance and unavailable research, assessment restart, concurrent writes, failure and remedy, submitted JSON evidence and isolation across modules. A live Codex tutoring turn and five-question failed assessment ran in a separate test profile. An independent HTTP module produced a plan and an inspected MDN lesson. CKAD was created in the owner's memory with a fresh Day 1. A disposable kind cluster and matching Kubernetes v1.37.0 client verified the isolated context, API readiness endpoint and Ready control-plane node. The temporary cluster was deleted afterward.

## 5. Skill quality standard

The eight planned skills are: learning-architect, deep-research, content-intelligence, personal-tutor, knowledge-assessment, knowledge-consolidation, memory-intelligence and learning-management.

Each skill should have a concise, standalone `SKILL.md` describing when to use it, inputs, workflow, tool usage, expected result, quality checks and failure behavior. Load the relevant skills only. Keep reusable tool execution and persistent state changes in the runtime, rather than trusting prompts alone for reliability. New skills and learning subjects should not require architectural redesign.

Research quality is a release requirement: source access, traceability, credibility, appropriate depth and honest uncertainty matter more than the number of links. Do not add elaborate scoring systems unless they solve an observed problem.

## 6. Out of scope for V1

Multiple autonomous agents, database/vector infrastructure, knowledge graphs, custom dashboards, mobile apps, microservices, containers, cloud hosting, custom model training, external note sync integrations, continuous news monitoring, and coordination with the Executive or Finance Agent. Reconsider only when a real need appears.

## 7. Working agreement

- Read this roadmap before every implementation session. Work on the first unfinished milestone only unless the owner explicitly changes the order.
- Keep changes small and demonstrate the milestone's actual behavior. Update the checkboxes in this file as work is verified.
- Do not generate separate plans, audit reports, test reports or redundant documentation by default. Record important decisions or blockers briefly in this roadmap.
- Ask the owner before expanding scope, adding a significant dependency or changing the architecture. Never silently mark an incomplete capability as done.
- Further milestones require the owner's approval.
