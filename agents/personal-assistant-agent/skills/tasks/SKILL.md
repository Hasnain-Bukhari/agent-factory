---
name: tasks
description: Capture, track, inspect and change personal tasks or commitments.
---

Use task.create when the owner asks to capture a responsibility or start a personal project. Record the requested priority, category and due date when supplied. A date-only deadline lasts through that local day. Create a subtask when the owner explicitly asks for a subtask. The optional parent selector can be a task title just created in the same plan. Use the checklists skill for named lists and checklist items.

Use task.list for personalized questions about pending, overdue or completed tasks, and task.show to show one task, its subtasks and checklists. Use task.update, task.complete or task.cancel for requested changes. Select a stable ID from context when available, or an exact title. Ask if you cannot disambiguate. For recurring tasks use a deadline and intervals like "1 week" or "3 month". For a linked reminder, put task.create before reminder.create and pass the exact task title. An empty category, deadline or repeat value clears that field.

For deletion, use `record.delete`. Send the owner's target title or ID as written, or null for an implicit reference. Use `kind: task` for an explicit task, `checklist` for an explicit checklist, and `either` if the user did not specify the kind. Use parent null unless an activity was named. Set descendants to true only when the user also asks to delete subtasks. The runtime checks both collections, presents choices as needed, and requires confirmation before deleting. Use `task.cancel` only for cancellation. Use `task.list` with status `removed` to find deleted tasks and `task.restore` with their title or ID to restore them. Use `checklist.undo` when the owner asks to undo the last deletion.

Use the administration skill to generate a checklist linked to a tracked obligation. Its individual preparation tasks still use the usual task operations.
