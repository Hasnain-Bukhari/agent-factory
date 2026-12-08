import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { CalendarError } from './calendar.mjs';
import { withLock } from './storage.mjs';

const names = { google: 'Google Calendar', outlook: 'Outlook Calendar', none: 'Calendar' };
export const calendarLabel = calendar => calendar?.name ?? names.google;
export const calendarSelection = settings => settings.calendarProvider === undefined ? 'google'
  : Object.hasOwn(names, settings.calendarProvider) ? settings.calendarProvider : 'none';
export const calendarRevision = settings => settings.calendarRevision ?? null;
export const resolveCalendar = async calendar => calendar?.selected ? calendar.selected() : calendar;
export const withCalendarWriteLock = (store, operation) => withLock(path.join(store.directory, 'calendar-write.lock'), operation);
const tag = value => createHash('sha256').update(value).digest('hex').slice(0, 24);

export function setCalendarProvider(store, provider) {
  if (!Object.hasOwn(names, provider)) throw new CalendarError('Choose google, outlook or none.');
  return withCalendarWriteLock(store, () => store.change(state => {
    if (calendarSelection(state.settings) === provider) return;
    state.settings.calendarProvider = provider;
    state.settings.calendarRevision = randomUUID();
    for (const [scope, pending] of Object.entries(state.confirmations)) {
      if (pending.items.some(item => item.action.op.startsWith('calendar.') || item.emailCapture && item.write)) {
        delete state.confirmations[scope];
      }
    }
  }));
}

export function createSelectedCalendar({ store, google, outlook }) {
  const providers = { google, outlook };
  return { async selected() {
    const { settings } = await store.read();
    const provider = calendarSelection(settings);
    const revision = calendarRevision(settings);
    const name = names[provider];
    const adapter = providers[provider];
    const checkSelection = async () => {
      const { settings: current } = await store.read();
      if (calendarSelection(current) !== provider || calendarRevision(current) !== revision) {
        throw new CalendarError('The selected calendar changed. Review the current calendar and ask again.', { disconnected: true });
      }
      if (!adapter) throw new CalendarError('No calendar provider is selected.', { disconnected: true });
    };
    const connection = async expected => {
      await checkSelection();
      // Google retains the same connection representation used by existing links and claims.
      const current = await adapter.connection();
      if (expected !== undefined && current !== expected) {
        throw new CalendarError('The calendar provider or account changed. Review the original connection.', { disconnected: true });
      }
      return current;
    };
    const reference = (id, account) => provider + '.' + tag(account) + ':' + id;
    const decorate = (event, account) => ({ ...event, reference: reference(event.id, account),
      ...(event.seriesId ? { seriesReference: reference(event.seriesId, account) } : {}) });
    const lookup = async (method, identifier, expected) => {
      const account = await connection(expected);
      const result = await adapter[method](identifier, account);
      await connection(account);
      return decorate(result, account);
    };
    return {
      name, provider, revision, connection,
      canUpdate: adapter?.canUpdate !== false,
      async referenceId(value, expected) {
        const account = await connection(expected);
        const prefix = reference('', account);
        if (!value.startsWith(prefix)) throw new CalendarError('This event reference is from another connection or an older listing. List the current calendar and use its reference.');
        return value.slice(prefix.length);
      },
      async list(window, options = {}) {
        const account = await connection(options.connection);
        const events = await adapter.list(window, { ...options, connection: account });
        await connection(account);
        return events.map(event => decorate(event, account));
      },
      get: (id, expected) => lookup('get', id, expected),
      ...(adapter?.findCreated ? { findCreated: (id, expected) => lookup('findCreated', id, expected) } : {}),
      async insert(id, body, expected) {
        const account = await connection(expected);
        return decorate(await adapter.insert(id, body, account), account);
      },
      async patch(id, body, etag, expected) {
        const account = await connection(expected);
        return decorate(await adapter.patch(id, body, etag, account), account);
      },
      async cancel(id, etag, expected) { await adapter.cancel(id, etag, await connection(expected)); },
      async seriesExceptions(event, expected) { return adapter.seriesExceptions(event, await connection(expected)); }
    };
  } };
}
