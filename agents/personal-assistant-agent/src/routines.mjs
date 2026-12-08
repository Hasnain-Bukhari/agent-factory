import { randomUUID } from 'node:crypto';
import { briefingOccurrenceKey, briefingSchedules, briefingWeekdays, editBriefingSchedules, scheduleLabel, validBriefingTime } from './briefing.mjs';
import { addHistory, finishDelivery } from './storage.mjs';
import { dateKey, displayTime, instant, shiftDay } from './time.mjs';

const windowDays = 28;
const minDates = 3;
const preferenceId = 'preference-weekly-review';
const dayLabel = weekday => weekday[0].toUpperCase() + weekday.slice(1);
const normalizeRequest = request => request.toLowerCase().replace(/\s+/g, ' ').replace(/[.!]$/, '');

function preferenceFeedbackCommand(command) {
  const confirmation = /^confirm ([a-z]+) as my weekly review day$/.exec(command);
  if (confirmation) return { feedback: 'confirm', weekday: confirmation[1] };
  const correction = /^my preferred weekly review day is ([a-z]+)$/.exec(command);
  if (correction) return { feedback: 'correct', weekday: correction[1] };
  return command === 'decline weekly review suggestions' ? { feedback: 'decline', weekday: null } : null;
}

export function isWeeklyReviewPreferenceRequest(request) {
  const command = normalizeRequest(request);
  return Boolean(preferenceFeedbackCommand(command)) || /^(?:what is|show|inspect) my (?:preferred )?weekly review day\??$/.test(command);
}

export function isWeeklyBriefingSuggestionRequest(request) {
  return /^(?:please )?show (?:me )?(?:my )?weekly briefing suggestions?\??$/.test(normalizeRequest(request));
}

export function suggestWeeklyBriefingChange(state, at) {
  const none = 'No weekly briefing suggestion.';
  const weekly = briefingSchedules(state.settings).weekly;
  const preference = state.weeklyReviewPreference;
  if (!weekly || (weekly.status ?? 'active') !== 'active' || !briefingWeekdays.includes(weekly.weekday)
    || !validBriefingTime.test(weekly.time)) return none;
  if (preference?.status !== 'confirmed' || preference.feedback?.kind !== 'correct'
    || !briefingWeekdays.includes(preference.weekday) || preference.weekday === weekly.weekday) return none;

  const feedbackAt = Date.parse(preference.feedback.at);
  if (!Number.isFinite(feedbackAt) || feedbackAt > Date.parse(at)) return none;
  const feedbackDay = dateKey(feedbackAt);
  if (feedbackDay < shiftDay(dateKey(at), 1 - windowDays)) return none;

  const weekday = dayLabel(preference.weekday);
  return `Your weekly briefing is scheduled for ${scheduleLabel(weekly)}. You set ${weekday} as your preferred review day on ${feedbackDay} (Bangkok date).\n`
    + `Consider moving the briefing to ${weekday} at ${weekly.time}. To request an approval preview, say “Change my weekly workflow to ${weekday} at ${weekly.time}”.`;
}

export function recordWeeklyBriefingRequest(state, requestedAt, now) {
  const today = dateKey(now);
  const start = shiftDay(today, 1 - windowDays);
  state.routineActivity = [...new Set([...(state.routineActivity ?? []), dateKey(requestedAt)])]
    .filter(date => typeof date === 'string' && date >= start && date <= today)
    .sort();
}

function weeklyBriefingPattern(state, now) {
  const activity = new Set(state.routineActivity ?? []);
  const datesByWeekday = briefingWeekdays.map(() => []);
  const today = dateKey(now);
  for (let daysAgo = 0; daysAgo < windowDays; daysAgo++) {
    const date = shiftDay(today, -daysAgo);
    if (activity.has(date)) datesByWeekday[new Date(date).getUTCDay()].unshift(date);
  }
  const ranked = datesByWeekday.map((dates, index) => ({ dates, weekday: briefingWeekdays[index] }))
    .sort((left, right) => right.dates.length - left.dates.length);
  const [first, second] = ranked;
  if (first.dates.length < minDates || first.dates.length === second.dates.length) return null;
  return { ...first, id: 'routine-' + first.weekday };
}

function discoverablePattern(state, now) {
  const preference = state.weeklyReviewPreference;
  if (preference?.status === 'declined') return null;
  const pattern = weeklyBriefingPattern(state, now);
  return preference?.status === 'confirmed' && preference.weekday !== pattern?.weekday ? null : pattern;
}

function observedDates({ dates }) {
  return `Observed activity · You requested a weekly briefing on ${dates.join(', ')} (Bangkok dates).`;
}

export function reviewRoutines(state, view, now, { proactive = false } = {}) {
  const weekly = briefingSchedules(state.settings).weekly;
  if (weekly && weekly.status !== 'stopped') return proactive ? '' : 'No routine suggestions. Your weekly briefing is already scheduled.';
  const preference = state.weeklyReviewPreference;
  if (proactive && (preference || Object.keys(state.routineSuggestions ?? {}).length)) return '';
  if (view === 'new' && preference?.status === 'confirmed') return 'No new routine suggestions. Your weekly review preference is confirmed.';
  const pattern = discoverablePattern(state, now);
  const status = pattern && state.routineSuggestions?.[pattern.id];
  if (!pattern || (view === 'shown' ? status !== 'shown' : status)) {
    if (proactive) return '';
    if (view === 'shown') return 'No previously shown routine suggestion currently matches your recent activity.';
    if (preference?.status === 'declined') return 'No new routine suggestions. You declined weekly review suggestions.';
    if (pattern) return 'No new routine suggestions.';
    return 'No new routine suggestions. A weekly briefing suggestion needs one weekday with the most requests and at least three separate dates in the past four weeks.';
  }
  if (view === 'new') {
    state.routineSuggestions ??= {};
    state.routineSuggestions[pattern.id] = 'shown';
  }
  const previousActivity = preference?.activity;
  const canConfirm = preference?.status !== 'confirmed';
  if (canConfirm && (previousActivity?.id !== pattern.id || previousActivity.dates.join() !== pattern.dates.join())) {
    state.weeklyReviewPreference = { status: 'suggested', activity: { ...pattern, shownAt: now } };
  }
  const weekday = dayLabel(pattern.weekday);
  if (proactive) {
    return observedDates(pattern) + '\n'
      + `Suggestion [${pattern.id}] · Consider a ${weekday} weekly review. Say “Confirm ${weekday} as my weekly review day”`
      + ' or “Show previously shown routine suggestions” for setup options.';
  }
  return observedDates(pattern) + '\n'
    + `Possible routine · ${weekday} may be a useful day for your weekly review.\n`
    + `Suggestion [${pattern.id}] · Consider a weekly briefing on ${weekday} at a Bangkok time you choose.\n`
    + `To preview it, say “Set up ${pattern.id} at 9:30 AM,” with your chosen Bangkok time. To dismiss it, say “Dismiss ${pattern.id}.”`
    + (canConfirm ? `\nTo save the preference, say “Confirm ${weekday} as my weekly review day.”` : '');
}

export function dismissRoutine(state, id, request) {
  if (normalizeRequest(request) !== 'dismiss ' + id) {
    return 'To dismiss a suggestion, say “Dismiss” followed by its exact routine reference.';
  }
  const suggestions = state.routineSuggestions ?? {};
  if (suggestions[id] === 'dismissed') return 'Routine suggestion ' + id + ' is already dismissed.';
  if (suggestions[id] !== 'shown') return 'I couldn’t find that previously shown routine suggestion.';
  suggestions[id] = 'dismissed';
  return 'Dismissed routine suggestion ' + id + '.';
}

export function inspectWeeklyReviewPreference(state, at) {
  const preference = state.weeklyReviewPreference;
  const label = `Weekly review day [${preferenceId}]`;
  if (!preference) return label + ' · No preference recorded.';
  const { activity, feedback, status, weekday } = preference;
  if (status === 'confirmed') {
    const source = feedback.kind === 'confirm' ? 'confirmed by you' : 'set by you';
    return `${label} · ${dayLabel(weekday)} (${source} on ${dateKey(feedback.at)}, Bangkok).`
      + (activity ? '\nEarlier suggestion · ' + dayLabel(activity.weekday) + '.\n' + observedDates(activity) : '');
  }
  if (status === 'declined') {
    return `${label} · You declined suggestions for this preference on ${dateKey(feedback.at)} (Bangkok).`
      + (activity ? '\nEarlier suggestion · ' + dayLabel(activity.weekday) + '.\n' + observedDates(activity) : '');
  }
  const availability = state.routineSuggestions?.[activity.id] === 'dismissed' ? 'Dismissed suggestion'
    : discoverablePattern(state, at)?.id === activity.id ? 'Inferred suggestion' : 'Earlier inference · Activity no longer supports this suggestion';
  return `${label} · ${availability} · ${dayLabel(activity.weekday)}.\n` + observedDates(activity);
}

export function recordWeeklyReviewFeedback(state, { feedback, weekday }, request, at) {
  const preference = state.weeklyReviewPreference;
  const activity = preference?.activity;
  const expected = preferenceFeedbackCommand(normalizeRequest(request));
  if (!expected || expected.feedback !== feedback || expected.weekday !== weekday) {
    return 'Say “Confirm Monday as my weekly review day,” “My preferred weekly review day is Thursday,” or “Decline weekly review suggestions.” Use the weekday you mean.';
  }
  if (feedback === 'decline') {
    if (preference?.status === 'confirmed') return 'Your weekly review day is already confirmed. You can change it by stating your preferred day.';
    if (preference?.status === 'declined') return 'Weekly review suggestions are already declined.';
  } else {
    if (preference?.status === 'confirmed' && preference.weekday === weekday) return `${dayLabel(weekday)} is already your confirmed weekly review day.`;
    if (feedback === 'confirm' && (preference?.status !== 'suggested' || weekday !== activity.weekday
      || state.routineSuggestions?.[activity.id] !== 'shown' || discoverablePattern(state, at)?.id !== activity.id)) {
      return 'That weekday has no current suggestion to confirm. To set a day, say “My preferred weekly review day is Thursday,” using the day you prefer.';
    }
  }
  const status = feedback === 'decline' ? 'declined' : 'confirmed';
  state.weeklyReviewPreference = { status, ...(activity && { activity }), weekday, feedback: { kind: feedback, at } };
  addHistory(state, at, 'routine.preference_feedback', preferenceId, feedback);
  return status === 'declined' ? 'Declined weekly review suggestions.' : `Saved ${dayLabel(weekday)} as your preferred weekly review day.`;
}

export const weeklyWorkflowId = 'workflow-weekly-briefing';

export function isWeeklyWorkflowChange(action) {
  return action.op === 'routine.workflow_update' || action.op === 'briefing.schedule' && action.kind === 'weekly';
}

export function matchesWorkflowDestination(expected, configured) {
  return Boolean(expected && configured && expected.channel === configured.channel && expected.ownerId === configured.ownerId);
}

function confirmedWeeklyReviewDay(state) {
  const preference = state.weeklyReviewPreference;
  return preference?.status === 'confirmed' ? preference.weekday : null;
}

function nextSlot(state, { time, weekday }, at) {
  const date = dateKey(at);
  const days = (briefingWeekdays.indexOf(weekday) - new Date(date).getUTCDay() + 7) % 7;
  let day = shiftDay(date, days);
  if (instant(day + 'T' + time) < at) day = shiftDay(day, 7);
  while (Object.hasOwn(state.deliveries, briefingOccurrenceKey('weekly', day))) day = shiftDay(day, 7);
  return instant(day + 'T' + time);
}

export function previewWeeklyWorkflow(state, action, request, at) {
  const current = briefingSchedules(state.settings).weekly;
  const status = current && (current.status ?? 'active');
  const existing = current && status !== 'stopped';
  const change = action.op === 'briefing.schedule'
    ? action.time === null ? 'stop' : existing ? 'change' : 'start'
    : action.change;
  const { time, weekday, suggestion = null } = action;
  if (change === 'start' ? existing : !existing || change === 'resume' && status !== 'paused' || change === 'pause' && status === 'paused') {
    return { reply: 'The weekly briefing workflow is ' + (status ?? 'off') + '. Ask to inspect it before making a change.' };
  }
  const editsTiming = change === 'start' || change === 'change';
  if ((!editsTiming && (time !== null || weekday !== null)) || suggestion !== null && change !== 'start') {
    return { reply: 'Request one workflow change at a time.' };
  }
  const pattern = suggestion && discoverablePattern(state, at);
  if (suggestion && (pattern?.id !== suggestion || state.routineSuggestions?.[suggestion] !== 'shown'
    || !request.toLowerCase().split(/[^a-z0-9-]+/).includes(suggestion) || weekday && weekday !== pattern.weekday)) {
    return { reply: 'That suggestion is no longer available for this schedule. Review your routine suggestions or choose a weekday explicitly.' };
  }
  const usesDefaultWeekday = change === 'start' && weekday === null && !suggestion;
  const preferredDay = usesDefaultWeekday ? confirmedWeeklyReviewDay(state) : null;
  const proposed = {
    status: change === 'stop' ? 'stopped' : change === 'pause' || change === 'change' && status === 'paused' ? 'paused' : 'active',
    time: editsTiming ? time ?? current?.time : current.time,
    weekday: (editsTiming ? weekday ?? pattern?.weekday ?? preferredDay : null) ?? current?.weekday ?? 'monday',
    revision: randomUUID()
  };
  if ((change === 'start' && time === null) || !validBriefingTime.test(proposed.time)) {
    return { reply: 'Choose a valid weekly briefing time in Bangkok (HH:mm).' };
  }
  if (proposed.status === 'active') {
    proposed.recipient = state.settings.destination;
    if (!proposed.recipient) return { reply: 'Set your private scheduled notification destination before approving this workflow.' };
    proposed.firstAt = nextSlot(state, proposed, at);
  }
  if (change === 'change' && current.status && current.time === proposed.time && current.weekday === proposed.weekday
    && (status === 'paused' || matchesWorkflowDestination(current.recipient, proposed.recipient))) {
    return { reply: 'The weekly workflow already uses that schedule and destination.' };
  }
  const description = `${change[0].toUpperCase() + change.slice(1)} weekly briefing [${weeklyWorkflowId}] · ${scheduleLabel(proposed)}.`
    + (preferredDay ? ' This uses your preferred weekly review day.' : '')
    + (change === 'change' ? ` Current schedule · ${scheduleLabel(current)}.` : '')
    + (proposed.recipient ? ` Review deadlines, renewals and overdue work in your configured private ${proposed.recipient.channel} conversation.`
      + ` First eligible occurrence · ${displayTime(proposed.firstAt)} Bangkok time.`
      : ` Scheduled delivery will be ${proposed.status === 'stopped' ? 'stopped' : 'paused'}.`);
  return { action, description, weeklyWorkflow: { previous: JSON.stringify(current ?? null), proposed, suggestion, usesDefaultWeekday } };
}

export function applyWeeklyWorkflow(state, { previous, proposed, suggestion, usesDefaultWeekday }, at, expiresAt) {
  const current = briefingSchedules(state.settings).weekly;
  if (at >= expiresAt || JSON.stringify(current ?? null) !== previous
    || (usesDefaultWeekday && (confirmedWeeklyReviewDay(state) ?? current?.weekday ?? 'monday') !== proposed.weekday)
    || suggestion && (state.routineSuggestions?.[suggestion] !== 'shown' || discoverablePattern(state, at)?.id !== suggestion)
    || proposed.status === 'active' && (proposed.firstAt < at || !matchesWorkflowDestination(proposed.recipient, state.settings.destination)
      || Object.hasOwn(state.deliveries, briefingOccurrenceKey('weekly', dateKey(proposed.firstAt))))) {
    return 'This workflow preview is out of date. Ask for a fresh preview.';
  }
  editBriefingSchedules(state.settings).weekly = proposed;
  for (const job of Object.values(state.deliveries)) {
    if (job.kind === 'briefing' && job.briefingKind === 'weekly' && job.status === 'retry') finishDelivery(state, job, 'skipped', at);
  }
  addHistory(state, at, 'routine.workflow_update', weeklyWorkflowId, proposed.status);
  return `Weekly briefing workflow [${weeklyWorkflowId}] · ${proposed.status} · ${scheduleLabel(proposed)}.`;
}

const occurrenceStatus = {
  sending: 'delivery in progress', sent: 'sent', retry: 'provider rejected delivery, retry scheduled',
  failed: 'provider rejected delivery, retries ended', uncertain: 'delivery could not be verified, automatic resend suppressed'
};
const skipReason = {
  empty: 'no items to report', unchanged: 'unchanged since the previous occurrence', inactive: 'schedule or destination no longer matches',
  expired: 'retry window closed'
};

export function inspectWeeklyWorkflow(state, at) {
  const schedule = briefingSchedules(state.settings).weekly;
  if (!schedule) return 'Weekly briefing workflow · off.';
  const status = schedule.status ?? 'active';
  const lines = [`Weekly briefing workflow [${weeklyWorkflowId}] · ${status} · ${scheduleLabel(schedule)}.`];
  if (status === 'active') {
    const destination = state.settings.destination;
    if (!destination || schedule.status === 'active' && !matchesWorkflowDestination(schedule.recipient, destination)) {
      lines.push('Delivery suspended. Set a private destination and approve a workflow change to use it.');
    } else {
      lines.push(`Destination · configured private ${destination.channel} conversation.`);
      const next = nextSlot(state, schedule, at);
      lines.push(`Next scheduled time · ${displayTime(next)} Bangkok time.`);
    }
  }
  for (const job of Object.values(state.deliveries).filter(job => job.kind === 'briefing' && job.briefingKind === 'weekly')
    .sort((a, b) => b.subject.localeCompare(a.subject)).slice(0, 5)) {
    const reason = job.status === 'skipped' ? 'skipped, ' + (skipReason[job.briefingOutcome] ?? 'delivery suppressed')
      : job.briefingOutcome === 'expired' ? 'provider rejected delivery, retry window closed' : occurrenceStatus[job.status];
    const attempts = ['empty', 'unchanged'].includes(job.briefingOutcome) ? ''
      : ` · ${job.attempts} ${job.attempts === 1 ? 'attempt' : 'attempts'}`;
    lines.push(`${job.subject} · ${reason}${attempts}`
      + (job.status === 'retry' ? ` · next retry ${displayTime(job.retryAt)} Bangkok time` : '') + '.');
  }
  return lines.join('\n');
}
