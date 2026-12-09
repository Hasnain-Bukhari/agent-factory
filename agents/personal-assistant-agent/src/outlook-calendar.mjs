import { randomUUID } from 'node:crypto';
import { CalendarError, eventTime } from './calendar.mjs';
import { browserAuthorization } from './oauth-loopback.mjs';
import { containsSensitive } from './records.mjs';
import { dateKey, instant, localTime, TIMEZONE } from './time.mjs';

const graph = 'https://graph.microsoft.com';
const events = '/v1.0/me/calendar/events';
const calendarView = '/v1.0/me/calendar/calendarView';
const login = 'https://login.microsoftonline.com/';
const permissionFor = readOnly => readOnly ? 'Calendars.ReadBasic' : 'Calendars.ReadWrite';
const scopeFor = readOnly => graph + '/' + permissionFor(readOnly) + ' offline_access';
const zone = 'SE Asia Standard Time';
const fields = 'id,subject,location,start,end,isAllDay,isCancelled,isOrganizer,isOnlineMeeting,showAs,responseStatus,attendees,type,seriesMasterId,recurrence,transactionId';
const marker = 'String {ea64220f-4523-4dca-abe8-51d12a206e43} Name PersonalAssistantCalendarCreate';
const isUuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(value);
const eventId = value => typeof value === 'string' && /^[a-z0-9+/=_-]{1,1024}$/iu.test(value);
const transactionId = value => typeof value === 'string' && /^[a-f0-9]{32}$/u.test(value);
const supportedTenant = value => ['common', 'consumers', 'organizations'].includes(value) || isUuid(value);
const endpoint = (tenant, action) => login + tenant + '/oauth2/v2.0/' + action;
const when = value => Date.parse(value);

async function readJSON(response) {
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.byteLength;
    if (length > 2 * 1024 * 1024) throw new Error('Outlook response exceeded its limit.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function exchange(tenant, params, fetchImpl, readOnly) {
  try {
    const response = await fetchImpl(endpoint(tenant, 'token'), { method: 'POST', body: new URLSearchParams({ ...params, scope: scopeFor(readOnly) }),
      redirect: 'error', signal: AbortSignal.timeout(12_000) });
    if (!response.ok) {
      const failure = await readJSON(response).catch(() => null);
      if (['invalid_grant', 'interaction_required', 'consent_required'].includes(failure?.error)) {
        throw new CalendarError('Outlook Calendar authorization is unavailable. Reconnect if consent has expired.', { disconnected: true });
      }
      throw new Error();
    }
    const result = await readJSON(response);
    const granted = typeof result.scope === 'string' ? result.scope.toLowerCase().split(/\s+/u)
      .map(value => value.replace(/^https:\/\/graph\.microsoft\.com\//u, '')) : [];
    const permission = permissionFor(readOnly).toLowerCase();
    if (typeof result.access_token !== 'string' || !/^[!-~]+$/u.test(result.access_token)
      || !Number.isFinite(result.expires_in) || result.expires_in <= 0 || !granted.includes(permission)
      || granted.some(value => ![permission, 'offline_access'].includes(value))) throw new Error();
    return result;
  } catch (error) {
    if (error instanceof CalendarError) throw error;
    throw new CalendarError('Outlook Calendar authorization is unavailable. Check the connection and granted permissions.');
  }
}

export async function connectOutlookCalendar({ clientId, tenant = 'common', saveCredentials, launch, serverFactory, fetchImpl = fetch, readOnly = false }) {
  if (!isUuid(clientId) || !supportedTenant(tenant)) {
    throw new CalendarError('Supply a Microsoft Entra public desktop application ID and a supported tenant.');
  }
  const code = await browserAuthorization({ url: endpoint(tenant, 'authorize'), params: { client_id: clientId, scope: scopeFor(readOnly), prompt: 'select_account' },
    redirectHost: 'localhost', product: 'Outlook Calendar', ConsentError: CalendarError, launch, serverFactory });
  const result = await exchange(tenant, { client_id: clientId, ...code, grant_type: 'authorization_code' }, fetchImpl, readOnly);
  if (typeof result.refresh_token !== 'string' || !result.refresh_token) throw new CalendarError('Microsoft returned no refresh token. Reconnect and grant offline access.');
  await saveCredentials({ client_id: clientId, tenant, refresh_token: result.refresh_token, grant_id: randomUUID(),
    ...(readOnly ? { read_only: true } : {}) });
}

function dateTime(value) {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,7}))?$/u.exec(value?.dateTime ?? '');
  const offset = value?.timeZone === 'UTC' ? 'Z' : [zone, TIMEZONE].includes(value?.timeZone) ? '+07:00' : null;
  if (!match || !offset || !Number.isFinite(when(match[1] + 'Z')) || new Date(match[1] + 'Z').toISOString().slice(0, 19) !== match[1]) return null;
  return new Date(match[1] + '.' + (match[2] ?? '').slice(0, 3).padEnd(3, '0') + offset).toISOString();
}

const frequencies = { daily: 'DAILY', weekly: 'WEEKLY', absoluteMonthly: 'MONTHLY' };
const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const weekday = date => weekdays[new Date(date + 'T00:00:00Z').getUTCDay()];

function readRecurrence(value, start) {
  const { pattern, range } = value ?? {};
  if (!pattern || !range || !Object.hasOwn(frequencies, pattern.type) || !Number.isInteger(pattern.interval)
    || pattern.interval < 1 || pattern.interval > 99 || range.type !== 'numbered'
    || !Number.isInteger(range.numberOfOccurrences) || range.numberOfOccurrences < 2 || range.numberOfOccurrences > 52
    || range.startDate !== dateKey(start) || ![zone, TIMEZONE].includes(range.recurrenceTimeZone)
    || (pattern.type === 'weekly' && (pattern.daysOfWeek?.length !== 1 || pattern.daysOfWeek[0] !== weekday(range.startDate)))
    || (pattern.type === 'absoluteMonthly' && pattern.dayOfMonth !== Number(range.startDate.slice(8)))) return ['unsupported'];
  return ['RRULE:FREQ=' + frequencies[pattern.type] + ';INTERVAL=' + pattern.interval + ';COUNT=' + range.numberOfOccurrences];
}

function recurrenceBody(rules, start) {
  if (!rules) return undefined;
  const match = rules.length === 1 && /^RRULE:FREQ=(DAILY|WEEKLY|MONTHLY);INTERVAL=([1-9]\d?);COUNT=([1-9]\d?)$/u.exec(rules[0]);
  if (!match || Number(match[3]) < 2 || Number(match[3]) > 52) throw new CalendarError('Use a bounded repeating Outlook event.');
  const [, frequency, interval, count] = match;
  const startDate = dateKey(start);
  const pattern = { type: Object.keys(frequencies).find(type => frequencies[type] === frequency), interval: Number(interval) };
  if (frequency === 'WEEKLY') Object.assign(pattern, { daysOfWeek: [weekday(startDate)], firstDayOfWeek: 'monday' });
  if (frequency === 'MONTHLY') {
    pattern.dayOfMonth = Number(startDate.slice(8));
    if (pattern.dayOfMonth > 28) throw new CalendarError('Choose the 28th or an earlier day of the month for Outlook recurrence.');
  }
  return { pattern, range: { type: 'numbered', startDate, recurrenceTimeZone: zone, numberOfOccurrences: Number(count) } };
}

function eventView(item) {
  if (!eventId(item?.id)) throw new CalendarError('Outlook Calendar returned an unverified event reference.');
  if (item.isCancelled === true) return { id: item.id, status: 'cancelled' };
  const start = dateTime(item.start);
  const end = dateTime(item.end);
  if (!start || !end || start >= end || !['singleInstance', 'occurrence', 'exception', 'seriesMaster'].includes(item.type)
    || (['occurrence', 'exception'].includes(item.type) && !eventId(item.seriesMasterId))) {
    throw new CalendarError('Outlook Calendar returned an event with unverified details.');
  }
  const isMidnight = at => at === instant(dateKey(at), true);
  const allDay = item.isAllDay === true && isMidnight(start) && isMidnight(end);
  const title = typeof item.subject === 'string' ? item.subject.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim() : '';
  const location = typeof item.location?.displayName === 'string' ? item.location.displayName.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim() : '';
  return { id: item.id, title: title && !containsSensitive(title) ? title.slice(0, 200) : 'Untitled event',
    ...(location && !containsSensitive(location) ? { location: location.slice(0, 200) } : {}),
    start: allDay ? dateKey(start) : start, end: allDay ? dateKey(end) : end, allDay, status: 'confirmed',
    seriesId: ['occurrence', 'exception'].includes(item.type) ? item.seriesMasterId : null,
    recurrence: item.type === 'seriesMaster' ? readRecurrence(item.recurrence, start) : null,
    editable: item.isOrganizer === true && item.isOnlineMeeting === false && Array.isArray(item.attendees) && !item.attendees.length,
    transactionId: item.transactionId };
}

export function createOutlookCalendar({ readCredentials, rotateCredentials, fetchImpl = fetch, readOnly = false }) {
  let cached;
  let refresh;
  let rateLimit;
  const key = data => 'outlook:' + data.grant_id;
  async function credentials(expected) {
    let data;
    try { data = await readCredentials(); } catch {}
    if (!isUuid(data?.client_id) || !isUuid(data?.grant_id) || !supportedTenant(data?.tenant)
      || readOnly !== (data?.read_only === true) || typeof data?.refresh_token !== 'string' || !data.refresh_token) {
      throw new CalendarError('Outlook Calendar is not connected.', { disconnected: true });
    }
    if (expected && key(data) !== expected) throw new CalendarError('The Outlook connection changed. Review the original account.', { disconnected: true });
    return data;
  }

  async function accessToken(connection) {
    const data = await credentials(connection);
    const account = key(data);
    if (cached?.account === account && cached.until > Date.now()) return cached.token;
    if (refresh?.account !== account) {
      const pending = exchange(data.tenant, { client_id: data.client_id, refresh_token: data.refresh_token, grant_type: 'refresh_token' }, fetchImpl, readOnly)
        .then(async result => {
          if (typeof result.refresh_token === 'string' && result.refresh_token && result.refresh_token !== data.refresh_token) {
            await rotateCredentials?.(data, { ...data, refresh_token: result.refresh_token });
          }
          await credentials(account);
          cached = { account, token: result.access_token, until: Date.now() + Math.max(0, result.expires_in - 60) * 1000 };
          return cached.token;
        }).finally(() => { if (refresh?.pending === pending) refresh = undefined; });
      refresh = { account, pending };
    }
    return refresh.pending;
  }

  async function request(url, connection, body) {
    if (readOnly && body) throw new CalendarError('The Outlook setup check only reads calendar data.');
    if (rateLimit?.account === connection && rateLimit.until > Date.now()) throw new CalendarError('Outlook Calendar is rate limited. Try again later.', { status: 429 });
    const token = await accessToken(connection);
    const message = body ? 'Outlook Calendar did not verify the creation.' : 'Outlook Calendar could not be read.';
    try {
      const response = await fetchImpl(url.href, { method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(12_000),
        headers: { authorization: 'Bearer ' + token, prefer: 'IdType="ImmutableId", outlook.timezone="' + zone + '"',
          ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      if (response.status === 401 && cached?.token === token) cached = undefined;
      if (response.status === 429) {
        const raw = response.headers.get('retry-after');
        const delay = /^\d+$/u.test(raw ?? '') ? Number(raw) * 1000 : when(raw) - Date.now();
        rateLimit = { account: connection, until: Date.now() + (Number.isFinite(delay) ? Math.max(1000, delay) : 60_000) };
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new CalendarError(response.status === 429 ? 'Outlook Calendar is rate limited. Try again later.' : message,
          { status: response.status, disconnected: response.status === 401 });
      }
      return await readJSON(response);
    } catch (error) {
      if (error instanceof CalendarError) throw error;
      throw new CalendarError(message);
    }
  }

  async function pages(route, params, connection) {
    const visited = new Set();
    const result = [];
    let url = new URL(route, graph);
    url.search = new URLSearchParams(params);
    while (url) {
      if (url.origin !== graph || url.pathname !== route || url.username || url.password || url.hash || visited.has(url.href) || visited.size >= 20) {
        throw new CalendarError('Outlook Calendar returned an incomplete or unverified event list.');
      }
      visited.add(url.href);
      const page = await request(url, connection);
      if (!Array.isArray(page?.value) || (page['@odata.nextLink'] != null && typeof page['@odata.nextLink'] !== 'string')) {
        throw new CalendarError('Outlook Calendar returned an invalid event list.');
      }
      result.push(...page.value);
      try { url = page['@odata.nextLink'] ? new URL(page['@odata.nextLink']) : null; }
      catch { throw new CalendarError('Outlook Calendar returned an invalid continuation.'); }
    }
    return result;
  }

  async function get(id, connection) {
    if (!eventId(id)) throw new CalendarError('Use a valid Outlook Calendar event reference.');
    const url = new URL(events + '/' + encodeURIComponent(id), graph);
    url.searchParams.set('$select', fields);
    let item;
    try { item = await request(url, connection); }
    catch (error) {
      if (error.status === 404) return { id, status: 'missing' };
      throw error;
    }
    if (item?.id !== id) throw new CalendarError('Outlook Calendar returned an unverified event reference.');
    return eventView(item);
  }

  if (readOnly) return { async checkTestCalendar(name, { from, to }) {
    const connection = key(await credentials());
    const primary = await request(new URL('/v1.0/me/calendar?$select=id', graph), connection);
    if (!eventId(primary?.id)) throw new CalendarError('Outlook did not identify its primary calendar. No events were read.');
    const candidates = await pages('/v1.0/me/calendars', { $select: 'id,name,isDefaultCalendar,isSharedWithMe', $top: '100' }, connection);
    const matches = candidates.filter(calendar => calendar?.name === name);
    if (matches.length !== 1) throw new CalendarError('Choose a unique, exact Outlook test calendar name. No events were read.');
    const [selected] = matches;
    if (!eventId(selected.id) || selected.id === primary.id || selected.isDefaultCalendar !== false || selected.isSharedWithMe !== false) {
      throw new CalendarError('Choose a dedicated non-default, unshared Outlook test calendar. No events were read.');
    }
    const route = '/v1.0/me/calendars/' + encodeURIComponent(selected.id) + '/calendarView';
    const found = await pages(route, { startDateTime: from, endDateTime: to, $select: 'id,start,end,isCancelled', $top: '100' }, connection);
    const active = found.filter(item => item?.isCancelled !== true).map(item => ({ id: item?.id, start: dateTime(item?.start), end: dateTime(item?.end) }));
    if (active.some(item => !eventId(item.id) || !item.start || !item.end || item.start >= item.end)
      || new Set(active.map(item => item.id)).size !== active.length) {
      throw new CalendarError('Outlook returned a test event with unverified times.');
    }
    await credentials(connection);
    return active.filter(item => item.start < to && item.end > from).length;
  } };

  return {
    canUpdate: false,
    async connection() { return key(await credentials()); },
    async list(window, { busyOnly = false, connection } = {}) {
      connection ??= key(await credentials());
      const { from, to } = window;
      const items = await pages(calendarView, { startDateTime: from, endDateTime: to, $select: fields, $top: '250' }, connection);
      return items.filter(item => item?.isCancelled !== true && (!busyOnly || item?.showAs !== 'free' && item?.responseStatus?.response !== 'declined'))
        .map(eventView).filter(event => eventTime(event.start, event.allDay) < when(to) && eventTime(event.end, event.allDay) > when(from))
        .sort((a, b) => eventTime(a.start, a.allDay) - eventTime(b.start, b.allDay));
    },
    get,
    async findCreated(id, connection) {
      if (!transactionId(id)) throw new CalendarError('Outlook Calendar creation reference is invalid.');
      const matches = await pages(events, { $filter: "singleValueExtendedProperties/Any(ep: ep/id eq '" + marker + "' and ep/value eq '" + id + "')",
        $select: 'id', $top: '2' }, connection);
      if (!matches.length) return { id, status: 'missing' };
      if (matches.length !== 1 || !eventId(matches[0]?.id)) throw new CalendarError('Outlook returned an ambiguous creation result.');
      return get(matches[0].id, connection);
    },
    async insert(id, body, connection) {
      if (!transactionId(id)) throw new CalendarError('Outlook Calendar creation reference is invalid.');
      const local = at => ({ dateTime: localTime(at) + ':00', timeZone: zone });
      const recurrence = recurrenceBody(body.recurrence, body.start.dateTime);
      const result = await request(new URL(events, graph), connection, { subject: body.summary,
        ...(body.location ? { location: { displayName: body.location } } : {}),
        start: local(body.start.dateTime), end: local(body.end.dateTime), transactionId: id, isReminderOn: false, attendees: [],
        singleValueExtendedProperties: [{ id: marker, value: id }], ...(recurrence ? { recurrence } : {}) });
      if (!eventId(result?.id)) throw new CalendarError('Outlook Calendar did not verify the event reference.');
      return get(result.id, connection);
    }
  };
}
