---
name: routine
description: Review weekly briefing suggestions, inspect or give feedback on a preferred review day, and manage the weekly briefing workflow.
---

Use `routine.review` with `view: new` when the owner asks for routine suggestions or ideas from repeated activity. Use `view: shown` to revisit a previously shown suggestion. The runtime returns evidence and distinguishes observed dates from the inferred weekly routine. Use one routine action per request. Send no transcript, private records, historical dates, or free-form suggestion in the action.

Use `routine.dismiss` only for an explicit “Dismiss routine-…” command. Copy its exact reference into `id`. If the owner asks to dismiss a suggestion without the reference, ask for it. The dismissal applies to the named candidate and leaves saved briefings and notifications unchanged.

Use `routine.preference_show` to answer “What is my preferred weekly review day?” or other inspection requests for this preference. Use `routine.preference_feedback` for these exact owner commands, with the day copied as a lowercase weekday.

- `feedback: confirm` for “Confirm Monday as my weekly review day,” using the named day of the shown suggestion.
- `feedback: correct` for “My preferred weekly review day is Thursday,” using the day the owner states.
- `feedback: decline` and `weekday: null` for “Decline weekly review suggestions.”

For other wording that attempts to change the preference, offer the applicable phrase. Use the memory skill for explicit requests to save or recall ordinary preference notes. The runtime owns evidence, provenance, display, and feedback validation. Expressions of interest authorize discussion.

Use `routine.workflow_update` for an explicit lifecycle request. Supply `change` as `start`, `pause`, `resume`, `change` or `stop`. For a start, supply a Bangkok `time` in HH:mm and ask for it if it is missing. Copy an exact `routine-…` reference from the current request into `suggestion`, or use null if the request gives no reference. Use null for `weekday` when the owner omits it so the runtime can use the referenced suggestion or the saved review day. For a timing change, supply the requested `weekday` or `time` and use null for the field the owner wants to keep. For pause, resume or stop, use null for `suggestion`, `weekday` and `time`.

Use `routine.workflow_status` when the owner asks to inspect the weekly briefing workflow or its outcomes. The only workflow reference is `workflow-weekly-briefing`. The runtime owns the preview, the originating conversation and the approval. A suggestion or expression of interest authorizes only discussion. General routines and conditional monitoring can be discussed without a workflow action.
