import { isDeepStrictEqual } from 'node:util';
import {
  checklistFocus, checklistItem, checklistItemLine, checklistKey, checklistLabel, checklistParents, checklistPath,
  checklistNeedsReminder, checklistProgress, checklistRecords, checklistSections, formatChecklist, formatParentChecklists, newChecklist,
  recentChecklistItem, setChecklistFocus
} from './checklist-data.mjs';
import { id, localAction, matchRecords, removeTasks, restoreTasks, visibleTasks } from './records.mjs';
import { addHistory } from './storage.mjs';

export const checklistReads = new Set(['checklist.show', 'checklist.list', 'checklist.overview', 'checklist.audit', 'checklist.suggest']);
export const checklistRemoval = action => ['checklist.delete', 'record.delete', 'checklist.section_remove', 'checklist.item_remove'].includes(action.op);

export function significantChecklistRemoval(preview) {
  const removed = preview.changes.filter(change => change.field === 'tasks' && change.after.status === 'removed');
  if (removed.length > 1) return true;
  const items = preview.changes.reduce((count, { field, before, after }) => count + (field === 'checklists' && before
    ? Math.max(0, after.status === 'removed' ? before.items.length : before.items.length - after.items.length) : 0), 0);
  return items >= 10;
}

export class ChecklistChoice extends Error {
  constructor(question, field, records, label) {
    const choices = records.slice(0, 8).map(record => ({ id: record.id, label: label(record) }));
    super([question, ...choices.map((choice, index) => (index + 1) + '. ' + choice.label)].join('\n'));
    this.field = field;
    this.choices = choices;
  }
}

function matching(records, selector) {
  const exact = records.find(record => record.id === selector.trim().toLowerCase());
  if (exact) return [exact];
  const key = checklistKey(selector);
  const named = records.filter(record => checklistKey(record.title) === key);
  if (named.length) return named;
  return records.filter(record => (' ' + checklistKey(record.title) + ' ').includes(' ' + key + ' '));
}

function choose(records, field, label, question, missing) {
  if (records.length > 1) throw new ChecklistChoice(question, field, records, label);
  if (!records.length) throw new Error(missing);
  return records[0];
}

const parentLabel = parent => [parent.title, parent.id.startsWith('trip-') ? 'trip' : parent.id.startsWith('adm-') ? 'obligation'
  : parent.id.startsWith('leg-') ? 'activity' : parent.id.startsWith('evt-') ? 'event' : 'task', parent.due ?? parent.start].filter(Boolean).join(' · ');

function resolveParent(state, selector, focus, field = ['parent'], standalone = false) {
  if (selector?.trim().toLowerCase() === 'standalone') return null;
  const parents = checklistParents(state);
  if (!selector) {
    if (focus?.parent === null || (!focus && standalone)) return null;
    if (parents.some(record => record.id === focus?.parent)) return focus.parent;
    throw new Error('Which activity should I use? You can also say “standalone”.');
  }
  return choose(matching(parents, selector), field, parentLabel, 'Which activity do you mean?',
    'I couldn’t find an activity called “' + selector + '”.').id;
}

function resolveList(state, selector, parent, focus, { restore = false, items = [], section, field = ['checklist'] } = {}) {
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
    const containsItems = list => (!section || matching(checklistSections(list), section).length)
      && items.every(item => matching(list.items.map(entry => checklistItem(state, entry)), item).length);
    const active = scoped.find(list => list.id === focus?.id);
    const globalId = !explicitParent && items.some(item => /^item-[a-f0-9]{16}$/i.test(item));
    matches = active && containsItems(active) ? [active] : (globalId ? lists : scoped).filter(containsItems);
    if (!matches.length && !explicitParent && (section || items.length)) matches = lists.filter(containsItems);
  }
  return choose(matches, field, list => checklistPath(state, list), 'Which checklist do you mean?',
    selector ? 'I couldn’t find a checklist called “' + selector + '”.'
      : items.length ? 'I couldn’t find those items in the current context. Which checklist are they in?'
      : 'Which checklist should I use?');
}

export function checklistForReminder(state, action, scope, at) {
  return resolveList(state, action.checklist, action.parent, checklistFocus(state, scope, at));
}

function deleteRecord(state, { target, kind, parent, descendants }, scope, focus, at, field) {
  const explicitParent = parent !== null;
  const parentId = explicitParent ? resolveParent(state, parent, focus) : focus?.parent;
  const recentTask = state.conversations[scope]?.focus?.task;
  const selector = target ?? (kind === 'task' ? (recentTask?.expiresAt > at ? recentTask.id : focus?.parent) : focus?.id ?? focus?.parent);
  if (!selector) throw new Error('Which task or checklist should I delete?');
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
    'Which record should I delete?', 'I couldn’t find that ' + (kind === 'either' ? 'task or checklist' : kind) + '.');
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
  return '🗑 Removed ' + (legacy ? 'legacy checklist' : 'task') + ' · ' + selected.title
    + (details ? '\n' + details : '') + '\nRestore or undo available.';
}

function checkName(state, title, parent, exclude) {
  const matches = checklistRecords(state).filter(list =>
    list.id !== exclude && list.parent === parent && checklistKey(list.title) === checklistKey(title));
  if (matches.length > 1) throw new Error('Several checklists use that name here. Rename or move one to distinguish them.');
  const [list] = matches;
  if (list && list.status !== 'active') throw new Error('“' + list.title + '” is ' + list.status + '. Restore it to use that name.');
  return list;
}

function mutation(state, list, verb, items = [], section = null) {
  return ['✅ ' + verb + ' · ' + checklistPath(state, list) + (section ? ' → ' + section.title : ''), ...items.map(checklistItemLine),
    checklistProgress(state, list) + ' completed'].join('\n');
}

function itemMatches(state, list, selector, field, section) {
  const items = list.items.filter(item => !section || item.section === section.id).map(item => checklistItem(state, item));
  const direct = matching(items, selector);
  const ranked = direct.length ? direct : matchRecords(items, selector, 5);
  return choose(ranked, field, item => [item.title, checklistSections(list).find(entry => entry.id === item.section)?.title].filter(Boolean).join(' · '),
    'Which item do you mean?', 'I couldn’t find “' + selector + '” in ' + checklistPath(state, list) + '.');
}

function resolveSection(list, selector, field = ['section']) {
  if (!selector) return null;
  return choose(matching(checklistSections(list), selector), field, section => section.title,
    'Which section do you mean?', 'I couldn’t find “' + selector + '” in ' + list.title + '.');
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

function setDone(state, list, items, done, at, section = null) {
  if (items.some(item => item.unavailable)) throw new Error('A linked task is unavailable. Review it in your tasks.');
  const changed = items.filter(item => item.done !== done);
  if (!changed.length) return done ? 'Those items are already complete.' : 'Those items are already incomplete.';
  for (const item of changed) {
    if (item.task) {
      if (state.tasks.find(task => task.id === item.task).repeat) throw new Error('Use the task itself to manage its recurring completion.');
      localAction(state, { op: done ? 'task.complete' : 'task.reopen_linked', id: item.task }, at);
    } else list.items.find(entry => entry.id === item.id).done = done;
  }
  return mutation(state, list, done ? 'Marked complete' : 'Marked incomplete', changed.map(item => ({ ...item, done })), section);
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
  const activate = (list, section = null) => setChecklistFocus(state, scope, list.parent, list.status === 'active' ? list.id : null, at, section?.id);
  if (action.op === 'record.delete') return deleteRecord(state, action, scope, focus, at, ['target']);
  if (action.op === 'checklist.delete') return deleteRecord(state,
    { target: action.checklist, kind: 'checklist', parent: action.parent }, scope, focus, at, ['checklist']);
  if (action.op === 'task.restore') {
    const task = choose(matching(state.tasks.filter(record => record.status === 'removed'), action.id),
      ['id'], parentLabel, 'Which task should I restore?', 'I couldn’t find that deleted task.');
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
    return lists.length ? lists.map(list => '📋 ' + checklistPath(state, list) + ' — ' + checklistProgress(state, list)).join('\n') : 'No matching checklists.';
  }
  if (action.op === 'checklist.overview') {
    const parent = resolveParent(state, action.parent, focus);
    setChecklistFocus(state, scope, parent, null, at);
    const record = checklistParents(state).find(record => record.id === parent);
    return ['📋 ' + (record?.title ?? 'Standalone checklists'),
      formatParentChecklists(state, parent) || 'No active checklists.'].join('\n\n');
  }
  if (action.op === 'checklist.create') {
    const parent = resolveParent(state, action.parent, focus, ['parent'], true);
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

  const selectorItems = action.op === 'checklist.item_edit' || action.op === 'checklist.item_move' ? [action.item].filter(Boolean)
    : ['checklist.item_state', 'checklist.item_remove', 'checklist.item_order'].includes(action.op) ? action.items : [];
  const list = resolveList(state, action.checklist, action.parent, focus, {
    restore: action.op === 'checklist.restore', items: selectorItems, section: action.section
  });
  const implicitSection = !action.checklist && focus?.id === list.id ? focus.section : null;
  const section = resolveSection(list, action.section ?? (action.op === 'checklist.item_add' ? implicitSection : null));
  activate(list, section);
  switch (action.op) {
    case 'checklist.show': return formatChecklist(state, list, false, section);
    case 'checklist.section_create': {
      const title = checklistLabel(action.title);
      const existing = checklistSections(list).find(section => checklistKey(section.title) === checklistKey(title));
      if (existing) {
        activate(list, existing);
        return 'That section already exists.\n\n' + formatChecklist(state, list, false, existing);
      }
      const created = { id: id('section'), title };
      (list.sections ??= []).push(created);
      activate(list, created);
      return mutation(state, list, 'Created section', [], created);
    }
    case 'checklist.section_rename': {
      if (!section) throw new Error('Which section should I rename?');
      const title = checklistLabel(action.title);
      if (checklistSections(list).some(other => other.id !== section.id && checklistKey(other.title) === checklistKey(title))) {
        throw new Error('A section with that name already exists in ' + list.title + '.');
      }
      const previous = section.title;
      section.title = title;
      return mutation(state, list, 'Renamed “' + previous + '”', [], section);
    }
    case 'checklist.section_remove': {
      if (!section) throw new Error('Which section should I remove?');
      const count = list.items.filter(item => item.section === section.id).length;
      list.sections = checklistSections(list).filter(other => other.id !== section.id);
      list.items = list.items.filter(item => item.section !== section.id);
      activate(list);
      return '🗑 Removed section · ' + checklistPath(state, list) + ' → ' + section.title
        + (count ? '\n' + count + (count === 1 ? ' item removed.' : ' items removed.') : '') + '\n' + checklistProgress(state, list) + ' completed';
    }
    case 'checklist.section_state': {
      if (!section) throw new Error('Which section should I update?');
      const items = list.items.filter(item => item.section === section.id).map(item => checklistItem(state, item)).filter(item => !item.removed);
      return items.length ? setDone(state, list, items, action.done, at, section) : 'The ' + section.title + ' section is empty.';
    }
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
      const used = new Set(list.items.filter(item => (item.section ?? null) === (section?.id ?? null))
        .map(item => checklistKey(checklistItem(state, item).title)));
      const added = [];
      for (const value of action.items) {
        const title = checklistLabel(value);
        const key = checklistKey(title);
        if (used.has(key)) continue;
        used.add(key);
        added.push({ id: id('item'), title, done: false, ...(section ? { section: section.id } : {}) });
      }
      if (!added.length) return 'Those items are already in ' + checklistPath(state, list) + ' · ' + checklistProgress(state, list) + ' completed.';
      list.items.push(...added);
      return mutation(state, list, 'Added ' + added.length + (added.length === 1 ? ' item' : ' items'), added, section);
    }
    case 'checklist.item_edit': {
      const item = itemMatches(state, list, action.item, ['item'], section);
      return renameItem(state, list, item, checklistLabel(action.title), at);
    }
    case 'checklist.item_move': {
      const selector = action.item ?? recentChecklistItem(state, scope, at, list)?.id;
      if (!selector) throw new Error('Which item should I move?');
      const item = itemMatches(state, list, selector, ['item'], section);
      const destination = action.destination || action.destination_parent
        ? resolveList(state, action.destination, action.destination_parent, { parent: list.parent }, { field: ['destination'], section: action.destination_section }) : list;
      const targetSection = resolveSection(destination, action.destination_section, ['destination_section']);
      if (destination.id === list.id && (item.section ?? null) === (targetSection?.id ?? null)) return 'That item is already in this location.';
      if (destination.items.some(entry => entry.id !== item.id && (entry.section ?? null) === (targetSection?.id ?? null)
        && checklistKey(checklistItem(state, entry).title) === checklistKey(item.title))) {
        throw new Error('The destination already contains “' + item.title + '”.');
      }
      const entry = list.items.find(entry => entry.id === item.id);
      if (targetSection) entry.section = targetSection.id;
      else delete entry.section;
      if (destination.id !== list.id) {
        destination.items.push(entry);
        list.items = list.items.filter(entry => entry.id !== item.id);
      }
      activate(destination, targetSection);
      return mutation(state, destination, 'Moved item', [item], targetSection);
    }
    default: {
      if (action.op === 'checklist.item_remove' && action.all === Boolean(action.items.length)) {
        throw new Error('Choose either specific items or all items.');
      }
      const items = action.all ? list.items.filter(item => !section || item.section === section.id).map(item => checklistItem(state, item))
        : action.items.map((name, index) => itemMatches(state, list, name, ['items', index], section));
      const ids = new Set(items.map(item => item.id));
      if (!items.length) return 'This checklist has no items.';
      if (action.op === 'checklist.item_state') return setDone(state, list, items.filter((item, index) =>
        items.findIndex(other => other.id === item.id) === index), action.done, at, section);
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
const journalFields = ['checklists', 'tasks', 'reminders', 'notes', 'trips', 'localEvents'];
const revision = (state, fields = journalFields) => Object.fromEntries(fields.map(field => [field,
  new Map((state[field] ?? []).map(record => [record.id, structuredClone(record)]))]));

function changesSince(state, before) {
  return Object.keys(before).flatMap(field => (state[field] ?? []).flatMap(record => {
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

export function revertRecentChange(state, scope, at, expectedId) {
  const entry = state.checklistUndo?.[scope];
  if (!entry || entry.expiresAt && entry.expiresAt <= at || (expectedId && entry.id !== expectedId)) throw new Error('There’s no recent change to undo.');
  if (!currentChangesMatch(state, entry.changes)) throw new Error('That change has been superseded. Review the current record before editing it.');
  const disappearing = entry.changes.flatMap(change => [
    ...(!change.before ? [change.id] : []), ...(change.after?.items ?? []).filter(item => change.field === 'trips'
      && !(change.before?.items ?? []).some(previous => previous.id === item.id)).map(item => item.id)
  ]);
  for (const recordId of disappearing) {
    const referenced = candidate => entry.changes.some(record => record.id === candidate.id);
    if (state.tasks.some(task => !referenced(task) && task.parent === recordId)
      || state.reminders.some(reminder => !referenced(reminder) && (reminder.task === recordId || reminder.parent === recordId
        || reminder.checklist === recordId || reminder.travelLink?.item === recordId || reminder.localEventLink?.event.split('@')[0] === recordId))
      || checklistRecords(state).some(list => !referenced(list) && (list.parent === recordId || list.items.some(item => item.task === recordId)))
      || state.notes.some(note => !referenced(note) && note.parent === recordId)
      || (state.localEvents ?? []).some(event => !referenced(event) && event.parent === recordId)
      || Object.values(state.calendarParents ?? {}).some(event => event.parent === recordId)
      || (state.trips ?? []).some(trip => !referenced(trip) && (trip.links ?? []).includes(recordId))) {
      throw new Error('New records now depend on that change. Move or remove those records first.');
    }
  }
  for (const { field, id: recordId, before } of entry.changes) {
    const records = state[field];
    const index = records.findIndex(record => record.id === recordId);
    if (before === null) records.splice(index, 1);
    else records[index] = before;
  }
  delete state.checklistUndo[scope];
  const focus = entry.focus;
  if (focus) setChecklistFocus(state, scope, focus.parent, focus.id, at, focus.section);
  else if (state.conversations[scope]) delete state.conversations[scope].checklist;
  addHistory(state, at, 'checklist.undo', entry.id);
  return entry;
}

function undo(state, scope, at, expectedId) {
  const entry = revertRecentChange(state, scope, at, expectedId);
  const list = checklistRecords(state).find(list => list.id === entry.focus?.id && list.status === 'active');
  return '↩️ Undid the last ' + (entry.subject ?? 'checklist') + ' change.' + (list ? '\n\n' + formatChecklist(state, list) : '');
}

export function runRoutineChange(state, scope, at, fields, subject, operation, metadata) {
  const before = revision(state, fields);
  const focus = checklistFocus(state, scope, at);
  const text = operation();
  const changes = changesSince(state, before);
  if (changes.length) {
    finishChange(state, scope, at, changes, focus, text, subject);
    const correction = metadata?.();
    if (correction) state.checklistUndo[scope].correction = correction;
  }
  return text;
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
  if (canChange) for (const reminder of state.reminders.filter(record => record.checklist && ['pending', 'waiting'].includes(record.status))) {
    if (checklistNeedsReminder(state, reminder.checklist)) continue;
    reminder.status = 'cancelled';
    reminder.updatedAt = at;
    addHistory(state, at, 'reminder.cancel-on-checklist-close', reminder.id);
  }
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

function finishChange(state, scope, at, changes, focusBefore, text, operationSubject) {
  if (changes.length) {
    const undoId = id('undo');
    const subject = operationSubject ?? (changes.some(change => change.field === 'checklists')
      || changes.every(change => change.field !== 'tasks') ? 'checklist' : 'task');
    const expiresAt = new Date(Date.parse(at) + 60 * 60_000).toISOString();
    (state.checklistUndo ??= {})[scope] = { id: undoId, changes, focus: focusBefore, subject, expiresAt };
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
  if (focus) setChecklistFocus(state, scope, focus.parent, focus.id, at, focus.section);
  else if (state.conversations[scope]) delete state.conversations[scope].checklist;
  return finishChange(state, scope, at, changes, focusBefore, text);
}
