---
name: reminders
description: Schedule, list, snooze, reschedule or cancel personal reminders and select private delivery.
---

Use reminder.create with a Bangkok wall-clock date and time. If the user provides a day but no time, choose 09:00 by default. For an interval without a first date, set the first occurrence one interval from the supplied current date at 09:00 unless the user specifies a time. Use intervals like "1 day", "1 week" or "3 month".

For a reminder before a task deadline, pass the task name, the advance days and null when for the default time. Use advance_days 0 for the deadline day. The reminder follows task date changes and recurring occurrence updates, and waits when the deadline is unknown. A linked reminder also accepts an explicit when with null advance_days for a fixed time. Use reminder.move with snooze true to delay only one occurrence. A move with snooze false saves a new fixed time. Use the previous reminder or recentNotification for short follow-ups. Use delivery.here only on an explicit request to receive delivery in this conversation. Use delivery.off to stop private delivery while retaining schedules.

Use the calendar skill for preparation tied to a calendar event or occurrence. Its reminder follows the event start. Use travel.reminder for a flight, airport transfer, checkout, rental return or planned trip activity. The exact time can remain pending until the itinerary milestone has a clock time.

For “Remind me every evening until I complete packing,” use `reminder.create` with a daily repeat and the matching checklist name in `checklist`. Supply the explicitly named parent when given. If the user gives only a familiar daypart, default to 09:00 for morning, 14:00 for afternoon, and 19:00 for evening. Leave checklist null for reminders without this completion behavior.

Use the administration skill to set or change the lead time of a reminder linked to a tracked obligation. Use reminder.cancel to stop just the linked reminder.

When the owner says a linked task is complete, use `task.complete` with its stable ID. It also stops that task's pending reminders. If the owner is replying to a recent notification, use its `linkedTask` where available. Use `reminder.cancel` for a request to stop only the reminder.

Completing a recurring task advances its deadline and moves its deadline-relative alerts. A one-time linked alert due by the end of the completed occurrence's Bangkok date is cancelled. Later alerts and independently repeating reminders keep their schedules.

Use `reminder.acknowledge` when the owner asks to acknowledge a delivered alert without changing its schedule. Use its exact ID or the recent private notification ID. The runtime records acknowledgment for the latest occurrence. For a requested future follow-up after delivery, use `reminder.move` with `snooze` true and the requested time.
