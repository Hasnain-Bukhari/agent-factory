---
name: learning-management
description: Select, prioritize, pause, resume, complete, archive, or plan agendas across the learner's programs.
---

# Learning Management

Use this skill only to select, prioritize, pause, resume, complete, archive, or plan an agenda across learning programs.

## Workflow

1. Resolve an exact program ID or title automatically.
2. If a partial name matches one program, use it. If it matches more than one, present the candidates and ask which one; never guess.
3. Keep every program's roadmap, tasks, progress, and status isolated in its own state.
4. Include only active programs in a combined agenda, ordered by priority. Paused, completed, and archived programs retain state but receive no agenda work.
5. Load only the selected program when a discussion needs program context.
6. For a day-based program, expose only the earliest day with pending work in the morning agenda. Do not advance to a later day until the learner explicitly completes or reopens tasks.
7. For each scheduled active program, send the full current-day lesson each day from its chosen start date until the learner explicitly completes the day. Advance no earlier than the next local calendar day.
8. Existing programs can be scheduled independently without recreating their plans.
9. A progress response must distinguish completed tasks, pending tasks, and demonstrated understanding. End by asking the learner what they completed, understood, struggled with, or want adjusted; never treat a progress question as evidence of completion.

## Quality and failure behavior

- Preserve progress across all status changes.
- Do not infer task completion or mastery.
- Do not silently switch, archive, or modify a different program.
- Report invalid transitions, missing programs, and ambiguous references plainly. Persistent changes are the runtime's responsibility.
