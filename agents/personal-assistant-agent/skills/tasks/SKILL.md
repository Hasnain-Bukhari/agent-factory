---
name: tasks
description: Capture, track, inspect and change personal tasks or commitments.
---

Use task.create to capture a responsibility or start a personal project. Record the requested description, priority, category and deadline. A date-only deadline lasts through that local day. For an approximate deadline such as Saturday morning, pass the date and due_period morning. Use the same field for afternoon, evening or night. Use parent for a named task, project, trip, event, planned activity or obligation when the request establishes that relationship. A parent can have been created earlier in the same plan. Use the checklists skill for named lists and checklist items.

Use task.list for pending, overdue or completed tasks, and task.show for one task, its subtasks and checklists. Use task.update, task.complete, task.reopen or task.cancel for changes. Pass the named task exactly as the owner identifies it or use a recent matching task for pronouns. The runtime can resolve null for implicit task updates and completion. Never create a replacement for a requested edit. Use parent standalone to move a task out of an activity. For recurring tasks use a deadline and intervals like "1 week" or "3 month". An empty category, deadline or repeat value clears that field.

“Remind me to buy sunscreen tomorrow” captures the responsibility plus one linked reminder. Use task.create followed by reminder.create with the task title, advance_days 0, and null when unless a precise reminder time was specified. Then the reminder follows the task's deadline. “Move that task to Friday” updates only the task. The runtime moves its deadline-relative reminder. Use a standalone reminder when the request is for a simple alert alone.

For deletion, use `record.delete`. Pass the task name or context reference, or null for an implicit reference. Use kind task for an explicit task and either when the kind is unspecified. Use parent null unless an activity was named. Set descendants to true only when the owner also asks to delete subtasks. One task can be removed and restored immediately. The runtime asks before a bulk removal. Use `task.list` with status removed to find deleted tasks and `task.restore` with the task name to restore it. Use `checklist.undo` for the last supported change.

Use the administration skill to generate a checklist linked to a tracked obligation. Its individual preparation tasks still use the usual task operations.
