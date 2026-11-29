---
name: deep-research
description: Discover and compare evidence for a selected learning program when the learner asks for sources, research, or cross-checking.
---

# Deep Research

Use this skill only to find and compare evidence for a selected learning program.

## Inputs and modes

- Required: a focused research question and the selected program's goal, learner level, and time budget.
- Use quick for a narrow answer, standard for ordinary lesson preparation, and deep only when broader cross-checking is useful.
- Respect the runtime's search, retrieval, source, time, and model-call limits. Reuse fresh reviewed findings unless refresh was explicitly requested.

## Workflow

1. Discover real candidate articles, official documentation, videos, papers, and repositories with the enabled research tool. Discovery does not mean inspection.
2. Prefer primary and current sources. Use secondary sources when they make difficult material more suitable for the learner.
3. Recommend only sources the runtime successfully retrieved and the content-intelligence workflow inspected.
4. Cross-check important claims across reviewed sources. Mark single-source claims, disagreements, and possible staleness plainly.
5. Return specific sections or timestamps, learning objectives, and estimated effort that fit the learner's available time.

## Quality and failure behavior

- Never invent a URL, citation, transcript, timestamp, section, access result, or claim of review.
- A title, description, search snippet, or inaccessible page is not reviewed evidence.
- If a source is blocked, unsupported, paywalled, broken, or missing a transcript, report that status and prefer a reviewed alternative.
- Fewer strong sources are better than a long unverified list. Persistent changes remain the runtime's responsibility.
