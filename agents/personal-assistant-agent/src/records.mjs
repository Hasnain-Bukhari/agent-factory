import { randomUUID } from 'node:crypto';
import { addHistory } from './storage.mjs';
import { dateKey, displayTime, instant, localTime, nextOccurrence, recurrence, shiftDay } from './time.mjs';

export const DEFAULT_NAME = 'Personal Assistant';
export const containsSensitive = value => /(?:\b\d{6,}:[\w-]{20,}\b|-----BEGIN [^-]+PRIVATE KEY-----|\b(?:password|passcode|api[\s-]?key|private key|recovery code|(?:bot|refresh|access) token|token|passport number|national id|credit card number|bank account number)\s*(?:[:=]|is\b)\s*\S|\b(?:AIza[\w-]{30,}|ya29\.[\w-]{15,}|sk-[\w-]{20,}))/iu.test(value);
const normalize = text => String(text ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
const STOP_WORDS = new Set(['a', 'about', 'an', 'and', 'are', 'did', 'do', 'i', 'is', 'me', 'my', 'of', 'on', 'the', 'to', 'was', 'what', 'where']);

export function terms(text) {
  return [...new Set(normalize(text).match(/[\p{L}\p{N}]+/gu) || [])].filter(word => !STOP_WORDS.has(word)).slice(0, 24);
}

export function matchRecords(records, query, limit = 12) {
  const keywords = terms(query);
  if (!query?.trim()) return records.slice(0, limit);
  const literal = normalize(query);
  return records.map(record => {
    const title = normalize(record.title);
    const content = normalize([record.title, record.category, record.body].join(' '));
    const full = new Set(content.match(/[\p{L}\p{N}]+/gu) ?? []);
    const score = Number(record.id === literal) * 100 + Number(title === literal) * 30
      + Number(title.includes(literal)) * 8 + keywords.filter(word => full.has(word) || title.includes(word)).length;
    return { record, score };
  }).filter(item => item.score > 0).sort((a, b) => b.score - a.score).slice(0, limit).map(item => item.record);
}

function requireText(value, label) {
  const text = value?.trim();
  if (!text || /[\p{Cc}\p{Cf}]/u.test(text.replace(/[\n\t]/g, ''))) throw new Error('Please provide a valid ' + label + '.');
  return text;
}

export function administrationLabel(value) {
  const text = value.normalize('NFKC').trim().replace(/ +/g, ' ');
  const word = /^[\p{L}][\p{L}\p{M}]{0,23}(?:[-’'][\p{L}][\p{L}\p{M}]{0,23})?$/u;
  const words = text.split(' ');
  if (text.length > 72 || words.length > 8 || /\p{C}|[^\S ]/u.test(value)
    || words.some(part => !word.test(part) || /^[A-Z]{5,}$/.test(part)) || containsSensitive(text)
    || /\b(?:passport|visa|permit|policy|account|document|membership|warranty|serial|identification) (?:number|identifier)\b/i.test(text)) {
    throw new Error('Use a short descriptive label with words only. Leave out identifiers, links and document contents.');
  }
  return text;
}

function ensureSafeNote(value) {
  if (containsSensitive(value)) {
    throw new Error('Keep credentials and sensitive identification numbers out of personal notes.');
  }
  return value;
}

export function resolveRecord(records, selector) {
  const requested = normalize(selector);
  if (!requested) throw new Error('Which record should I use? Please give its name or ID.');
  const direct = records.find(record => record.id === requested);
  if (direct) return direct;
  const named = records.filter(record => normalize(record.title) === requested);
  if (named.length === 1) return named[0];
  if (named.length > 1) throw new Error('More than one record has that title. Please choose an ID.');
  throw new Error('I could not match that record. Please give its exact title or ID.');
}

export const id = prefix => prefix + '-' + randomUUID().replaceAll('-', '').slice(0, 16);
const formatRows = (records, format, empty) => records.length ? records.map(format).join('\n') : empty;
export const taskLine = record => '- ' + record.title + (record.due ? ' · due ' + record.due.replace('T', ' ') : '') + ' · '
  + record.priority + ' · ' + record.status + (record.category ? ' · ' + record.category : '') + (record.parent ? ' · subtask of ' + record.parent : '') + ' [' + record.id + ']';
const noteLine = record => '- ' + record.title + ' [' + record.id + '] · ' + record.kind + (record.category ? ' · ' + record.category : '') + '\n  ' + record.body;
const reminderLine = record => '- ' + record.title + ' · ' + displayTime(record.nextAt) + (record.repeat ? ' · every ' + record.repeat.interval + ' ' + record.repeat.unit + (record.repeat.interval > 1 ? 's' : '') : '') + ' [' + record.id + ']';
const active = record => record.status === 'pending';
export const visibleTasks = state => state.tasks.filter(task => task.status !== 'removed');
const scheduled = record => ['pending', 'waiting'].includes(record.status);
const awaitingDelivery = (state, reminder) => Object.values(state.deliveries).some(job =>
  job.kind === 'reminder' && job.subject === reminder.id && ['sending', 'retry'].includes(job.status));
export const overdue = (record, now) => record.due && (record.due.length === 10 ? record.due < dateKey(now) : instant(record.due) < now);
const equalRepeat = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function dueDate(value) {
  if (!value) return null;
  instant(value, true);
  return value;
}

function advanceReminderTime(due, days, time) {
  return shiftDay(due.slice(0, 10), -days) + (time || due.slice(10) || 'T09:00');
}

function updateAdvanceReminders(state, task, now) {
  for (const reminder of state.reminders.filter(record => record.task === task.id && record.status !== 'cancelled' && record.advanceDays != null)) {
    reminder.status = task.due ? 'pending' : 'waiting';
    if (task.due) reminder.nextAt = reminder.anchor = instant(advanceReminderTime(task.due, reminder.advanceDays, reminder.advanceTime));
    reminder.updatedAt = now;
  }
}

function cancelTaskReminders(state, task, at, matches) {
  let count = 0;
  for (const reminder of state.reminders.filter(item => item.task === task.id && (scheduled(item) || awaitingDelivery(state, item)))) {
    if (matches && !matches(reminder)) continue;
    reminder.status = 'cancelled';
    reminder.updatedAt = at;
    addHistory(state, at, 'reminder.cancel-on-task-close', reminder.id);
    count++;
  }
  return count;
}

export function removeTasks(state, task, descendants, at) {
  const seen = new Set([task.id]);
  const selected = [task];
  const visible = visibleTasks(state);
  for (let index = 0; descendants && index < selected.length; index++) {
    for (const child of visible.filter(record => record.parent === selected[index].id && !seen.has(record.id))) {
      selected.push(child);
      seen.add(child.id);
    }
  }
  let reminders = 0;
  for (const record of selected) {
    record.removal = { root: task.id, status: record.status };
    record.status = 'removed';
    record.updatedAt = at;
    reminders += cancelTaskReminders(state, record, at);
  }
  return { tasks: selected.length, reminders };
}

export function restoreTasks(state, task, at) {
  const selected = state.tasks.filter(record => record.status === 'removed'
    && (record.id === task.id || record.removal?.root === task.id));
  for (const record of selected) {
    record.status = record.removal.status;
    record.updatedAt = at;
    delete record.removal;
  }
  return selected.length;
}

export function writeTask(state, action, now, preparation = null, onRecord) {
  const creating = action.op === 'task.create';
  const current = creating ? null : resolveRecord(state.tasks.filter(active), action.id);
  const linked = preparation ?? current?.preparation;
  const title = action.title === null ? current?.title : linked ? administrationLabel(action.title) : requireText(action.title, 'task title');
  const due = action.due === null ? current?.due ?? null : dueDate(action.due);
  const repeat = action.repeat === null ? current?.repeat ?? null : recurrence(action.repeat);
  if (repeat && !due) throw new Error('A repeating task needs a first deadline.');
  const priority = action.priority ?? current?.priority ?? 'normal';
  const category = action.category === null ? current?.category ?? null : action.category.trim() || null;
  const preparationCategory = linked?.trip ? 'travel' : 'administration';
  if (linked && (repeat || category !== preparationCategory)) {
    throw new Error('Preparation tasks stay in ' + preparationCategory + ' and are one-time tasks.');
  }
  const parent = creating && action.parent ? resolveRecord(state.tasks.filter(active), action.parent).id : current?.parent ?? null;
  const duplicate = state.tasks.find(item => item.id !== current?.id && active(item) && normalize(item.title) === normalize(title)
    && item.due === due && item.parent === parent && item.preparation?.obligation === linked?.obligation
    && item.preparation?.trip === linked?.trip);
  if (duplicate) {
    onRecord?.(duplicate.id);
    return 'Already on your task list: ' + duplicate.title + ' [' + duplicate.id + '].';
  }
  const record = current ?? { id: id('task'), createdAt: now, status: 'pending' };
  onRecord?.(record.id);
  const anchor = repeat ? (current?.due === due && equalRepeat(current.repeat, repeat) ? current.anchor : instant(due, true)) : null;
  const dueChanged = current?.due !== due;
  if (current && !dueChanged && current.title === title && current.priority === priority && current.category === category
    && equalRepeat(current.repeat, repeat)) return 'Already current · ' + taskLine(record).slice(2);
  Object.assign(record, { title, due, repeat, anchor, priority, category, parent, updatedAt: now });
  if (preparation) record.preparation = preparation;
  if (creating) state.tasks.push(record);
  else if (dueChanged) updateAdvanceReminders(state, record, now);
  addHistory(state, now, action.op, record.id);
  return (creating ? 'Added task ' : 'Updated task ') + taskLine(record).slice(2);
}

function finishTask(state, action, now) {
  const record = resolveRecord(visibleTasks(state), action.id);
  if (!active(record)) return 'Task ' + record.title + ' is already ' + record.status + '.';
  if (action.op === 'task.complete' && record.repeat) {
    const occurrenceEnds = instant(shiftDay(record.due.slice(0, 10), 1), true);
    cancelTaskReminders(state, record, now, reminder => !reminder.repeat && reminder.advanceDays == null
      && (reminder.nextAt < occurrenceEnds || reminder.nextAt <= now));
    const next = nextOccurrence(record.anchor, record.repeat, [now, instant(record.due, true)].sort().at(-1));
    record.due = record.due.length === 10 ? dateKey(next) : localTime(next);
    record.updatedAt = now;
    updateAdvanceReminders(state, record, now);
    addHistory(state, now, action.op, record.id);
    return 'Completed this occurrence of ' + record.title + '. Next due ' + record.due.replace('T', ' ') + ' [' + record.id + '].';
  }
  record.status = action.op === 'task.complete' ? 'completed' : 'cancelled';
  record.updatedAt = now;
  cancelTaskReminders(state, record, now);
  addHistory(state, now, action.op, record.id);
  return (record.status === 'completed' ? 'Completed task ' : 'Cancelled task ') + record.title + ' [' + record.id + '].';
}

function writeNote(state, action, now) {
  const creating = action.op === 'note.create';
  const current = creating ? null : resolveRecord(state.notes, action.id);
  const title = action.title === null ? current.title : ensureSafeNote(requireText(action.title, 'note title'));
  const body = action.body === null ? current.body : ensureSafeNote(requireText(action.body, 'note'));
  const category = action.category === null ? current?.category ?? null : ensureSafeNote(action.category.trim()) || null;
  const kind = action.kind ?? current?.kind ?? 'note';
  const duplicate = state.notes.find(item => item.id !== current?.id && !item.archived
    && normalize(item.title) === normalize(title) && normalize(item.body) === normalize(body));
  if (duplicate) return 'That note is already saved as ' + duplicate.title + ' [' + duplicate.id + '].';
  const record = current ?? { id: id('note'), createdAt: now, archived: false };
  Object.assign(record, { title, body, category, kind, certainty: current?.certainty ?? 'confirmed', updatedAt: now });
  if (creating) state.notes.push(record);
  addHistory(state, now, action.op, record.id);
  return (creating ? 'Saved note ' : 'Updated note ') + title + ' [' + record.id + '].';
}

export function writeReminder(state, action, now, adminLink = null) {
  const task = action.task ? resolveRecord(state.tasks.filter(active), action.task) : null;
  const title = requireText(action.title, 'reminder title');
  const repeat = recurrence(action.repeat);
  let when = action.when;
  let advanceTime = null;
  if (action.advance_days !== null) {
    if (!task?.due) throw new Error('The linked task needs a deadline before I can set an advance reminder.');
    if (repeat) throw new Error('Use an explicit first time for a repeating reminder.');
    if (when) {
      instant(when, true);
      advanceTime = when.slice(10);
    }
    when = advanceReminderTime(task.due, action.advance_days, advanceTime);
  }
  if (!when) throw new Error('When should I send the reminder?');
  const nextAt = instant(when.length === 10 ? when + 'T09:00' : when);
  if (nextAt <= now) throw new Error('The reminder time has passed. Choose a future time.');
  const duplicate = state.reminders.find(item => active(item) && normalize(item.title) === normalize(title) && item.nextAt === nextAt
    && item.task === (task?.id ?? null) && item.adminLink?.obligation === adminLink?.obligation && equalRepeat(item.repeat, repeat));
  if (duplicate) return 'That reminder is already scheduled: ' + reminderLine(duplicate).slice(2);
  const record = { id: id('rem'), title, nextAt, anchor: nextAt, repeat, task: task?.id ?? null, status: 'pending', advanceDays: action.advance_days, advanceTime, createdAt: now, updatedAt: now };
  if (adminLink) record.adminLink = adminLink;
  state.reminders.push(record);
  addHistory(state, now, action.op, record.id);
  return 'Scheduled reminder ' + reminderLine(record).slice(2) + (state.settings.destination ? '.' : '. Select a private delivery conversation to receive it.');
}

export function savePreparationReminder(state, link, nextAt, title, now) {
  const previous = state.reminders.find(item => item.status !== 'cancelled' && item.eventLink?.id === link.id
    && item.eventLink.connection === link.connection && item.eventLink.leadMinutes === link.leadMinutes
    && (item.status === 'pending' || item.eventLink.startsAt === link.startsAt));
  if (previous) return 'That preparation reminder already exists [' + previous.id + '].';
  const record = { id: id('rem'), title, nextAt, anchor: nextAt, repeat: null, task: null, status: 'pending',
    advanceDays: null, advanceTime: null, eventLink: link, createdAt: now, updatedAt: now };
  state.reminders.push(record);
  addHistory(state, now, 'calendar.prepare_reminder', record.id);
  return 'Scheduled preparation reminder ' + reminderLine(record).slice(2)
    + (state.settings.destination ? '.' : '. Select a private delivery conversation to receive it.');
}

export function actionTarget(state, action) {
  const records = { 'task.cancel': visibleTasks(state), 'note.delete': state.notes, 'reminder.cancel': state.reminders }[action.op];
  return resolveRecord(records, action.id);
}

export function localAction(state, action, now, onRecord) {
  switch (action.op) {
    case 'identity.show': return 'I’m ' + (state.settings.agent_name ?? DEFAULT_NAME) + '.';
    case 'identity.set': {
      const name = action.title.trim();
      if (!name || [...name].length > 60 || /[\p{Cc}\p{Cf}]/u.test(name) || !/[\p{L}\p{N}]/u.test(name)) throw new Error('Choose a name of 1–60 characters with a letter or number.');
      state.settings.agent_name = name;
      addHistory(state, now, action.op, null);
      return 'I’m now ' + name + '.';
    }
    case 'identity.reset':
      state.settings.agent_name = null;
      addHistory(state, now, action.op, null);
      return 'My name is reset to ' + DEFAULT_NAME + '.';
    case 'task.create': case 'task.update': return writeTask(state, action, now, null, onRecord);
    case 'task.rename_linked': {
      const record = resolveRecord(visibleTasks(state), action.id);
      if (record.status === 'cancelled') throw new Error('That linked task has been cancelled.');
      record.title = record.preparation ? administrationLabel(action.title) : requireText(action.title, 'task title');
      record.updatedAt = now;
      addHistory(state, now, action.op, record.id);
      return;
    }
    case 'task.reopen_linked': {
      const record = resolveRecord(visibleTasks(state), action.id);
      if (record.status !== 'completed') throw new Error('That linked task is unavailable.');
      record.status = 'pending';
      record.updatedAt = now;
      addHistory(state, now, action.op, record.id);
      return;
    }
    case 'task.complete': case 'task.cancel': return finishTask(state, action, now);
    case 'task.list': {
      const tasks = action.status === 'removed' ? state.tasks : visibleTasks(state);
      const listed = tasks.filter(task => {
        if (action.status === 'overdue') return active(task) && overdue(task, now);
        return action.status === 'all' || task.status === action.status;
      });
      return formatRows(matchRecords(listed, action.query), taskLine, 'No matching tasks.');
    }
    case 'note.create': case 'note.update': return writeNote(state, action, now);
    case 'note.search':
      return formatRows(matchRecords(state.notes.filter(note => note.archived === action.archived), action.query, 5), noteLine, 'No matching notes.');
    case 'note.archive': case 'note.delete': {
      const record = resolveRecord(state.notes, action.id);
      if (action.op === 'note.archive') { record.archived = true; record.updatedAt = now; }
      else {
        state.notes = state.notes.filter(note => note.id !== record.id);
        for (const turn of Object.values(state.conversations)) turn.refs = turn.refs.filter(id => id !== record.id);
        for (const [scope, proposal] of Object.entries(state.confirmations)) {
          if (proposal.items.some(item => item.action.id === record.id)) delete state.confirmations[scope];
        }
      }
      addHistory(state, now, action.op, record.id);
      return (action.op === 'note.archive' ? 'Archived note ' : 'Deleted note ') + record.title + ' [' + record.id + '].';
    }
    case 'reminder.create': return writeReminder(state, action, now);
    case 'reminder.move': {
      const record = resolveRecord(state.reminders.filter(item => scheduled(item) || (action.snooze && item.status === 'fired'
        && (!item.task || state.tasks.some(task => task.id === item.task && active(task))))), action.id);
      if (record.eventLink) return 'This preparation reminder follows its event. To change the lead time, cancel it and request a new preparation reminder.';
      if (record.adminLink) return 'This reminder follows obligation [' + record.adminLink.obligation + ']. Update the obligation to change the lead time.';
      const when = instant(action.when.length === 10 ? action.when + 'T09:00' : action.when);
      if (when <= now) throw new Error('Choose a future time for that reminder.');
      record.nextAt = when;
      record.status = 'pending';
      if (!action.snooze) {
        record.anchor = when;
        record.advanceDays = null;
        record.advanceTime = null;
      }
      record.updatedAt = now;
      addHistory(state, now, action.op, record.id);
      return (action.snooze ? 'Snoozed reminder ' : 'Rescheduled reminder ') + reminderLine(record).slice(2) + '.';
    }
    case 'reminder.cancel': {
      const record = resolveRecord(state.reminders, action.id);
      if (!scheduled(record) && !awaitingDelivery(state, record)) return 'That reminder has already ended.';
      record.status = 'cancelled';
      record.updatedAt = now;
      addHistory(state, now, action.op, record.id);
      return 'Cancelled reminder ' + record.title + ' [' + record.id + '].';
    }
    case 'reminder.acknowledge': {
      const record = resolveRecord(state.reminders, action.id);
      const delivery = Object.values(state.deliveries).filter(job => job.kind === 'reminder' && job.subject === record.id
        && ['sent', 'uncertain'].includes(job.status)).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
      if (!delivery) return 'There is no recent delivery to acknowledge for that reminder.';
      if (delivery.acknowledgedAt) return 'That reminder was already acknowledged [' + record.id + '].';
      delivery.acknowledgedAt = now;
      addHistory(state, now, action.op, record.id, 'owner-acknowledged');
      return 'Acknowledged ' + record.title + ' [' + record.id + '].'
        + (record.repeat && active(record) ? ' The next occurrence is still scheduled for ' + displayTime(record.nextAt) + ' (Bangkok).' : '');
    }
    case 'reminder.list':
      return formatRows(state.reminders.filter(scheduled).sort((a, b) => a.nextAt.localeCompare(b.nextAt)).slice(0, 12),
        record => record.status === 'waiting' ? '- ' + record.title + ' · waiting for task deadline [' + record.id + ']' : reminderLine(record),
        'No pending reminders.');
    case 'delivery.off':
      state.settings.destination = null;
      addHistory(state, now, action.op, null);
      return 'Scheduled notifications are off. Your reminders and briefing schedules are still saved.';
    default: throw new Error('That action is unavailable.');
  }
}

export function relevantContext(state, skills, query, recentReminderId) {
  const candidates = {};
  const excerpt = ({ id, title, category, due, nextAt, status, kind, body }) =>
    ({ id, title, category, due, nextAt, status, kind, ...(body ? { excerpt: body.slice(0, 200) } : {}) });
  if (query && (skills.includes('tasks') || skills.includes('reminders'))) candidates.tasks = matchRecords(visibleTasks(state), query, 5).map(excerpt);
  if (query && skills.includes('memory')) candidates.notes = matchRecords(state.notes.filter(note => !note.archived), query, 5).map(excerpt);
  if (skills.includes('reminders')) {
    if (query) candidates.reminders = matchRecords(state.reminders.filter(item => scheduled(item) || item.status === 'fired'), query, 5).map(excerpt);
    const reminder = state.reminders.find(item => item.id === recentReminderId && item.status !== 'cancelled');
    if (reminder) {
      const task = state.tasks.find(item => item.id === reminder.task && active(item));
      candidates.recentNotification = { ...excerpt(reminder), ...(task ? { linkedTask: excerpt(task) } : {}) };
    }
  }
  return candidates;
}

export function localBriefing(state, now) {
  const today = dateKey(now);
  const tomorrow = shiftDay(today, 1);
  const tasks = state.tasks.filter(active);
  const urgent = tasks.filter(task => task.due?.slice(0, 10) <= tomorrow || task.priority === 'high')
    .sort((a, b) => Number(Boolean(overdue(b, now))) - Number(Boolean(overdue(a, now))) || (a.due ?? '9999').localeCompare(b.due ?? '9999'));
  const reminders = state.reminders.filter(item => active(item) && dateKey(item.nextAt) <= today).sort((a, b) => a.nextAt.localeCompare(b.nextAt));
  return [
    ...(urgent.length ? ['Priorities and deadlines\n' + urgent.slice(0, 6).map(taskLine).join('\n')] : []),
    ...(reminders.length ? ['Reminders\n' + reminders.slice(0, 4).map(reminderLine).join('\n')] : [])
  ];
}
