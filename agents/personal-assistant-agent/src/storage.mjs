import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import path from 'node:path';

const initialState = () => ({
  version: 1,
  settings: { agent_name: null, briefingSchedules: {}, destination: null },
  tasks: [], notes: [], reminders: [], obligations: [], checklists: [], localEvents: [], checklistLegacyImported: true,
  conversations: {}, confirmations: {}, channels: {}, recentMutations: {},
  deliveries: {}, history: [], calendarWrites: {}, calendarTurns: {},
  emailDrafts: {}, emailSends: {}, emailTracks: {}, emailTurns: {},
  researchSchedules: {}, researchTurns: {}, trips: [], routineActivity: [], routineSuggestions: {}, watches: {}
});

const regularOpen = constants.O_NOFOLLOW | constants.O_NONBLOCK;
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const uniqueIds = records => new Set(records.map(record => record.id)).size === records.length;
function validSections(list) {
  const sections = list.sections ?? [];
  return Array.isArray(sections) && sections.every(section => isObject(section) && /^section-[a-f0-9]{16}$/.test(section.id)
    && typeof section.title === 'string' && section.title.trim()) && uniqueIds(sections)
    && list.items.every(item => item.section == null || sections.some(section => section.id === item.section));
}
function validChecklists(lists) {
  return Array.isArray(lists) && lists.every(list => isObject(list) && /^list-[a-f0-9]{16}$/.test(list.id)
    && typeof list.title === 'string' && list.title.trim() && (list.parent === null || typeof list.parent === 'string')
    && ['active', 'archived', 'removed'].includes(list.status) && Array.isArray(list.items)
    && list.items.every(item => isObject(item) && /^item-[a-f0-9]{16}$/.test(item.id)
      && (typeof item.task === 'string' || (typeof item.title === 'string' && item.title.trim() && typeof item.done === 'boolean')))
    && validSections(list))
    && uniqueIds(lists) && uniqueIds(lists.flatMap(list => list.items));
}
const exists = file => lstat(file).then(() => true, error => {
  if (error.code === 'ENOENT') return false;
  throw error;
});

// The inherited descriptor keeps its advisory lock after lockf exits. The OS
// releases it when the owner closes it or exits, including an abrupt restart.
export async function withLock(file, operation, seconds = 10) {
  const handle = await open(file, regularOpen | constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT, 0o600);
  try {
    if (!(await handle.stat()).isFile()) throw new Error('The assistant lock path must be a regular file.');
    await new Promise((resolve, reject) => {
      const child = spawn('/usr/bin/lockf', ['-s', '-t', String(seconds), '3'], { stdio: ['ignore', 'ignore', 'ignore', handle.fd] });
      child.once('error', reject);
      child.once('exit', code => code === 0 ? resolve() : reject(new Error('The assistant already holds this lock or could not acquire it.')));
    });
    return await operation();
  } finally {
    await handle.close();
  }
}

async function replace(file, content) {
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    const handle = await open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(content);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, file);
    const directory = await open(path.dirname(file), 'r');
    try { await directory.sync(); }
    finally { await directory.close(); }
  } finally {
    await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}

export function createStore(directory) {
  const file = path.join(directory, 'state.json');
  const marker = path.join(directory, '.initialized');
  async function read({ missing = false } = {}) {
    let raw;
    try {
      const handle = await open(file, regularOpen | constants.O_RDONLY);
      try {
        if (!(await handle.stat()).isFile()) throw new Error('The assistant state path must be a regular file.');
        raw = await handle.readFile('utf8');
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (error.code === 'ENOENT' && missing) return null;
      throw error;
    }
    try {
      const value = JSON.parse(raw);
      if (value?.version !== 1 || !['tasks', 'notes', 'reminders', 'history'].every(key => Array.isArray(value[key]))
        || (Object.hasOwn(value, 'checklists') && !validChecklists(value.checklists))
        || ['obligations', 'trips', 'localEvents', 'routineActivity'].some(key => Object.hasOwn(value, key) && !Array.isArray(value[key]))
        || !['tasks', 'notes', 'reminders', 'obligations', 'trips', 'localEvents'].every(key => (value[key] ?? [])
          .every(record => isObject(record) && typeof record.id === 'string' && record.id.length > 0))
        || !value.history.every(isObject)
        || !['settings', 'conversations', 'confirmations', 'channels', 'recentMutations', 'deliveries',
          ...['calendarWrites', 'calendarTurns', 'emailDrafts', 'emailSends', 'emailTracks', 'emailTurns',
            'researchSchedules', 'researchTurns', 'routineSuggestions', 'weeklyReviewPreference', 'watches', 'coordination',
            'delegations', 'checklistUndo', 'calendarParents'].filter(key => Object.hasOwn(value, key))].every(key => isObject(value[key]))
        || !['conversations', 'confirmations', 'channels', 'deliveries'].every(key => Object.values(value[key]).every(isObject))) throw new Error();
      return value;
    } catch {
      throw new Error('Assistant state is unreadable. Its file has been preserved.');
    }
  }

  return {
    directory,
    read,
    async init() {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await withLock(file + '.lock', async () => {
        const initialized = await exists(marker);
        if (await read({ missing: true }) === null) {
          if (initialized) throw new Error('Assistant state is missing from an initialized directory. Restore state.json from a backup before starting.');
          await replace(file, JSON.stringify(initialState(), null, 2) + '\n');
        }
        if (!initialized) await replace(marker, 'Personal Assistant state format 1\n');
      });
    },
    async change(mutate) {
      return withLock(file + '.lock', async () => {
        const state = await read();
        const before = JSON.stringify(state, null, 2);
        const result = mutate(state);
        const after = JSON.stringify(state, null, 2);
        if (after !== before) {
          if (Object.hasOwn(state, 'checklists') && !validChecklists(state.checklists)) {
            throw new Error('The checklist records could not be verified.');
          }
          await replace(file, after + '\n');
        }
        return result;
      });
    }
  };
}

export function addHistory(state, at, action, id, outcome = 'completed') {
  state.history.push({ at, action, id, outcome });
  state.history = state.history.slice(-150);
}

export function finishDelivery(state, job, outcome, at) {
  job.status = outcome;
  job.finishedAt = at;
  if (job.kind === 'briefing' && outcome === 'skipped') job.briefingOutcome ??= 'inactive';
  delete job.text;
  addHistory(state, at, 'notification.' + job.kind, job.subject, outcome);
}
