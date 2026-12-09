import { createHash } from 'node:crypto';
import { connectGoogle, exchangeGoogleToken } from './google-oauth.mjs';
import { displayTime, instant, shiftDay, TIMEZONE } from './time.mjs';
import { containsSensitive } from './records.mjs';

const API = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
const SCOPE = 'https://www.googleapis.com/auth/calendar.events.owned';

export class CalendarError extends Error {
  constructor(message, { disconnected = false, status = null } = {}) {
    super(message);
    this.disconnected = disconnected;
    this.status = status;
  }
}

const requestToken = (fields, fetchImpl) => exchangeGoogleToken(fields, fetchImpl,
  () => new CalendarError('Google Calendar authorization is unavailable. Reconnect if consent has expired.'));

export function createCalendar({ readCredentials, fetchImpl = fetch }) {
  let cached;
  let refresh;
  const credentials = async () => {
    try {
      const data = await readCredentials();
      if (data?.refresh_token && data.client_id && data.client_secret) return data;
    } catch {}
    throw new CalendarError('Google Calendar is not connected.', { disconnected: true });
  };

  const connectionKey = ({ client_id, refresh_token }) => createHash('sha256')
    .update(JSON.stringify([client_id, refresh_token])).digest('hex');

  async function accessToken(expectedConnection) {
    const data = await credentials();
    const account = connectionKey(data);
    if (expectedConnection && expectedConnection !== account) {
      throw new CalendarError('The Google Calendar connection changed. Review the current connection before trying again.', { disconnected: true });
    }
    if (cached?.account === account && cached.expiresAt > Date.now()) return cached.token;
    if (refresh?.account !== account) {
      const pending = requestToken({
        client_id: data.client_id, client_secret: data.client_secret, refresh_token: data.refresh_token, grant_type: 'refresh_token'
      }, fetchImpl).then(body => {
        cached = { account, token: body.access_token, expiresAt: Date.now() + Math.max(0, body.expires_in - 60) * 1000 };
        return body.access_token;
      }).finally(() => { if (refresh?.pending === pending) refresh = undefined; });
      refresh = { account, pending };
    }
    return refresh.pending;
  }

  async function request(url, { method = 'GET', body, etag, connection } = {}) {
    const token = await accessToken(connection);
    const writing = method !== 'GET';
    const message = writing ? 'Google Calendar did not confirm the write.' : 'Google Calendar could not be read.';
    try {
      const response = await fetchImpl(url, {
        headers: { authorization: 'Bearer ' + token, ...(body ? { 'content-type': 'application/json' } : {}),
          ...(etag ? { 'if-match': etag } : {}) },
        method, ...(body ? { body: JSON.stringify(body) } : {}),
        redirect: 'error', signal: AbortSignal.timeout(12000)
      });
      if (response.status === 401 && cached?.token === token) cached = undefined;
      if (!response.ok) throw new CalendarError(message, { status: response.status });
      return response.status === 204 ? null : await response.json();
    } catch (error) {
      if (error instanceof CalendarError) throw error;
      throw new CalendarError(message);
    }
  }

  async function pages(params, connection) {
    const visited = new Set();
    const items = [];
    let pageToken;
    do {
      if (visited.has(pageToken) || visited.size >= 20) throw new CalendarError('Google Calendar returned an incomplete event list.');
      visited.add(pageToken);
      const url = new URL(API);
      url.search = new URLSearchParams({ ...params, ...(pageToken ? { pageToken } : {}) });
      const page = await request(url, { connection });
      if (!page || typeof page !== 'object' || Array.isArray(page) || (page.items != null && !Array.isArray(page.items))) {
        throw new CalendarError('Google Calendar returned an invalid event list.');
      }
      items.push(...(page.items ?? []));
      pageToken = page.nextPageToken;
      if (pageToken != null && typeof pageToken !== 'string') throw new CalendarError('Google Calendar returned an invalid page token.');
    } while (pageToken);
    return items;
  }

  const urlFor = id => {
    if (!validEventId(id)) throw new CalendarError('Use a valid Google Calendar event reference.');
    return API + '/' + encodeURIComponent(id);
  };

  async function get(id, connection) {
    let item;
    try { item = await request(urlFor(id), { connection }); }
    catch (error) {
      if (error.status === 404 || error.status === 410) return { id, status: error.status === 410 ? 'cancelled' : 'missing' };
      throw error;
    }
    if (item?.id !== id) throw new CalendarError('Google Calendar returned an unverified event reference.');
    return item.status === 'cancelled' ? { id, status: 'cancelled' } : eventView(item, true);
  }

  return {
    async connection() { return connectionKey(await credentials()); },
    async list(window, { busyOnly = false, connection } = {}) {
      const from = Date.parse(window.from);
      const to = Date.parse(window.to);
      // Read adjacent dates because Google applies its calendar's timezone to all-day filters.
      const padding = 2 * 86_400_000;
      const items = await pages({
        timeMin: new Date(from - padding).toISOString(), timeMax: new Date(to + padding).toISOString(),
        timeZone: TIMEZONE, singleEvents: 'true', orderBy: 'startTime', maxResults: '250',
        fields: 'nextPageToken,items(id,summary,location,status,transparency,attendees(self,responseStatus),start,end,recurringEventId)'
      }, connection);
      return items.filter(item => item?.status !== 'cancelled' && (!busyOnly || (item?.transparency !== 'transparent'
        && !(Array.isArray(item?.attendees) && item.attendees.some(person => person?.self && person.responseStatus === 'declined')))))
        .map(item => eventView(item))
        .filter(event => eventTime(event.start, event.allDay) < to && eventTime(event.end, event.allDay) > from)
        .sort((a, b) => eventTime(a.start, a.allDay) - eventTime(b.start, b.allDay));
    },
    get,
    async seriesExceptions(event, connection) {
      if (typeof event.iCalUID !== 'string' || !event.iCalUID) throw new CalendarError('Google did not identify the recurring series.');
      const items = await pages({ iCalUID: event.iCalUID, singleEvents: 'false', showDeleted: 'true', maxResults: '250',
        fields: 'nextPageToken,items(id,etag,status,recurringEventId,eventType,organizer(self),attendees(self),attendeesOmitted,locked)' }, connection);
      if (!items.some(item => item?.id === event.id && item.etag === event.etag)
        || items.some(item => !validEventId(item?.id) || (item.id !== event.id && item.recurringEventId !== event.id))) {
        throw new CalendarError('Google Calendar returned an unverified series. Review it in Google Calendar.');
      }
      return items.filter(item => item.id !== event.id);
    },
    async insert(id, body, connection) {
      let saved;
      try { saved = await request(API + '?sendUpdates=none', { method: 'POST', body: { ...body, id }, connection }); }
      catch (error) {
        if (error.status !== 409) throw error;
        const existing = await get(id, connection);
        if (!existing.editable) throw new CalendarError('Google Calendar did not verify the existing event as a private personal event.');
        return existing;
      }
      return eventView(saved, true);
    },
    async patch(id, body, etag, connection) {
      return eventView(await request(urlFor(id) + '?sendUpdates=none', { method: 'PATCH', body, etag, connection }), true);
    },
    async cancel(id, etag, connection) {
      const result = await request(urlFor(id) + '?sendUpdates=none', { method: 'DELETE', etag, connection });
      if (result !== null) throw new CalendarError('Google Calendar did not verify cancellation.');
    }
  };
}

export const validEventId = id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,1024}$/.test(id);

export function privateEvent(item) {
  return item?.organizer?.self === true && item.eventType === 'default'
    && (item.attendees === undefined || (Array.isArray(item.attendees) && item.attendees.length === 0))
    && !item.attendeesOmitted && !item.locked;
}

export function eventTime(value, allDay) {
  if (typeof value !== 'string') return NaN;
  if (!allDay) return /T.+(?:Z|[+-]\d\d:\d\d)$/i.test(value) ? Date.parse(value) : NaN;
  try { return value.length === 10 ? Date.parse(instant(value, true)) : NaN; }
  catch { return NaN; }
}

function eventView(item, detailed = false) {
  const allDay = !item?.start?.dateTime && !item?.end?.dateTime;
  const start = allDay ? item?.start?.date : item?.start?.dateTime;
  const end = allDay ? item?.end?.date : item?.end?.dateTime;
  if (!validEventId(item?.id) || !(eventTime(start, allDay) < eventTime(end, allDay))
    || (item.recurringEventId !== undefined && !validEventId(item.recurringEventId))
    || (item.recurrence !== undefined && (!Array.isArray(item.recurrence) || item.recurrence.some(line => typeof line !== 'string')))) {
    throw new CalendarError('Google Calendar returned an event with unverified details.');
  }
  const title = typeof item.summary === 'string' ? item.summary.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().replace(/\s+/g, ' ') : '';
  const location = typeof item.location === 'string' ? item.location.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim() : '';
  return {
    id: item.id, title: title && !containsSensitive(title) ? title.slice(0, 200) : 'Untitled event',
    ...(location && !containsSensitive(location) ? { location: location.slice(0, 200) } : {}),
    start, end, allDay, seriesId: item.recurringEventId ?? null,
    ...(detailed ? { status: item.status, etag: item.etag, recurrence: item.recurrence ?? null,
      timeZone: item.start.timeZone, marker: item.extendedProperties?.private?.personalAssistantWrite,
      editable: privateEvent(item), iCalUID: item.iCalUID, originalStart: item.originalStartTime?.dateTime ?? item.originalStartTime?.date } : {})
  };
}

export function eventTiming(event) {
  const lastDay = event.allDay ? shiftDay(event.end, -1) : null;
  return event.allDay
    ? event.start + (lastDay === event.start ? '' : ' to ' + lastDay) + ' (all day)'
    : displayTime(event.start) + ' to ' + displayTime(event.end);
}

export function eventLine(event, showReference = false) {
  return '- ' + event.title.slice(0, 200) + ' · ' + eventTiming(event) + (event.location ? ' · ' + event.location : '')
    + (showReference ? ' [event:' + (event.reference ?? event.id) + ']'
      + (event.seriesId ? ' [series:' + (event.seriesReference ?? event.seriesId) + ']' : '') : '');
}

export const connectCalendar = options => connectGoogle({
  ...options, requestToken, ConsentError: CalendarError, scope: SCOPE, product: 'Google Calendar'
});
