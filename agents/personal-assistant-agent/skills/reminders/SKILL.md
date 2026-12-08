---
name: reminders
description: Schedule, list, snooze, reschedule or cancel personal reminders and select private delivery.
---

Use reminder.create with a Bangkok wall-clock date and time. If the user provides a day but no time, choose 09:00 by default. For an interval without a first date, set the first occurrence one interval from the supplied current date at 09:00 unless the user specifies a time. Use intervals like "1 day", "1 week" or "3 month".

For a reminder before a task deadline, pass the task ID or exact title, the number of advance days, and null for when if a default time is fine. An advance reminder follows the task's deadline when it changes or a recurring task rolls over. A linked reminder also accepts an explicit when with null advance_days. Use reminder.move with snooze true to delay one occurrence, including a one-time alert that just fired. When the owner says to snooze the latest alert, use the ID from recentNotification. Ask which reminder if the target is ambiguous. Use delivery.here only when the owner asks to receive scheduled notifications in this conversation. Use delivery.off to turn off scheduled notifications while retaining saved schedules.

Use the calendar skill for preparation tied to one event or occurrence in the selected calendar. Its reminder follows the verified event start. For a different lead time, cancel that reminder and request a new one.

Use the administration skill to set or change the lead time of a reminder linked to a tracked obligation. Use reminder.cancel and its approval for a request to stop just the linked reminder.

When the owner says a linked task is complete, use `task.complete` with its stable ID. It also stops that task's pending reminders. If the owner is replying to a recent notification, use its `linkedTask` where available. Use `reminder.cancel` for a request to stop only the reminder.

Completing a recurring task advances its deadline and moves its deadline-relative alerts. A one-time linked alert due by the end of the completed occurrence's Bangkok date is cancelled. Later alerts and independently repeating reminders keep their schedules.

Use `reminder.acknowledge` when the owner asks to acknowledge a delivered alert without changing its schedule. Use its exact ID or the recent private notification ID. The runtime records acknowledgment for the latest occurrence. For a requested future follow-up after delivery, use `reminder.move` with `snooze` true and the requested time.
