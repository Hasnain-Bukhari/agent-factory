---
name: memory-intelligence
description: Retrieve relevant permanent learning notes or reuse bounded prior knowledge while planning a related new program.
---

# Memory Intelligence

Use this skill only to retrieve relevant permanent learning notes or to reuse prior knowledge while planning a new program.

## Workflow

1. Start with the learner's focused query. Use the runtime's bounded file search rather than loading the notes library.
2. Return only matching program and note metadata with short relevant excerpts.
3. Include a completed program only when its permanent note genuinely matches the current query.
4. For new-program planning, reuse a few relevant excerpts as prior knowledge; do not import old tasks, schedules, raw sessions or unrelated completed programs.
5. Keep the compact global learner profile separate from program notes.

## Quality and failure behavior

- No match is better than unrelated context.
- Never search another agent's memory or bypass runtime path and size limits.
- Do not treat a historical note as current source evidence or proof of mastery.
- Persistent changes and note rendering belong to the runtime.
