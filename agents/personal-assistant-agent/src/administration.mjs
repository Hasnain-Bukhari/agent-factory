import { addPreparationChecklist, formatParentChecklists } from './checklist-data.mjs';
import { administrationLabel, id, matchRecords, resolveRecord, writeReminder, writeTask } from './records.mjs';
import { addHistory } from './storage.mjs';
import { dateKey, displayTime, instant, shiftDay } from './time.mjs';

const types = {
  passport: ['Passport', 'Review passport renewal instructions', 'Gather renewal materials', 'Check appointment availability'],
  visa: ['Visa', 'Review visa renewal instructions', 'Gather application materials', 'Check appointment availability'],
  permit: ['Permit', 'Review permit renewal instructions', 'Gather application materials', 'Check submission options'],
  insurance: ['Insurance', 'Review coverage needs', 'Check renewal terms', 'Compare renewal options'],
  membership: ['Membership', 'Review membership benefits', 'Check renewal terms', 'Decide whether to renew'],
  subscription: ['Subscription', 'Review subscription use', 'Check renewal terms', 'Decide whether to renew'],
  warranty: ['Warranty', 'Review warranty coverage', 'Check whether any issues need attention', 'Review service options'],
  other: ['Administrative deadline', 'Review preparation requirements', 'Gather supporting materials', 'Check submission options']
};

export const administrationReads = new Set(['admin.list', 'admin.show']);
const key = text => text.toLowerCase();
const obligations = state => state.obligations ?? [];
const preparation = (state, record) => state.tasks.filter(task => task.preparation?.obligation === record.id);
const currentReminder = (state, record) => state.reminders.find(reminder =>
  reminder.adminLink?.obligation === record.id && reminder.status !== 'cancelled');
const typeName = record => types[record.kind][0];

function dateOnly(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('Use a Bangkok date in YYYY-MM-DD format for this obligation.');
  instant(value, true);
  return value;
}

function find(state, query, status, limit) {
  const records = obligations(state)
    .filter(record => status === 'all' || record.status === status)
    .map(record => ({ ...record, category: record.kind }))
    .sort((left, right) => left.due.localeCompare(right.due));
  return matchRecords(records, query, limit);
}

export function administrationContext(state, query) {
  return query ? find(state, query, 'all', 5).map(({ id, title, kind, due, status }) => ({ id, title, kind, due, status })) : [];
}

function displayObligation(record, now) {
  const name = record.title === typeName(record) ? record.title : record.title + ' · ' + typeName(record);
  const status = record.status === 'active' && record.due < dateKey(now) ? 'overdue' : record.status;
  return name + ' · due ' + record.due + ' (Bangkok) · ' + status + ' [' + record.id + ']';
}

function show(state, record, now) {
  const reminder = currentReminder(state, record);
  return [displayObligation(record, now),
    record.reference && 'Document reference · ' + record.reference,
    reminder && reminder.adminLink.cutoff > now && 'Advance reminder · ' + displayTime(reminder.nextAt) + ' (Bangkok)'
      + (reminder.status === 'fired' ? ' · processed' : '') + ' [' + reminder.id + ']',
    formatParentChecklists(state, record.id)
  ].filter(Boolean).join('\n');
}

function retireReminder(state, reminder, now) {
  if (!reminder) return;
  reminder.status = 'cancelled';
  reminder.updatedAt = now;
  addHistory(state, now, 'admin.retire_reminder', reminder.id);
}

const reminderTitle = record => record.title + ' · due ' + record.due + ' (Bangkok) [' + record.id + ']';

function save(state, record, action, now, onRecord) {
  const previous = record.id ? currentReminder(state, record) : null;
  const title = action.label === null ? record.title : administrationLabel(action.label);
  const due = action.due === null ? record.due : dateOnly(action.due);
  const reference = action.reference === null ? record.reference
    : action.reference === '' ? null : administrationLabel(action.reference);
  const duplicate = obligations(state).find(item => item.id !== record.id && item.status === 'active'
    && item.kind === record.kind && key(item.title) === key(title) && item.due === due);
  if (duplicate) {
    onRecord?.(duplicate.id);
    return 'Already tracking ' + displayObligation(duplicate, now) + '.';
  }
  const leadDays = action.advance_days ?? previous?.adminLink.leadDays;
  const reschedule = leadDays != null && (!previous || previous.adminLink.leadDays !== leadDays || record.due !== due);
  const when = reschedule ? shiftDay(due, -leadDays) + 'T09:00' : null;
  const cutoff = reschedule ? instant(due, true) : null;
  const elapsed = when !== null && instant(when) <= now;
  if (elapsed && action.advance_days !== null) throw new Error('That advance reminder time has passed. Choose a shorter lead time or save the date by itself.');

  const creating = !record.id;
  if (creating) {
    Object.assign(record, { id: id('adm'), createdAt: now, status: 'active' });
    (state.obligations ??= []).push(record);
  }
  Object.assign(record, { title, due, reference, updatedAt: now });
  onRecord?.(record.id);
  addHistory(state, now, action.op, record.id);
  const reply = (creating ? 'Tracking ' : 'Updated ') + displayObligation(record, now) + '.';
  if (!reschedule) {
    if (previous) previous.title = reminderTitle(record);
    return reply;
  }
  retireReminder(state, previous, now);
  if (elapsed) return reply + '\nThe previous lead time has already passed for this date. Choose a shorter lead time.';
  const scheduled = writeReminder(state, {
    op: 'admin.schedule_reminder', title: reminderTitle(record), when, repeat: null, task: null, advance_days: null
  }, now, { obligation: record.id, cutoff, leadDays });
  return reply + '\n' + scheduled;
}

function prepare(state, record, steps, now) {
  const labels = (steps.length ? steps : types[record.kind].slice(1)).map(administrationLabel);
  const existing = preparation(state, record);
  const used = new Set(existing.flatMap(task => [task.preparation.key, key(task.title)]));
  const additions = new Map(labels.map(label => [key(label), label]));
  for (const label of used) additions.delete(label);
  if (existing.length + additions.size > 8) throw new Error('An obligation can have up to eight preparation steps.');
  const previous = state.tasks.length;
  for (const [step, title] of additions) {
    writeTask(state, { op: 'task.create', title, due: null, priority: null, category: 'administration', parent: null, repeat: null },
      now, { obligation: record.id, key: step });
  }
  addPreparationChecklist(state, record.id, state.tasks.slice(previous), { requireOpen: true });
  return (additions.size ? 'Added preparation tasks.\n' : 'Those preparation steps are already on this checklist.\n') + show(state, record, now);
}

export function administrationAction(state, action, now, onRecord) {
  if (action.op === 'admin.list') {
    const matches = find(state, action.query, action.status, 12);
    return matches.length ? matches.map(item => '- ' + displayObligation(item, now)).join('\n')
      : 'No matching administrative obligations.';
  }
  if (action.op === 'admin.track') {
    return save(state, { kind: action.kind, title: types[action.kind][0], reference: null }, action, now, onRecord);
  }
  const record = resolveRecord(obligations(state), action.id);
  onRecord?.(record.id);
  if (action.op === 'admin.show') return show(state, record, now);
  if (record.status === 'completed') return 'Already completed ' + displayObligation(record, now) + '.';
  if (action.op === 'admin.update') return save(state, record, action, now);
  if (action.op === 'admin.prepare') return prepare(state, record, action.steps, now);
  if (action.op !== 'admin.complete') throw new Error('That administrative action is unavailable.');
  retireReminder(state, currentReminder(state, record), now);
  record.status = 'completed';
  record.updatedAt = now;
  addHistory(state, now, action.op, record.id);
  return 'Completed ' + displayObligation(record, now) + '.';
}
