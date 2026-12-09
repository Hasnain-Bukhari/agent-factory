import { briefingKinds, briefingOccurrenceKey, briefingSchedules, briefingWeekdays, readBriefingSources, renderBriefing } from './briefing.mjs';
import { prepareLink, refreshPreparationLink } from './calendar-scheduling.mjs';
import { calendarRevision, calendarSelection, resolveCalendar } from './calendar-selection.mjs';
import { checklistNeedsReminder } from './checklist-data.mjs';
import { collectEmailAlerts, emailAlertCurrent, emailAlertFailure } from './email-assistant.mjs';
import { advanceResearch, researchCutoff } from './research.mjs';
import { matchesWorkflowDestination } from './routines.mjs';
import { addHistory, finishDelivery as finish } from './storage.mjs';
import { dateKey, displayTime, instant, nextOccurrence, shiftDay } from './time.mjs';
import { watchAlert, watchCheckLease, watchDeliveryKey, watchInterval, watchRetryWindow } from './watches.mjs';

export class RejectedDelivery extends Error {
  constructor({ retrySeconds } = {}) {
    super('The notification provider rejected delivery.');
    this.retrySeconds = retrySeconds;
  }
}

const plusSeconds = (at, seconds) => new Date(Date.parse(at) + seconds * 1000).toISOString();
const terminal = new Set(['sent', 'uncertain', 'failed', 'skipped']);
const deliveryLimit = 4000;
const sameLink = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const reminderSchedule = record => [record.nextAt, record.anchor, record.repeat, record.task];
const reminderCutoff = record => record?.adminLink?.cutoff ?? record?.travelLink?.target ?? record?.localEventLink?.startsAt;

function briefingDue(kind, schedule, date, at) {
  if (dateKey(at) !== date) return false;
  const due = instant(date + 'T' + schedule.time);
  return (kind !== 'weekly' || briefingWeekdays[new Date(date + 'T00:00:00Z').getUTCDay()] === schedule.weekday)
    && (!schedule.firstAt || due >= schedule.firstAt)
    && due <= at && at <= plusSeconds(due, 4 * 3600);
}

function briefingEnabled(schedule, destination) {
  return schedule && (schedule.status === undefined
    || schedule.status === 'active' && matchesWorkflowDestination(schedule.recipient, destination));
}

function briefingScheduleMatches(settings, job) {
  const schedule = briefingSchedules(settings)[job.briefingKind ?? 'morning'];
  return briefingEnabled(schedule, settings.destination) && schedule.time === job.briefingTime
    && (schedule.revision ?? null) === (job.briefingRevision ?? null);
}

function briefingCurrent(state, job, at) {
  const kind = job.briefingKind ?? 'morning';
  return (job.calendarRevision ?? null) === calendarRevision(state.settings)
    && briefingScheduleMatches(state.settings, job) && briefingDue(kind, briefingSchedules(state.settings)[kind], job.subject, at);
}

export function createScheduler({ store, calendar, gmail, research, send, clock = () => new Date() }) {
  const now = () => clock().toISOString();
  const stamp = (recipient, key, kind, subject, text, at) => ({
    key, kind, subject, text: text.length > deliveryLimit ? text.slice(0, deliveryLimit - 2).replace(/[\uD800-\uDBFF]$/u, '') + '…' : text,
    recipient, createdAt: at, status: 'sending', attempts: 1
  });
  const available = recipient => recipient && send[recipient.channel]?.ownerId === recipient.ownerId;
  const sameRecipient = (left, right) => left?.channel === right?.channel && left?.ownerId === right?.ownerId;
  let ticking = false;
  const nextBriefingAttempt = new Map();
  const prepChecks = new Map();
  let nextEmailAttempt;
  const checkedTracks = new Map();
  let researching = false;
  let preparationRevision;

  async function recover() {
    const at = now();
    await store.change(state => {
      for (const job of Object.values(state.deliveries)) {
        if (job.status === 'sending') finish(state, job, 'uncertain', at);
      }
      for (const record of Object.values(state.watches ?? {})) {
        if (!record.checkUntil) continue;
        delete record.checkUntil;
        record.lastCheck.outcome = 'interrupted';
      }
    });
  }

  async function refreshPreparation(at) {
    const snapshot = await store.read();
    const provider = calendarSelection(snapshot.settings);
    if (provider === 'none' || !available(snapshot.settings.destination)) return new Map();
    const revision = calendarRevision(snapshot.settings);
    if (preparationRevision !== revision) prepChecks.clear();
    preparationRevision = revision;
    const retrying = new Map(Object.values(snapshot.deliveries).filter(job => job.eventLink && job.status === 'retry')
      .map(job => [job.subject, job.retryAt]));
    const pending = snapshot.reminders.filter(record => record.eventLink
      && (record.eventLink.connection.startsWith('outlook:') ? 'outlook' : 'google') === provider
      && (record.status === 'pending' || record.status === 'fired' && retrying.has(record.id)));
    const activeIds = new Set(pending.map(record => record.id));
    for (const key of prepChecks.keys()) if (!activeIds.has(key)) prepChecks.delete(key);
    const last = record => prepChecks.get(record.id);
    const selected = pending.filter(record => !last(record) || last(record).next <= at
      || (record.nextAt <= at && (!last(record).due || last(record).ready && record.status === 'pending'))
      || (retrying.get(record.id) <= at && last(record).at < retrying.get(record.id)))
      .sort((a, b) => (last(a)?.next ?? '').localeCompare(last(b)?.next ?? '') || a.nextAt.localeCompare(b.nextAt))
      .slice(0, 5);
    if (!selected.length) return new Map();

    const source = await resolveCalendar(calendar);
    if ((source?.revision ?? null) !== revision) return new Map();
    const lookups = new Map();
    for (const record of selected) {
      const link = record.eventLink;
      const key = link.connection + ':' + link.id;
      if (!lookups.has(key)) lookups.set(key, Promise.resolve().then(() => source.get(link.id, link.connection)).catch(() => null));
    }
    const ready = new Map();
    const results = await Promise.all(selected.map(async record => {
      prepChecks.set(record.id, { at, next: plusSeconds(at, 60), due: record.nextAt <= at });
      const { connection, id } = record.eventLink;
      const event = await lookups.get(connection + ':' + id);
      if (!event) return { record };
      if (event.status === 'missing') {
        return { record, link: record.eventLink.startsAt <= plusSeconds(at, -86_400) ? record.eventLink : undefined };
      }
      if (event.status === 'cancelled') return { record, link: null };
      try { return { record, link: prepareLink(event, connection, record.eventLink.leadMinutes) }; }
      catch { return { record }; }
    }));
    const checkedAt = now();
    await store.change(state => {
      if (calendarRevision(state.settings) !== revision) return;
      for (const { record, link } of results) {
        const current = state.reminders.find(item => item.id === record.id);
        if (link === undefined || current?.updatedAt !== record.updatedAt
          || current.status !== record.status || !sameLink(current.eventLink, record.eventLink)) continue;
        refreshPreparationLink(state, current, link, checkedAt);
        if (current.status !== 'cancelled' && current.nextAt <= checkedAt) {
          ready.set(current.id, { link: current.eventLink, revision });
          prepChecks.get(current.id).ready = true;
        }
      }
    });
    return ready;
  }

  const prepText = record => 'Reminder · ' + record.title + ' · Event starts ' + displayTime(record.eventLink.startsAt) + ' (Bangkok)';
  const reminderText = record => 'Reminder · ' + record.title;

  async function claimReminder(at, verifiedPreparation) {
    const snapshot = await store.read();
    const verified = (state, id, link) => {
      const observed = verifiedPreparation.get(id);
      return observed?.revision === calendarRevision(state.settings) && sameLink(link, observed.link);
    };
    const expiredReminder = (state, record) => reminderCutoff(record) && reminderCutoff(record) <= at
      || record.checklist && !checklistNeedsReminder(state, record.checklist);
    const due = (state, record) => record.status === 'pending' && record.nextAt <= at && !expiredReminder(state, record)
      && (!record.eventLink || verified(state, record.id, record.eventLink));
    if (!snapshot.reminders.some(record => record.status === 'pending' && expiredReminder(snapshot, record))
      && !(available(snapshot.settings.destination) && snapshot.reminders.some(record => due(snapshot, record)))
      && !Object.values(snapshot.deliveries).some(job => terminal.has(job.status) && job.createdAt < plusSeconds(at, -31 * 86400)
        || job.status === 'retry' && !job.emailLink && !['research', 'watch'].includes(job.kind))) return null;
    return store.change(state => {
      const recipient = state.settings.destination;
      for (const record of state.reminders) {
        if (record.status !== 'pending' || !expiredReminder(state, record)) continue;
        record.status = 'cancelled';
        record.updatedAt = at;
        addHistory(state, at, record.adminLink ? 'admin.reminder_expired' : 'reminder.expired-on-source-close', record.id);
      }
      for (const job of Object.values(state.deliveries)) {
        if (terminal.has(job.status) && job.createdAt < plusSeconds(at, -31 * 86400)) delete state.deliveries[job.key];
        if (job.status !== 'retry' || job.emailLink || ['research', 'watch'].includes(job.kind)) continue;
        const record = job.kind === 'reminder' ? state.reminders.find(item => item.id === job.subject) : null;
        const stopped = (record && (['cancelled', 'waiting'].includes(record.status) || record.updatedAt !== job.createdAt))
          || (record && (expiredReminder(state, record) || job.reminderSchedule && !sameLink(job.reminderSchedule, reminderSchedule(record))))
          || (job.adminLink && (!sameLink(job.adminLink, record?.adminLink) || job.adminLink.cutoff <= at))
          || (job.eventLink && !sameLink(job.eventLink, record?.eventLink));
        const expired = job.kind === 'briefing' && !briefingCurrent(state, job, at);
        if (stopped || expired || !sameRecipient(job.recipient, recipient)) {
          if (expired && job.briefingKind === 'weekly' && briefingScheduleMatches(state.settings, job)
            && sameRecipient(job.recipient, recipient)) job.briefingOutcome = 'expired';
          finish(state, job, 'skipped', at);
        } else if (job.retryAt <= at && available(recipient)) {
          if (job.eventLink && !verified(state, job.subject, job.eventLink)) continue;
          job.status = 'sending';
          job.attempts++;
          if (job.eventLink) {
            job.calendarRevision = calendarRevision(state.settings);
            job.text = prepText(record);
          }
          return job;
        }
      }
      if (!available(recipient)) return null;
      const record = state.reminders.filter(record => due(state, record))
        .sort((a, b) => a.nextAt.localeCompare(b.nextAt))[0];
      if (!record) return null;
      const key = 'reminder:' + record.id + ':' + record.nextAt;
      const previous = record.nextAt;
      if (record.repeat) record.nextAt = nextOccurrence(record.anchor, record.repeat, [at, previous].sort().at(-1));
      else record.status = 'fired';
      record.updatedAt = at;
      if (Object.hasOwn(state.deliveries, key)) return null;
      const job = stamp(recipient, key, 'reminder', record.id, record.eventLink ? prepText(record) : reminderText(record), at);
      job.reminderSchedule = reminderSchedule(record);
      if (record.eventLink) Object.assign(job, { eventLink: record.eventLink, calendarRevision: calendarRevision(state.settings) });
      if (record.adminLink) job.adminLink = record.adminLink;
      state.deliveries[key] = job;
      return job;
    });
  }

  async function claimBriefing(kind, at) {
    const snapshot = await store.read();
    const { destination } = snapshot.settings;
    const schedule = briefingSchedules(snapshot.settings)[kind];
    const date = dateKey(at);
    const key = briefingOccurrenceKey(kind, date);
    if (!available(destination) || snapshot.deliveries[key] || !briefingEnabled(schedule, destination)
      || !briefingDue(kind, schedule, date, at)) return null;
    const last = nextBriefingAttempt.get(kind);
    if (last?.key === key && last.revision === schedule.revision && last.at > at) return null;
    const sources = await readBriefingSources(snapshot, calendar, gmail, at, kind);
    return store.change(state => {
      const checkedAt = now();
      const current = briefingSchedules(state.settings)[kind];
      if (Object.hasOwn(state.deliveries, key) || !sameRecipient(state.settings.destination, destination)
        || (sources.schedule?.revision ?? null) !== calendarRevision(state.settings)
        || !briefingEnabled(current, destination) || current.time !== schedule.time || current.revision !== schedule.revision
        || !briefingDue(kind, current, date, checkedAt)) return null;
      const { fingerprint, content, retryable } = renderBriefing(state, checkedAt, kind, sources);
      if (!fingerprint && retryable) {
        nextBriefingAttempt.set(kind, { key, revision: schedule.revision, at: plusSeconds(checkedAt, 60) });
        return null;
      }
      const job = stamp(destination, key, 'briefing', date, content, checkedAt);
      Object.assign(job, { fingerprint, briefingKind: kind, briefingTime: schedule.time, briefingRevision: schedule.revision,
        calendarRevision: calendarRevision(state.settings) });
      state.deliveries[key] = job;
      const prior = state.deliveries[briefingOccurrenceKey(kind, shiftDay(date, kind === 'weekly' ? -7 : -1))];
      const previouslyCovered = prior && (['sent', 'uncertain'].includes(prior.status)
        || prior.status === 'skipped' && (prior.briefingOutcome === 'unchanged' || !prior.briefingKind && !prior.retryAt));
      if (!fingerprint) job.briefingOutcome = 'empty';
      else if (previouslyCovered && prior.fingerprint === fingerprint && sameRecipient(prior.recipient, destination)) {
        job.briefingOutcome = 'unchanged';
      }
      if (job.briefingOutcome) {
        finish(state, job, 'skipped', checkedAt);
        return null;
      }
      return job;
    });
  }

  async function claimEmail(at) {
    if (!gmail || nextEmailAttempt > at) return [];
    const snapshot = await store.read();
    const destination = snapshot.settings.destination;
    if (!available(destination)) return [];
    const settings = snapshot.settings.emailAlerts;
    const enabled = settings?.importantSince || settings?.followups;
    if (enabled && snapshot.settings.emailAlertIssue?.retryAt > at) return [];
    if (!enabled && !Object.values(snapshot.deliveries).some(job => job.status === 'retry' && job.emailLink)) return [];
    const { candidates, fulfilled, issue } = await collectEmailAlerts(snapshot, gmail, at, checkedTracks)
      .catch(error => ({ candidates: [], fulfilled: [], issue: emailAlertFailure(error) }));
    nextEmailAttempt = plusSeconds(at, issue ? 300 : 60);
    return store.change(state => {
      const checkedAt = now();
      if (!sameRecipient(destination, state.settings.destination)) return [];
      if (sameLink(settings, state.settings.emailAlerts)) {
        if (issue) state.settings.emailAlertIssue = { at: checkedAt, retryAt: plusSeconds(checkedAt, 300), outcome: issue };
        else delete state.settings.emailAlertIssue;
      }
      for (const observed of fulfilled) {
        const record = state.emailTracks?.[observed.id];
        if (record?.generation === observed.generation && !record.closedAt && !record.fulfilledAt) {
          record.fulfilledAt = checkedAt;
          addHistory(state, checkedAt, 'email.track', record.id, 'reply-received');
        }
      }
      for (const previous of Object.values(state.deliveries)) {
        if (previous.status === 'retry' && previous.emailLink
          && (!emailAlertCurrent(state, previous, checkedAt) || !sameRecipient(destination, previous.recipient))) {
          finish(state, previous, 'skipped', checkedAt);
        }
      }
      const jobs = [];
      for (const candidate of candidates) {
        if (!emailAlertCurrent(state, candidate, checkedAt)) continue;
        const previous = state.deliveries[candidate.key];
        if (previous) {
          if (previous.status !== 'retry' || previous.retryAt > checkedAt || !sameRecipient(previous.recipient, destination)) continue;
          previous.status = 'sending';
          previous.attempts++;
          jobs.push(previous);
          continue;
        }
        const track = candidate.kind === 'email-followup' ? state.emailTracks[candidate.subject] : null;
        if (track?.alerted) continue;
        const { key, kind, subject, text, emailLink } = candidate;
        const job = { ...stamp(destination, key, kind, subject, text, checkedAt), emailLink };
        state.deliveries[key] = job;
        if (track) track.alerted = true;
        jobs.push(job);
      }
      return jobs;
    });
  }

  function researchCurrent(state, job, at) {
    const schedule = state.researchSchedules?.[job.subject];
    return schedule && !schedule.stoppedAt && job.researchCutoff > at
      && sameRecipient(state.settings.destination, job.recipient);
  }

  async function claimResearch(at) {
    const snapshot = await store.read();
    const destination = snapshot.settings.destination;
    const retries = Object.values(snapshot.deliveries).filter(job => job.kind === 'research' && job.status === 'retry');
    if (retries.some(job => !researchCurrent(snapshot, job, at) || job.retryAt <= at && available(destination))) {
      const retry = await store.change(state => {
        const checkedAt = now();
        let ready;
        for (const previous of retries) {
          const job = state.deliveries[previous.key];
          if (job?.status !== 'retry') continue;
          if (!researchCurrent(state, job, checkedAt)) finish(state, job, 'skipped', checkedAt);
          else if (!ready && job.retryAt <= checkedAt && available(job.recipient)) {
            job.status = 'sending';
            job.attempts++;
            ready = job;
          }
        }
        return ready;
      });
      if (retry) return retry;
    }
    if (!available(destination)) return null;
    const schedule = Object.values(snapshot.researchSchedules ?? {}).filter(record => !record.stoppedAt && record.nextAt <= at)
      .sort((left, right) => left.nextAt.localeCompare(right.nextAt))[0];
    if (!schedule) return null;
    const nextAt = advanceResearch(schedule.nextAt, at);
    const dueAt = instant(shiftDay(dateKey(nextAt), -7) + 'T' + schedule.time);
    const cutoff = researchCutoff(dueAt);
    const key = 'research:' + schedule.id + ':' + dueAt;
    const report = at < cutoff ? await research.run(schedule.spec, dueAt) : null;
    return store.change(state => {
      const checkedAt = now();
      const current = state.researchSchedules?.[schedule.id];
      if (!current || current.stoppedAt || current.nextAt !== schedule.nextAt || Object.hasOwn(state.deliveries, key)
        || !sameRecipient(destination, state.settings.destination)) return null;
      current.nextAt = nextAt;
      const job = stamp(destination, key, 'research', current.id, report?.content ?? '', checkedAt);
      job.researchCutoff = cutoff;
      job.evidence = report?.fingerprint ?? [];
      job.sourceHashes = report?.sourceHashes ?? [];
      state.deliveries[key] = job;
      if (!report || checkedAt >= cutoff) job.researchOutcome = 'expired';
      else if (!job.evidence.length) job.researchOutcome = report.outcome;
      else {
        const previous = Object.values(state.deliveries).findLast(item => item.kind === 'research' && item.subject === current.id
          && sameRecipient(item.recipient, destination) && ['sent', 'uncertain'].includes(item.status));
        if (previous && (job.evidence.every(item => previous.evidence.includes(item))
          || job.sourceHashes.length && job.sourceHashes.every(item => previous.sourceHashes?.includes(item)))) job.researchOutcome = 'unchanged';
      }
      if (!job.researchOutcome) return job;
      finish(state, job, 'skipped', checkedAt);
      return null;
    });
  }

  function watchCurrent(state, job, at) {
    const record = state.watches?.[job.subject];
    return record?.matchedAt && !record.stoppedAt && job.watchCutoff > at
      && sameRecipient(record.recipient, job.recipient) && sameRecipient(state.settings.destination, job.recipient);
  }

  function watchDue(state, record, at) {
    if (!record || record.stoppedAt || record.expiresAt <= at || record.checkUntil > at
      || !matchesWorkflowDestination(record.recipient, state.settings.destination) || !available(record.recipient)) return null;
    if (!record.matchedAt) return record.nextAt <= at ? record.nextAt : null;
    const job = state.deliveries[watchDeliveryKey(record.id)];
    return job?.status === 'retry' && job.retryAt <= at && watchCurrent(state, job, at) ? job.retryAt : null;
  }

  async function claimWatch(at) {
    const snapshot = await store.read();
    const staleRetries = Object.values(snapshot.deliveries).filter(job =>
      job.kind === 'watch' && job.status === 'retry' && !watchCurrent(snapshot, job, at));
    const selected = Object.values(snapshot.watches ?? {}).map(record => ({ id: record.id, due: watchDue(snapshot, record, at) }))
      .filter(item => item.due).sort((left, right) => left.due.localeCompare(right.due))[0];
    if (!selected && !staleRetries.length) return null;
    const check = await store.change(state => {
      const checkedAt = now();
      for (const { key } of staleRetries) {
        const job = state.deliveries[key];
        if (job?.status === 'retry' && !watchCurrent(state, job, checkedAt)) finish(state, job, 'skipped', checkedAt);
      }
      if (!selected) return null;
      const record = state.watches?.[selected.id];
      if (watchDue(state, record, checkedAt) !== selected.due) return null;
      record.checkUntil = plusSeconds(checkedAt, watchCheckLease);
      record.lastCheck = { at: checkedAt, outcome: 'checking' };
      if (!record.matchedAt) record.nextAt = plusSeconds(checkedAt, watchInterval);
      return record;
    });
    if (!check) return null;
    const observation = await Promise.resolve().then(() => research.checkWatch(check)).catch(() => null);
    return store.change(state => {
      const at = now();
      const record = state.watches?.[check.id];
      if (record?.checkUntil !== check.checkUntil) return null;
      delete record.checkUntil;
      const key = watchDeliveryKey(record.id);
      const retry = state.deliveries[key];
      if (record.stoppedAt || record.expiresAt <= at || !sameRecipient(record.recipient, state.settings.destination)
        || (record.matchedAt && (retry?.status !== 'retry' || !watchCurrent(state, retry, at)))) {
        record.lastCheck.outcome = 'inactive';
        return null;
      }
      const fresh = observation && at < check.checkUntil && observation.checkedAt >= check.lastCheck.at
        && observation.checkedAt <= at && observation.freshUntil > at;
      record.lastCheck = { at: fresh ? observation.checkedAt : at,
        outcome: !fresh ? 'unavailable or stale' : !observation.value ? 'listing unverified'
          : observation.value.matched ? 'matched' : 'condition not met' };
      if (!fresh || !observation.value?.matched) {
        if (retry) finish(state, retry, 'skipped', at);
        return null;
      }
      const text = watchAlert(record, observation);
      const job = retry ?? stamp(record.recipient, key, 'watch', record.id, text, at);
      job.watchFreshUntil = observation.freshUntil;
      if (retry) {
        job.text = text;
        job.status = 'sending';
        job.attempts++;
        delete job.retryAt;
      } else {
        record.matchedAt = at;
        job.watchCutoff = [plusSeconds(at, watchRetryWindow), record.expiresAt].sort()[0];
        state.deliveries[key] = job;
      }
      return job;
    });
  }

  async function deliver(job) {
    const connection = job.emailLink ? await gmail.connection().catch(() => null) : null;
    const calendarConnection = job.eventLink ? await resolveCalendar(calendar).then(source => source.connection()).catch(() => null) : null;
    const snapshot = await store.read();
    const record = job.kind === 'reminder' && snapshot.reminders.find(item => item.id === job.subject);
    const calendarCurrent = !job.eventLink || (calendarConnection === job.eventLink.connection
      && calendarRevision(snapshot.settings) === (job.calendarRevision ?? null));
    const reminderCurrent = job.kind !== 'reminder' || (record && record.updatedAt === job.createdAt
      && record.status === (record.repeat ? 'pending' : 'fired')
      && (!job.reminderSchedule || sameLink(job.reminderSchedule, reminderSchedule(record)))
      && (!reminderCutoff(record) || reminderCutoff(record) > now())
      && (!record.checklist || checklistNeedsReminder(snapshot, record.checklist))
      && (!record.task || snapshot.tasks.some(task => task.id === record.task && task.status === 'pending'))
      && (!job.adminLink || sameLink(job.adminLink, record.adminLink) && job.adminLink.cutoff > now())
      && (!job.eventLink || sameLink(job.eventLink, record.eventLink) && job.eventLink.startsAt > now()));
    const emailCurrent = !job.emailLink || connection === job.emailLink.connection && emailAlertCurrent(snapshot, job, now());
    if (snapshot.deliveries[job.key]?.status !== 'sending' || !reminderCurrent || !emailCurrent || !calendarCurrent
      || !sameRecipient(snapshot.settings.destination, job.recipient)
      || (job.kind === 'briefing' && !briefingCurrent(snapshot, job, now()))
      || (job.kind === 'research' && !researchCurrent(snapshot, job, now()))
      || (job.kind === 'watch' && (!watchCurrent(snapshot, job, now()) || job.watchFreshUntil <= now()))) {
      await store.change(state => {
        const current = state.deliveries[job.key];
        if (current?.status !== 'sending') return;
        const reminder = state.reminders.find(item => item.id === job.subject);
        if (!calendarCurrent && reminder?.status === 'fired' && reminder.updatedAt === job.createdAt && sameLink(job.eventLink, reminder.eventLink)) {
          // No submission was made. Keep the same occurrence pending for its approved connection.
          if (job.attempts === 1) {
            reminder.status = 'pending';
            delete state.deliveries[job.key];
          } else {
            current.status = 'retry';
            current.attempts--;
          }
          return;
        }
        finish(state, current, 'skipped', now());
      });
      return;
    }
    let error;
    try { await send[job.recipient.channel].send(job.adminLink ? reminderText(record) : job.text); }
    catch (failure) { error = failure; }
    const at = now();
    await store.change(state => {
      const current = state.deliveries[job.key];
      if (current?.status !== 'sending') return;
      if (error instanceof RejectedDelivery && error.retrySeconds && job.attempts < 3) {
        const retryAt = plusSeconds(at, Math.min(3600, Math.max(10, error.retrySeconds)));
        if (job.kind === 'watch' && !watchCurrent(state, job, retryAt)) {
          finish(state, current, watchCurrent(state, job, at) ? 'failed' : 'skipped', at);
          return;
        }
        if (job.briefingKind === 'weekly') {
          if (!briefingScheduleMatches(state.settings, job) || !sameRecipient(state.settings.destination, job.recipient)) {
            finish(state, current, 'skipped', at);
            return;
          }
          if (!briefingCurrent(state, job, retryAt)) {
            current.briefingOutcome = 'expired';
            finish(state, current, 'failed', at);
            return;
          }
        }
        current.status = 'retry';
        current.retryAt = retryAt;
      } else {
        finish(state, current, !error ? 'sent' : error instanceof RejectedDelivery ? 'failed' : 'uncertain', at);
      }
    });
  }

  return {
    recover,
    async tickResearch() {
      if (!research || researching) return;
      researching = true;
      try {
        const job = await claimResearch(now());
        if (job) await deliver(job);
        const watch = await claimWatch(now());
        if (watch) await deliver(watch);
      } finally {
        researching = false;
      }
    },
    async tick() {
      if (ticking) return;
      ticking = true;
      try {
        const verifiedPreparation = await refreshPreparation(now());
        const at = now();
        for (let count = 0; count < 5; count++) {
          const job = await claimReminder(at, verifiedPreparation);
          if (!job) break;
          await deliver(job);
        }
        for (const kind of briefingKinds) {
          const briefing = await claimBriefing(kind, now());
          if (briefing) await deliver(briefing);
        }
        for (const job of await claimEmail(now())) await deliver(job);
      } finally {
        ticking = false;
      }
    }
  };
}
