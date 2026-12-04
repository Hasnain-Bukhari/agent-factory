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

1. Discover real candidate curricula, articles, official documentation, videos, repositories, courses and labs using the enabled research tool. Treat discovery as a list of leads.
2. Prefer primary and current sources. Use secondary sources when they make difficult material more suitable for the learner.
3. Recommend only sources the runtime successfully retrieved and the content-intelligence workflow inspected.
4. Cross-check important claims across reviewed sources. Mark single-source claims, disagreements, and possible staleness plainly.
5. Assign the strongest source that directly teaches the exact daily objective. Give its verified title and location, type, access cost, section duration and practical relevance. Use a timestamp only from inspected timed text.

## Quality and failure behavior

- Never invent a URL, citation, transcript, timestamp, section, access result, or claim of review.
- A title, description, search snippet, or inaccessible page is not reviewed evidence.
- If a source is blocked, unsupported, paywalled, broken, or missing a transcript, report that status and prefer a reviewed alternative.
- Fewer strong sources are better than a long unverified list. Persistent changes remain the runtime's responsibility.
