import { containsSensitive, id, matchRecords, visibleTasks } from './records.mjs';

export const checklistRecords = state => state.checklists ?? [];
export const checklistParents = (state, includeRemoved = false) =>
  [...state.trips ?? [], ...(includeRemoved ? state.tasks : visibleTasks(state)), ...state.obligations ?? []];
export const checklistKey = value => value.normalize('NFKC').trim().toLowerCase()
  .replace(/[\p{Pd}_]+/gu, ' ').replace(/\s+/gu, ' ');
export const checklistLabel = value => {
  const title = value?.trim();
  if (!title || /[\p{Cc}\p{Cf}]/u.test(title) || containsSensitive(title)) {
    throw new Error('Use a short label without credentials or private identifiers.');
  }
  return title;
};
const pathName = (state, parent) => parent === null ? 'Standalone'
  : checklistParents(state, true).find(record => record.id === parent)?.title ?? 'Missing activity [' + parent + ']';
export const checklistPath = (state, list) => pathName(state, list.parent) + ' → ' + list.title;
export const parentLists = (state, parent) => checklistRecords(state).filter(list => list.parent === parent && list.status === 'active');

export function checklistItem(state, item) {
  if (!item.task) return item;
  const task = state.tasks.find(record => record.id === item.task);
  return { ...item, title: task?.title ?? 'Missing task [' + item.task + ']', done: task?.status === 'completed',
    removed: task?.status === 'removed', unavailable: !task || ['cancelled', 'removed'].includes(task.status), due: task?.due };
}

function progress(items) {
  const eligible = items.filter(item => !item.unavailable);
  return { done: eligible.filter(item => item.done).length, total: eligible.length };
}
const counts = ({ done, total }) => done + '/' + total;
export const checklistProgress = (state, list) => counts(progress(list.items.map(item => checklistItem(state, item))));
export const checklistItemLine = item => (item.unavailable ? '◻️ ' : item.done ? '✅ ' : '⬜ ') + item.title
  + (item.due ? ' · due ' + item.due.replace('T', ' ') : '')
  + (item.unavailable ? ' · unavailable' : '') + (item.task ? ' [' + item.task + ']' : '');

export function formatChecklist(state, list, overview = false) {
  const title = overview ? list.title : checklistPath(state, list);
  const heading = '📋 ' + title + ' — ' + checklistProgress(state, list) + (list.status === 'active' ? '' : ' · ' + list.status);
  const rows = list.items.map(item => checklistItem(state, item)).filter(item => !item.removed).map(checklistItemLine);
  return [heading, ...(rows.length ? rows : ['Empty checklist.'])].join('\n');
}

export function formatParentChecklists(state, parent) {
  const lists = parentLists(state, parent);
  if (!lists.length) return '';
  const total = progress(lists.flatMap(list => list.items.map(item => checklistItem(state, item))));
  return [...lists.map(list => formatChecklist(state, list, true)),
    'Overall ' + counts(total) + ' completed (' + (total.total ? Math.round(100 * total.done / total.total) : 0) + '%)'].join('\n\n');
}

export function setChecklistFocus(state, scope, parent, checklist, at) {
  const expiresAt = new Date(Date.parse(at) + 30 * 60_000).toISOString();
  const turn = state.conversations[scope] ??= { refs: [], clarification: null, expiresAt };
  turn.checklist = { parent, id: checklist, expiresAt };
}

export function checklistFocus(state, scope, at) {
  const focus = state.conversations[scope]?.checklist;
  return focus?.expiresAt > at ? focus : null;
}

const forModel = ({ id, title }) => ({ id, title });
const safe = record => record && typeof record.title === 'string' && !containsSensitive(record.title);
export function checklistContext(state, scope, at, query, full = false) {
  const focus = checklistFocus(state, scope, at);
  const lists = checklistRecords(state).filter(safe);
  const parents = checklistParents(state).filter(safe);
  const currentParent = parents.find(record => record.id === focus?.parent);
  const currentList = lists.find(list => list.id === focus?.id && list.status === 'active');
  const active = currentList ? { ...forModel(currentList), items: currentList.items.map(item => checklistItem(state, item))
    .filter(item => !item.removed && safe(item)).slice(0, full ? 40 : 12).map(forModel) } : null;
  const context = { parent: currentParent ? forModel(currentParent) : null, checklist: active, standalone: focus?.parent === null };
  if (!full) return context;
  const candidates = [...new Set([...lists.filter(list => focus && list.parent === focus.parent && list.status === 'active').slice(0, 12),
    ...matchRecords(lists, query, 8)])];
  return { ...context, parents: matchRecords(parents, query, 8).map(forModel), lists: candidates.map(list => ({
    ...forModel(list), parent: list.parent === null ? 'standalone' : parents.find(record => record.id === list.parent)?.title,
    status: list.status,
    items: matchRecords(list.items.map(item => checklistItem(state, item)).filter(item => !item.removed && safe(item)), query, 8).map(forModel)
  })) };
}

export function newChecklist(state, title, parent) {
  const list = { id: id('list'), title, parent, status: 'active', items: [] };
  (state.checklists ??= []).push(list);
  return list;
}

export function addPreparationChecklist(state, parent, tasks, { requireOpen = false } = {}) {
  if (!tasks.length) return;
  const lists = checklistRecords(state);
  const linkedTasks = new Set(lists.flatMap(list => list.items.map(item => item.task)));
  const remaining = tasks.filter(task => !linkedTasks.has(task.id));
  if (!remaining.length) return;
  const list = lists.find(list => list.parent === parent && checklistKey(list.title) === 'preparation');
  // An explicitly archived or removed list stays closed.
  if (list && list.status !== 'active') {
    if (requireOpen) throw new Error('Restore the Preparation checklist before adding preparation tasks.');
    return;
  }
  (list ?? newChecklist(state, 'Preparation', parent)).items.push(...remaining.map(task => ({ id: id('item'), task: task.id })));
}

export function importLegacyPreparation(state) {
  if (state.checklistLegacyImported) return;
  const parents = [...state.trips ?? [], ...state.obligations ?? []];
  for (const parent of parents) {
    addPreparationChecklist(state, parent.id, state.tasks.filter(task =>
      task.preparation?.trip === parent.id || task.preparation?.obligation === parent.id));
  }
  state.checklistLegacyImported = true;
}
