import { isDeepStrictEqual } from 'node:util';
import {
  checklistFocus, checklistItem, checklistItemLine, checklistKey, checklistLabel, checklistParents, checklistPath,
  checklistProgress, checklistRecords, formatChecklist, formatParentChecklists, newChecklist, setChecklistFocus
} from './checklist-data.mjs';
import { id, localAction, removeTasks, restoreTasks, visibleTasks } from './records.mjs';
import { addHistory } from './storage.mjs';

export const checklistReads = new Set(['checklist.show', 'checklist.list', 'checklist.overview', 'checklist.audit', 'checklist.suggest']);
export const checklistGated = action => ['checklist.delete', 'record.delete'].includes(action.op) || (action.op === 'checklist.item_remove'
  && (action.all || action.items.length >= 10));

export class ChecklistChoice extends Error {
  constructor(question, field, records, label) {
    const choices = records.slice(0, 8).map(record => ({ id: record.id, label: label(record) }));
    super([question, ...choices.map((choice, index) => (index + 1) + '. ' + choice.label + ' [' + choice.id + ']'),
      'Reply with a number or ID.'].join('\n'));
    this.field = field;
    this.choices = choices;
  }
}

function matching(records, selector) {
  const exact = records.find(record => record.id === selector.trim().toLowerCase());
  if (exact) return [exact];
  const key = checklistKey(selector);
  return records.filter(record => checklistKey(record.title) === key);
}

function choose(records, field, label, question, missing) {
  if (records.length > 1) throw new ChecklistChoice(question, field, records, label);
  if (!records.length) throw new Error(missing);
  return records[0];
}

const parentLabel = parent => parent.title + ' · ' + (parent.id.startsWith('trip-') ? 'trip'
  : parent.id.startsWith('adm-') ? 'obligation' : 'task');

function resolveParent(state, selector, focus, field = ['parent']) {
  if (selector?.trim().toLowerCase() === 'standalone') return null;
  const parents = checklistParents(state);
  if (!selector) {
    if (focus?.parent === null) return null;
    if (parents.some(record => record.id === focus?.parent)) return focus.parent;
    throw new Error('Which activity should I use? You can also say “standalone”.');
  }
  return choose(matching(parents, selector), field, parentLabel, 'Which activity do you mean?',
    'I couldn’t find that activity. Give its title or ID.').id;
}

function resolveList(state, selector, parent, focus, { restore = false, items = [], field = ['checklist'] } = {}) {
  const lists = checklistRecords(state).filter(list => restore ? list.status !== 'active' : list.status === 'active');
  const explicitParent = parent !== null;
  const parentId = explicitParent ? resolveParent(state, parent, focus, field[0] === 'destination' ? ['destination_parent'] : ['parent']) : focus?.parent;
  const scoped = parentId !== undefined ? lists.filter(list => list.parent === parentId) : lists;
  let matches;
  if (selector) {
    const allMatches = matching(explicitParent ? scoped : lists, selector);
    const localMatches = allMatches.filter(list => list.parent === parentId);
    matches = localMatches.length ? localMatches : allMatches;
  } else {
    const containsItems = list => items.every(item => matching(list.items.map(entry => checklistItem(state, entry)), item).length);
    const active = scoped.find(list => list.id === focus?.id);
    const globalId = !explicitParent && items.some(item => /^item-[a-f0-9]{16}$/i.test(item));
    matches = active && containsItems(active) ? [active] : (globalId ? lists : scoped).filter(containsItems);
  }
  return choose(matches, field, list => checklistPath(state, list), 'Which checklist do you mean?',
    selector ? 'I couldn’t find that checklist. Give its name or ID.'
      : items.length ? 'I couldn’t find those items in the current context. Which checklist are they in?'
      : 'Which checklist should I use?');
}

function deleteRecord(state, { target, kind, parent, descendants }, scope, focus, at, field) {
  const explicitParent = parent !== null;
  const parentId = explicitParent ? resolveParent(state, parent, focus) : focus?.parent;
  const selector = target ?? (kind === 'task' ? focus?.parent : focus?.id ?? focus?.parent);
  if (!selector) throw new Error('Which task or checklist should I delete? Give its title or ID.');
  const inActivity = record => !explicitParent
    || (record.parent ?? record.preparation?.trip ?? record.preparation?.obligation ?? null) === parentId
    || (state.trips ?? []).some(trip => trip.id === parentId && trip.links.includes(record.id));
  const lists = kind === 'task' ? [] : matching(checklistRecords(state).filter(inActivity), selector);
  const localLists = lists.filter(list => list.parent === parentId);
  const tasks = visibleTasks(state);
  const taskMatches = kind === 'checklist' && lists.length ? [] : matching(tasks.filter(inActivity), selector)
    .filter(task => kind !== 'checklist' || tasks.some(child => child.parent === task.id));
  const selected = choose([...(localLists.length ? localLists : lists), ...taskMatches], field,
    record => record.items ? 'Checklist · ' + checklistPath(state, record) : 'Task · ' + record.title,
    'Which record should I delete?', 'I couldn’t find that ' + (kind === 'either' ? 'task or checklist' : kind) + '. Check its title or ID.');
  if (selected.items) {
    if (selected.status === 'removed') return 'That checklist is already deleted. Ask to restore it.';
    selected.status = 'removed';
    setChecklistFocus(state, scope, selected.parent, null, at);
    return '🗑 Removed checklist · ' + checklistPath(state, selected) + '\nRestore or undo available.';
  }
  const legacy = kind === 'checklist';
  const removed = removeTasks(state, selected, legacy || descendants, at);
  if (tasks.some(task => task.id === focus?.parent && task.status === 'removed')) delete state.conversations[scope].checklist;
  const details = [
    removed.tasks > 1 ? (removed.tasks - 1) + (removed.tasks === 2 ? ' subtask' : ' subtasks') : '',
    removed.reminders ? removed.reminders + (removed.reminders === 1 ? ' linked reminder' : ' linked reminders') : ''
  ].filter(Boolean).join(' · ');
  return '🗑 Removed ' + (legacy ? 'legacy checklist' : 'task') + ' · ' + selected.title + ' [' + selected.id + ']'
    + (details ? '\n' + details : '') + '\nRestore or undo available.';
}

function checkName(state, title, parent, exclude) {
  const matches = checklistRecords(state).filter(list =>
    list.id !== exclude && list.parent === parent && checklistKey(list.title) === checklistKey(title));
  if (matches.length > 1) throw new Error('Several checklists use that name here. Rename, move or restore one by ID.');
  const [list] = matches;
  if (list && list.status !== 'active') throw new Error('“' + list.title + '” is ' + list.status + '. Restore it to use that name.');
  return list;
}

function mutation(state, list, verb, items = []) {
  return ['✅ ' + verb + ' · ' + checklistPath(state, list), ...items.map(checklistItemLine),
    checklistProgress(state, list) + ' completed'].join('\n');
}

function itemMatches(state, list, selector, field) {
  return choose(matching(list.items.map(item => checklistItem(state, item)), selector), field, item => item.title,
    'Which item do you mean?', 'I couldn’t find “' + selector + '” in ' + checklistPath(state, list) + '.');
}

function renameItem(state, list, item, title, at) {
  if (list.items.some(entry => entry.id !== item.id && checklistKey(checklistItem(state, entry).title) === checklistKey(title))) {
    throw new Error('An item named “' + title + '” already exists in ' + list.title + '.');
  }
  if (item.title === title) return 'That item already has this name.';
  if (item.task) localAction(state, { op: 'task.rename_linked', id: item.task, title }, at);
  else list.items.find(entry => entry.id === item.id).title = title;
  return mutation(state, list, 'Renamed item', [{ ...item, title }]);
}

function setDone(state, list, items, done, at) {
  if (items.some(item => item.unavailable)) throw new Error('A linked task is unavailable. Review it in your tasks.');
  const changed = items.filter(item => item.done !== done);
  if (!changed.length) return done ? 'Those items are already complete.' : 'Those items are already incomplete.';
  for (const item of changed) {
    if (item.task) {
      if (state.tasks.find(task => task.id === item.task).repeat) throw new Error('Use the task itself to manage its recurring completion.');
      localAction(state, { op: done ? 'task.complete' : 'task.reopen_linked', id: item.task }, at);
    } else list.items.find(entry => entry.id === item.id).done = done;
  }
  return mutation(state, list, done ? 'Marked complete' : 'Marked incomplete', changed.map(item => ({ ...item, done })));
}

function audit(state) {
  const parents = new Set(checklistParents(state, true).map(record => record.id));
  const broken = checklistRecords(state).filter(list => list.parent !== null && !parents.has(list.parent));
  const taskIds = new Set(state.tasks.map(task => task.id));
  const missingTasks = checklistRecords(state).flatMap(list => list.items.filter(item => item.task && !taskIds.has(item.task))
    .map(item => '• Missing task reference in ' + list.title + ' [' + list.id + '] · item [' + item.id + ']'));
  const lists = checklistRecords(state);
  const duplicates = lists.filter(list => lists.some(other => other.id !== list.id && other.parent === list.parent
    && checklistKey(other.title) === checklistKey(list.title)));
  const tasks = visibleTasks(state);
  const unlinkedTrees = tasks.filter(task => tasks.some(child => child.parent === task.id)
    && !checklistRecords(state).some(list => list.sourceTask === task.id));
  return ['Checklist organization', ...broken.map(list => '• Missing parent · ' + list.title + ' [' + list.id + ']'), ...missingTasks,
    ...duplicates.map(list => '• Duplicate name · ' + checklistPath(state, list) + ' [' + list.id + ']'),
    ...unlinkedTrees.map(task => '• Task with subtasks · ' + task.title + ' [' + task.id + ']'),
    unlinkedTrees.length ? 'To use one as a checklist, ask to adopt it under the intended activity.' : '',
    !broken.length && !missingTasks.length && !duplicates.length && !unlinkedTrees.length
      ? 'No unresolved links or task trees found.' : ''].filter(Boolean).join('\n');
}

function actionReply(state, action, scope, at) {
  const focus = checklistFocus(state, scope, at);
  const activate = list => setChecklistFocus(state, scope, list.parent, list.status === 'active' ? list.id : null, at);
  if (action.op === 'record.delete') return deleteRecord(state, action, scope, focus, at, ['target']);
  if (action.op === 'checklist.delete') return deleteRecord(state,
    { target: action.checklist, kind: 'checklist', parent: action.parent }, scope, focus, at, ['checklist']);
  if (action.op === 'task.restore') {
    const task = choose(matching(state.tasks.filter(record => record.status === 'removed'), action.id),
      ['id'], parentLabel, 'Which task should I restore?', 'I couldn’t find that deleted task. Check its title or ID.');
    const count = restoreTasks(state, task, at);
    setChecklistFocus(state, scope, task.id, null, at);
    return '✅ Restored task · ' + task.title + ' [' + task.id + ']' + (count > 1 ? '\nRestored ' + (count - 1) + ' subtasks.' : '');
  }
  if (action.op === 'checklist.audit') return audit(state);
  if (action.op === 'checklist.suggest') return ['Suggested items · ' + checklistLabel(action.title),
    ...action.items.map(value => '• ' + checklistLabel(value))].join('\n');
  if (action.op === 'checklist.list') {
    const parent = action.parent !== null ? resolveParent(state, action.parent, focus) : undefined;
    const lists = checklistRecords(state).filter(list => list.status === action.status && (parent === undefined || list.parent === parent));
    if (parent !== undefined) setChecklistFocus(state, scope, parent, null, at);
    return lists.length ? lists.map(list => '📋 ' + checklistPath(state, list) + ' — ' + checklistProgress(state, list)
      + ' [' + list.id + ']').join('\n') : 'No matching checklists.';
  }
  if (action.op === 'checklist.overview') {
    const parent = resolveParent(state, action.parent, focus);
    setChecklistFocus(state, scope, parent, null, at);
    const record = checklistParents(state).find(record => record.id === parent);
    return ['📋 ' + (record?.title ?? 'Standalone checklists'),
      formatParentChecklists(state, parent) || 'No active checklists.'].join('\n\n');
  }
  if (action.op === 'checklist.create') {
    const parent = resolveParent(state, action.parent, focus?.parent === null ? null : focus);
    const titles = [...new Map(action.titles.map(value => {
      const title = checklistLabel(value);
      return [checklistKey(title), title];
    })).values()];
    const replies = titles.map(value => {
      const title = checklistLabel(value);
      const existing = checkName(state, title, parent);
      const list = existing ?? newChecklist(state, title, parent);
      activate(list);
      return '📋 ' + (existing ? 'Already exists' : 'Created') + ' · ' + checklistPath(state, list) + ' — ' + checklistProgress(state, list);
    });
    if (titles.length > 1) setChecklistFocus(state, scope, parent, null, at);
    return replies.join('\n');
  }
  if (action.op === 'checklist.adopt') {
    const tasks = visibleTasks(state);
    const source = choose(matching(tasks, action.source), ['source'], parentLabel, 'Which task tree?',
      'I couldn’t find that existing task.');
    const children = tasks.filter(task => task.parent === source.id);
    if (!children.length) throw new Error('That task has no existing subtasks to adopt.');
    const existing = checklistRecords(state).find(list => list.sourceTask === source.id);
    if (existing) throw new Error('That task tree is already linked to ' + checklistPath(state, existing) + '. Move or restore that checklist.');
    const parent = resolveParent(state, action.parent, focus);
    const title = checklistLabel(action.title ?? source.title);
    if (checkName(state, title, parent)) throw new Error('A checklist with that name already exists in this location.');
    const list = newChecklist(state, title, parent);
    list.sourceTask = source.id;
    list.items = children.map(task => ({ id: id('item'), task: task.id }));
    activate(list);
    return 'Linked existing subtasks\n\n' + formatChecklist(state, list);
  }

  const selectorItems = action.op === 'checklist.item_edit' || action.op === 'checklist.item_move' ? [action.item]
    : ['checklist.item_state', 'checklist.item_remove', 'checklist.item_order'].includes(action.op) ? action.items : [];
  const list = resolveList(state, action.checklist, action.parent, focus, {
    restore: action.op === 'checklist.restore', items: selectorItems
  });
  activate(list);
  switch (action.op) {
    case 'checklist.show': return formatChecklist(state, list);
    case 'checklist.rename': {
      const title = checklistLabel(action.title);
      if (list.title === title) return 'That checklist already has this name.';
      if (checkName(state, title, list.parent, list.id)) throw new Error('A checklist with that name already exists in this location.');
      const previous = list.title;
      list.title = title;
      return mutation(state, list, 'Renamed “' + previous + '”');
    }
    case 'checklist.move': {
      if (!action.destination) throw new Error('Where should I move this checklist?');
      const parent = resolveParent(state, action.destination, focus, ['destination']);
      if (parent === list.parent) return 'That checklist is already in this location.';
      if (checkName(state, list.title, parent, list.id)) throw new Error('A checklist with that name already exists in the destination.');
      list.parent = parent;
      activate(list);
      return mutation(state, list, 'Moved checklist');
    }
    case 'checklist.archive':
    case 'checklist.restore': {
      if (action.op === 'checklist.restore') {
        const parent = action.destination ? resolveParent(state, action.destination, focus, ['destination']) : list.parent;
        if (parent !== null && !checklistParents(state, true).some(record => record.id === parent)) {
          throw new Error('This checklist has a missing parent. Provide a destination when restoring it.');
        }
        if (checkName(state, list.title, parent, list.id)) throw new Error('A checklist with that name already exists in this location.');
        list.parent = parent;
      }
      list.status = action.op === 'checklist.archive' ? 'archived' : 'active';
      activate(list);
      return mutation(state, list, list.status === 'archived' ? 'Archived checklist' : 'Restored checklist');
    }
    case 'checklist.item_add': {
      const used = new Set(list.items.map(item => checklistKey(checklistItem(state, item).title)));
      const added = [];
      for (const value of action.items) {
        const title = checklistLabel(value);
        const key = checklistKey(title);
        if (used.has(key)) continue;
        used.add(key);
        added.push({ id: id('item'), title, done: false });
      }
      if (!added.length) return 'Those items are already in ' + checklistPath(state, list) + ' · ' + checklistProgress(state, list) + ' completed.';
      list.items.push(...added);
      return mutation(state, list, 'Added ' + added.length + (added.length === 1 ? ' item' : ' items'), added);
    }
    case 'checklist.item_edit': {
      const item = itemMatches(state, list, action.item, ['item']);
      return renameItem(state, list, item, checklistLabel(action.title), at);
    }
    case 'checklist.item_move': {
      const item = itemMatches(state, list, action.item, ['item']);
      const destination = resolveList(state, action.destination, action.destination_parent, { parent: list.parent },
        { field: ['destination'] });
      if (destination.id === list.id) return 'That item is already in this checklist.';
      if (matching(destination.items.map(entry => checklistItem(state, entry)), item.title).length) {
        throw new Error('The destination already contains “' + item.title + '”.');
      }
      const entry = list.items.find(entry => entry.id === item.id);
      destination.items.push(entry);
      list.items = list.items.filter(entry => entry.id !== item.id);
      activate(destination);
      return mutation(state, destination, 'Moved item from ' + checklistPath(state, list), [item]);
    }
    default: {
      if (action.op === 'checklist.item_remove' && action.all === Boolean(action.items.length)) {
        throw new Error('Choose either specific items or all items.');
      }
      const items = action.all ? list.items.map(item => checklistItem(state, item)) : action.items.map((name, index) =>
        itemMatches(state, list, name, ['items', index]));
      const ids = new Set(items.map(item => item.id));
      if (!items.length) return 'This checklist has no items.';
      if (action.op === 'checklist.item_state') return setDone(state, list, items.filter((item, index) =>
        items.findIndex(other => other.id === item.id) === index), action.done, at);
      if (action.op === 'checklist.item_remove') {
        list.items = list.items.filter(item => !ids.has(item.id));
        return '🗑 Removed ' + items.filter((item, index) => items.findIndex(other => other.id === item.id) === index)
          .map(item => item.title).join(', ') + ' from ' + checklistPath(state, list)
          + '\n' + checklistProgress(state, list) + ' completed';
      }
      if (action.op !== 'checklist.item_order') throw new Error('That checklist operation is unavailable.');
      if (ids.size !== items.length) throw new Error('Give each item only once in the requested order.');
      const selected = items.map(item => list.items.find(entry => entry.id === item.id));
      const rest = list.items.filter(item => !ids.has(item.id));
      const ordered = action.position === 'last' ? [...rest, ...selected] : [...selected, ...rest];
      if (isDeepStrictEqual(ordered, list.items)) return 'That checklist is already in this order.';
      list.items = ordered;
      return mutation(state, list, 'Reordered items', ordered.map(item => checklistItem(state, item)));
    }
  }
}

// Compare only records touched by a checklist turn so Undo cannot overwrite later edits.
const journalFields = ['checklists', 'tasks', 'reminders'];
const revision = state => Object.fromEntries(journalFields.map(field => [field,
  new Map((state[field] ?? []).map(record => [record.id, structuredClone(record)]))]));

function changesSince(state, before) {
  return journalFields.flatMap(field => (state[field] ?? []).flatMap(record => {
    const previous = before[field].get(record.id) ?? null;
    return isDeepStrictEqual(previous, record) ? [] : [{ field, id: record.id, before: previous, after: record }];
  }));
}

function currentChangesMatch(state, changes) {
  return changes.every(change => isDeepStrictEqual((state[change.field] ?? []).find(record => record.id === change.id) ?? null, change.after));
}

function taskLinks(task, tasks, reminders) {
  return {
    task,
    children: tasks.filter(child => child.parent === task && child.status !== 'removed').map(child => child.id),
    reminders: reminders.filter(record => record.task === task).map(({ id, status }) => ({ id, status }))
  };
}

function undo(state, scope, at, expectedId) {
  const entry = state.checklistUndo?.[scope];
  if (!entry || (expectedId && entry.id !== expectedId)) return 'There’s no matching task or checklist change to undo.';
  if (!currentChangesMatch(state, entry.changes)) return 'That change has been superseded. Review the current record before editing it.';
  for (const { field, id: recordId, before } of entry.changes) {
    const records = state[field];
    const index = records.findIndex(record => record.id === recordId);
    if (before === null) records.splice(index, 1);
    else records[index] = before;
  }
  delete state.checklistUndo[scope];
  const focus = entry.focus;
  if (focus) setChecklistFocus(state, scope, focus.parent, focus.id, at);
  else if (state.conversations[scope]) delete state.conversations[scope].checklist;
  addHistory(state, at, 'checklist.undo', entry.id);
  const list = checklistRecords(state).find(list => list.id === focus?.id && list.status === 'active');
  const subject = entry.subject ?? 'checklist';
  return '↩️ Undid the last ' + subject + ' change.' + (list ? '\n\n' + formatChecklist(state, list) : '');
}

export function runChecklistActions(state, actions, scope, at, { expectedUndo, preview = false } = {}) {
  if (actions.some(action => action.op === 'checklist.undo')) {
    if (actions.length !== 1) throw new Error('Send Undo as its own request.');
    return { text: undo(state, scope, at, expectedUndo) };
  }
  const canChange = actions.some(action => !checklistReads.has(action.op));
  const before = canChange ? revision(state) : null;
  const focusBefore = checklistFocus(state, scope, at);
  const replies = actions.map((action, index) => {
    try { return actionReply(state, action, scope, at); }
    catch (error) {
      if (error instanceof ChecklistChoice) error.index = index;
      throw error;
    }
  });
  const changes = canChange ? changesSince(state, before) : [];
  if (preview) {
    const relatedTasks = new Set(changes.flatMap(change => (change.before?.items ?? []).flatMap(item => item.task ? [item.task] : [])));
    return { changes, focus: checklistFocus(state, scope, at),
      dependencies: [...relatedTasks].map(task => ({ field: 'tasks', id: task, after: before.tasks.get(task) ?? null })),
      taskLinks: changes.filter(change => change.field === 'tasks')
        .map(change => taskLinks(change.id, [...before.tasks.values()], [...before.reminders.values()])),
      text: replies.join('\n\n') };
  }
  return finishChange(state, scope, at, changes, focusBefore, replies.join('\n\n'));
}

function finishChange(state, scope, at, changes, focusBefore, text) {
  if (changes.length) {
    const undoId = id('undo');
    const subject = changes.some(change => change.field === 'checklists')
      || changes.every(change => change.before?.status !== 'removed' && change.after.status !== 'removed') ? 'checklist' : 'task';
    (state.checklistUndo ??= {})[scope] = { id: undoId, changes, focus: focusBefore, subject };
    addHistory(state, at, subject + '.change', undoId);
    if (!text.includes('undo available.') && !text.includes('Undo available.')) text += '\n\nUndo available.';
  }
  const active = checklistFocus(state, scope, at)?.id;
  return { text, list: changes.some(change => change.field === 'checklists') ? active : null,
    undo: changes.length ? state.checklistUndo[scope].id : null };
}

export function applyChecklistApproval(state, preview, scope, at) {
  const { changes, focus, text, dependencies } = preview;
  if (!currentChangesMatch(state, [...changes.map(change => ({ ...change, after: change.before })), ...dependencies])
    || (preview.taskLinks ?? []).some(expected => !isDeepStrictEqual(expected, taskLinks(expected.task, state.tasks, state.reminders)))) {
    return { text: 'The target changed after the preview. Review it and ask again.' };
  }
  const focusBefore = checklistFocus(state, scope, at);
  for (const { field, id: recordId, after } of changes) {
    const index = state[field].findIndex(record => record.id === recordId);
    state[field][index] = after;
  }
  if (focus) setChecklistFocus(state, scope, focus.parent, focus.id, at);
  else if (state.conversations[scope]) delete state.conversations[scope].checklist;
  return finishChange(state, scope, at, changes, focusBefore, text);
}
