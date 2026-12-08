import { createHash } from 'node:crypto';
import { validateResearchAnalysis } from './model.mjs';
import { containsSensitive, id } from './records.mjs';
import { createResearchSources, normalizeEvidence, publicPage } from './research-sources.mjs';
import { addHistory } from './storage.mjs';
import { dateKey, displayTime, instant, nextOccurrence, shiftDay } from './time.mjs';
import { listingEvidence } from './watch-evidence.mjs';
import { activeWatch, previewWatchStop } from './watches.mjs';

export const researchReads = new Set(['research.run', 'research.list']);
export const researchGated = new Set(['research.schedule', 'research.stop', 'research.stop_created']);
const weekendTitle = 'Bangkok weekend briefing';
const week = { unit: 'week', interval: 1 };
const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const monthNames = ['january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december'];
const monthPattern = monthNames.map(name => name.slice(0, 3) + '(?:' + name.slice(3) + ')?').join('|');
const day = '(\\d{1,2})';
const month = '(' + monthPattern + ')';
const dateSuffix = ' ' + month + ' (\\d{4})';
const eventDate = new RegExp('^(?:' + day + '(?: ' + month + '(?: (\\d{4}))?)?\\s*[-–—]\\s*)?' + day + dateSuffix + '$', 'iu');
const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;
const externalText = /(?:\b[a-z][a-z0-9+.-]*:\/\/|@|\b[\p{L}\p{N}-]+\.(?:com|org|net|gov|th|io|co|app|info|site|me|ly)\b)/iu;
const activeSchedules = state => Object.values(state.researchSchedules ?? {}).filter(record => !record.stoppedAt);
const titleFor = spec => spec.mode === 'bangkok_weekend' ? weekendTitle : spec.topic;
const reportHash = value => createHash('sha256').update(value).digest('hex');
const weekdayOf = date => new Date(date + 'T00:00:00Z').getUTCDay();

function weekend(at) {
  const today = dateKey(at);
  const weekday = weekdayOf(today);
  const start = shiftDay(today, weekday === 0 ? -1 : 6 - weekday);
  return { start, end: shiftDay(start, 1) };
}

function eventDates(evidence) {
  const match = eventDate.exec(evidence);
  if (!match) return null;
  const [, firstDay, firstMonth, firstYear, lastDay, lastMonth, lastYear] = match;
  const monthNumber = name => monthNames.findIndex(month => month.startsWith(name.toLowerCase())) + 1;
  const last = monthNumber(lastMonth);
  const first = firstMonth ? monthNumber(firstMonth) : last;
  const year = firstYear ?? String(Number(lastYear) - Number(first > last));
  const iso = (y, m, d) => y + '-' + String(m).padStart(2, '0') + '-' + d.padStart(2, '0');
  const start = iso(year, first, firstDay ?? lastDay);
  const end = iso(lastYear, last, lastDay);
  try {
    if (instant(start, true) > instant(end, true)) return null;
    return { start, end };
  } catch {
    return null;
  }
}

function sameListing(excerpt, label, date) {
  const separator = /^[\s·:|,–—/-]{1,8}$/u;
  return (excerpt.startsWith(label) && excerpt.endsWith(date) && separator.test(excerpt.slice(label.length, -date.length)))
    || (excerpt.startsWith(date) && excerpt.endsWith(label) && separator.test(excerpt.slice(date.length, -label.length)));
}

export function researchSpec(action, ownerRequest) {
  const { mode, topic, urls } = action;
  if (mode === 'bangkok_weekend') {
    if (topic !== null || urls.length) throw new Error('The Bangkok weekend briefing uses its configured venue listings.');
    return { mode, topic: null, urls: [] };
  }
  const subject = normalizeEvidence(topic ?? '');
  const requestedText = normalizeEvidence(ownerRequest).toLowerCase();
  if (!subject || !requestedText.includes(subject.toLowerCase()) || externalText.test(subject)
    || /\b\d{6,}\b/u.test(subject) || containsSensitive(subject)) {
    throw new Error('Please state the exact public topic or comparison you want to research.');
  }
  const explicitUrls = new Set((ownerRequest.match(/https?:\/\/[^\s<>"']+/giu) ?? [])
    .map(value => publicPage(value.replace(/[),.!?]+$/u, ''))?.href));
  const verifiedUrls = urls.map(value => publicPage(value)?.href);
  if (explicitUrls.has(undefined) || verifiedUrls.some(value => !value || !explicitUrls.has(value))
    || new Set(verifiedUrls).size !== explicitUrls.size) {
    throw new Error('Supply up to three exact public HTTPS source links without query strings or fragments.');
  }
  return { mode, topic: subject, urls: [...new Set(verifiedUrls)].sort() };
}

function labelFor(record) {
  return titleFor(record.spec) + ' [' + record.id + '] · ' + weekdays[record.weekday] + ' at ' + record.time + ' Bangkok';
}

function creationDate(state, record) {
  const at = record.createdAt ?? state.history.findLast(entry => entry.action === 'research.schedule' && entry.id === record.id)?.at;
  return at ? dateKey(at) : null;
}

export function researchContext(state) {
  return activeSchedules(state).map(record => ({ id: record.id, title: titleFor(record.spec) }));
}

export function listResearch(state) {
  const active = activeSchedules(state);
  if (!active.length) return 'No weekly research schedules are active.';
  return active.map(record => '- ' + labelFor(record) + (creationDate(state, record) ? ' · created ' + creationDate(state, record) : '')).join('\n') + (!state.settings.destination
    ? '\nDelivery is off. Select a private notification conversation to receive reports.' : '');
}

export function previewResearch(state, action, ownerRequest, at) {
  if (action.op === 'research.stop_created') {
    instant(action.date, true);
    const schedules = activeSchedules(state);
    const matches = schedules.filter(record => creationDate(state, record) === action.date)
      .map(record => ({ action: { op: 'research.stop', id: record.id }, description: 'Stop ' + labelFor(record) + '.' }));
    for (const record of Object.values(state.watches ?? {})) {
      if (activeWatch(state, record, at) && dateKey(record.startedAt) === action.date) matches.push(previewWatchStop(record));
    }
    if (!matches.length) return { reply: 'No active monitoring request has a verified creation date of ' + action.date
      + ' (Bangkok). List your schedules or watches and choose its reference.' };
    if (matches.length > 1 || schedules.some(record => !creationDate(state, record))) {
      return { reply: 'Choose the exact monitoring reference. ' + (matches.length > 1
        ? 'Multiple requests match this date.' : 'An older active schedule has no verified creation date.')
        + '\n' + matches.map(match => '- ' + match.description).join('\n') };
    }
    return { ...matches[0], description: matches[0].description + ' Created ' + action.date + ' (Bangkok).' };
  }
  if (action.op === 'research.stop') {
    const record = activeSchedules(state).find(item => item.id === action.id);
    if (!record) return { reply: 'No active research schedule matches that reference. Ask to list your research schedules.' };
    return { action, description: 'Stop ' + labelFor(record) + '.' };
  }

  const spec = researchSpec(action, ownerRequest);
  const weekday = action.weekday === null ? 5 : weekdays.findIndex(day => day.toLowerCase() === action.weekday);
  const time = action.time ?? '09:00';
  if (weekday < 0 || !timePattern.test(time)) throw new Error('Choose a valid weekly day and time in Bangkok.');
  const sources = spec.mode === 'bangkok_weekend' ? 'the configured Bangkok venue listings'
    : spec.urls.length ? spec.urls.join(', ') : 'an English Wikipedia search for the public topic';
  return { action, schedule: { spec, weekday, time },
    description: 'Schedule ' + titleFor(spec) + ' each ' + weekdays[weekday] + ' at ' + time + ' Bangkok using ' + sources
      + '. Reports with new verified findings use your configured private destination.' };
}

export function applyResearch(state, item, at) {
  if (item.action.op === 'research.stop') {
    const record = activeSchedules(state).find(itemRecord => itemRecord.id === item.action.id);
    if (!record) return 'That research schedule is already stopped.';
    record.stoppedAt = at;
    addHistory(state, at, 'research.stop', record.id);
    return 'Stopped ' + labelFor(record) + '.';
  }
  const { weekday, time, spec } = item.schedule;
  const active = activeSchedules(state);
  const existing = active.find(record => record.weekday === weekday && record.time === time
    && record.spec.mode === spec.mode && record.spec.topic?.toLowerCase() === spec.topic?.toLowerCase()
    && JSON.stringify(record.spec.urls) === JSON.stringify(spec.urls));
  if (existing) return 'Already scheduled · ' + labelFor(existing) + '.';
  if (active.length >= 5) return 'You can have up to five active weekly research schedules. Stop one before adding another.';
  const today = dateKey(at);
  const date = shiftDay(today, (weekday - weekdayOf(today) + 7) % 7);
  const next = instant(date + 'T' + time);
  const record = { id: id('res'), spec, weekday, time, createdAt: at, nextAt: next > at ? next : advanceResearch(next, at) };
  state.researchSchedules ??= {};
  state.researchSchedules[record.id] = record;
  addHistory(state, at, 'research.schedule', record.id);
  return 'Scheduled ' + labelFor(record) + '.' + (state.settings.destination ? '' : ' Select a private notification conversation to receive reports.');
}

export const advanceResearch = (nextAt, at) => nextOccurrence(nextAt, week, at);
export function researchCutoff(dueAt) {
  const nextDay = instant(shiftDay(dateKey(dueAt), 1), true);
  return new Date(Math.min(Date.parse(nextDay), Date.parse(dueAt) + 4 * 3_600_000)).toISOString();
}

function verifiedFindings(result, pages, dates) {
  const seen = new Set();
  const findings = [];
  for (const point of result.findings) {
    const page = pages.find(item => item.id === point.source_id);
    const excerpt = normalizeEvidence(point.excerpt);
    if (!page || excerpt.length < 12 || !page.text.includes(excerpt) || externalText.test(excerpt) || containsSensitive(excerpt)) continue;
    let key = [page.url, excerpt.toLowerCase()];
    if (dates) {
      const label = normalizeEvidence(point.label ?? '');
      const dateEvidence = normalizeEvidence(point.date_evidence ?? '');
      const range = eventDates(dateEvidence);
      if (!label || !range || !sameListing(excerpt, label, dateEvidence)
        || range.start > dates.end || range.end < dates.start) continue;
      key = [page.url, label.toLowerCase(), range.start, range.end];
    } else if (point.label !== null || point.date_evidence !== null) continue;
    const evidenceHash = reportHash(JSON.stringify(key));
    if (seen.has(evidenceHash)) continue;
    seen.add(evidenceHash);
    findings.push({ page, excerpt, evidenceHash });
  }
  return findings;
}

export function createResearch({ provider, clock = () => new Date(), sources = createResearchSources({ clock }) }) {
  return {
    checkWatch(record) {
      return sources.readWatchPage(record.spec.url, (response, checkedAt) =>
        listingEvidence(response, record.spec, record.startedAt, checkedAt));
    },
    async run(spec, at) {
      const dates = spec.mode === 'bangkok_weekend' ? weekend(at) : null;
      const labels = { comparison: 'Comparison', discovery: 'Discovery', travel_requirements: 'Official entry guidance', travel_public: 'Public travel options' };
      const prefix = dates ? weekendTitle + ' · ' + dates.start + ' to ' + dates.end + ' (Bangkok)'
        : (labels[spec.mode] ?? 'Research') + ' · ' + spec.topic;
      const collected = await sources.collect(spec);
      const pages = collected.pages.map((page, index) => ({ ...page, id: 'S' + (index + 1) }));
      const checkedAt = dateKey(clock());
      let findings = [];
      let analysisUnavailable = false;
      if (pages.length) {
        try {
          const result = validateResearchAnalysis(await provider.analyzeResearch({
            mode: spec.mode, topic: spec.topic, window: dates,
            pages: pages.map(({ id, text }) => ({ id, text }))
          }));
          findings = verifiedFindings(result, pages, dates);
        } catch {
          analysisUnavailable = true;
        }
      }
      const lines = findings.map(({ page, excerpt }) => '• “' + excerpt + '”\n  ' + page.url
        + (page.modified && page.modified <= checkedAt ? ' · Last-Modified ' + page.modified : ''));
      const evidence = lines.length ? 'Source evidence\n' + lines.join('\n')
        : 'Source evidence\n' + (pages.length && !analysisUnavailable ? 'No matching finding could be verified in the pages read.' : 'No source evidence could be verified.');
      const uncertainty = [];
      if (collected.indexUnavailable) uncertainty.push('At least one public index search was unavailable.');
      if (collected.unavailable) uncertainty.push(collected.unavailable + ' source(s) were unavailable or stale.');
      if (analysisUnavailable) uncertainty.push('The evidence selection was unavailable.');
      if (spec.mode === 'comparison' && new Set(findings.map(item => item.page.url)).size < 2) uncertainty.push('Fewer than two source pages support this comparison.');
      if (dates) uncertainty.push('Coverage is limited to the selected venue listings. Event changes, ticket availability and access were unverified.');
      else uncertainty.push('Excerpts are source statements. Coverage and current details beyond them remain uncertain.');
      return { fingerprint: findings.map(item => item.evidenceHash).sort(),
        sourceHashes: dates ? [] : pages.map(page => reportHash(JSON.stringify([page.url, page.text]))).sort(),
        outcome: findings.length ? 'verified' : analysisUnavailable || collected.indexUnavailable || collected.unavailable ? 'unavailable' : 'empty',
        content: [prefix, evidence, 'Freshness · ' + (pages.length ? 'Read ' + pages.length + ' public page(s) on ' + checkedAt + ' (Bangkok).' : 'No public page was verified as read.'),
          'Uncertainty · ' + uncertainty.join(' ')].join('\n\n') };
    }
  };
}
