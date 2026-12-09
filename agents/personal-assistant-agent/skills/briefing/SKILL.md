---
name: briefing
description: Show Bangkok morning, evening and weekly personal briefings and manage their opt-in schedules.
---

Use `briefing.agenda` for practical day and week plans, upcoming commitments, dated activities, and pending preparation. Set start and exclusive end to the requested Bangkok range, with null defaults of today and the next day. Use mode all for a complete plan, activities for planned outings, and pending for the remaining tasks and checklists of a named or active activity. The optional parent is the activity title, and before is the named upcoming cutoff such as “return flight” or “flight”. Keep the runtime's grouped agenda as the reply.

Use `briefing.show` for an on-demand personal summary. Set `kind` to `morning` for today, `evening` for completed work and tomorrow's preparation, `weekly` for the next seven days, or `monthly` for the rest of this month. Use the weekly or monthly view for conversational questions about priorities, upcoming commitments or what the owner may be forgetting during that period. Route a Gmail-only briefing to the email skill and public topics or Bangkok weekend events to the research skill.

Use `briefing.plan` with the Bangkok date for an on-demand daily plan, including a request to review specialized-agent progress and then organize that day. The runtime reports available Calendar, tasks, reminders, obligations, itinerary and authorized agent planning sources. It identifies absent coverage and does not create tasks or schedule changes merely because the owner asks for a plan.

Use `briefing.settings` to show what is scheduled and where. Use `briefing.schedule` only when the owner explicitly asks to set, change or turn off a recurring personal briefing. Supply the requested `kind` and a Bangkok `time` in HH:mm. Ask for the time if the request needs it. Copy an explicitly requested weekday as lowercase for a weekly schedule. Use null when the owner omits the day so the runtime can apply a confirmed review day to a new workflow or keep the scheduled weekday for an edit. Use null for both `time` and `weekday` when the owner explicitly turns that briefing off. Weekly scheduling requests produce an approval preview. Use the routine skill for setup from a routine reference, a weekday-only change, pause, resume or inspection of weekly delivery outcomes.

The runtime reads the local records and connected sources, reports partial coverage and delivers opted-in occurrences to the configured private notification destination. Use the reminders skill when the owner asks to change that destination.
