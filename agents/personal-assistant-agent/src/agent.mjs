import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { administrationAction, administrationContext, administrationReads } from './administration.mjs';
import { isDailyPlanRequest, makeAgenda, makeBriefing, makeDailyPlan, setBriefingSchedule, showBriefingSchedules } from './briefing.mjs';
import { CalendarError } from './calendar.mjs';
import { calendarRevision, calendarSelection, resolveCalendar } from './calendar-selection.mjs';
import {
  applyCalendarWrite, calendarGated, calendarReads, prepareCalendar, prepareLink, prepDue, prepTitle, previewCalendarRetry,
  queueCalendarWrites, readCalendar
} from './calendar-scheduling.mjs';
import { checklistContext, checklistFocus, checklistNeedsReminder, checklistRecords, checklistSections, formatParentChecklists, importLegacyPreparation, setChecklistFocus } from './checklist-data.mjs';
import { applyChecklistApproval, ChecklistChoice, checklistForReminder, checklistRemoval, revertRecentChange, runChecklistActions, runRoutineChange, significantChecklistRemoval } from './checklists.mjs';
import { applyCoordination, coordinationApproval, formatCoordinationSchedule, formatCoordinationStatus, inspectCoordination,
  parseCoordinationRequest, previewCoordination, readCoordinationSchedule, saveCoordinationHandoff } from './coordination.mjs';
import { checkCoordinationConflicts } from './coordination-conflicts.mjs';
import { claimDelegation, delegationApproval, delegationConnection, inspectDelegation, parseDelegationRequest,
  prepareDelegation, refreshDelegation, submitDelegation } from './delegation.mjs';
import { applyEmailSend, emailGated, emailReadOnly, performEmail, prepareEmail } from './email-assistant.mjs';
import { GmailError } from './gmail.mjs';
import { listLocalEvents, readLocalCalendar, travelCalendarSection, writeLocalCalendar } from './local-calendar.mjs';
import { validatePlan, validateRoute } from './model.mjs';
import { actionTarget, activityRecords, containsSensitive, localAction, matchRecords, RecordChoice, relevantContext, resolveRecord, savePreparationReminder, terms, visibleTasks } from './records.mjs';
import { applyResearch, listResearch, previewResearch, researchContext, researchGated, researchReads, researchSpec } from './research.mjs';
import { applyWeeklyWorkflow, dismissRoutine, inspectWeeklyReviewPreference, inspectWeeklyWorkflow, isWeeklyBriefingSuggestionRequest,
  isWeeklyReviewPreferenceRequest, isWeeklyWorkflowChange, previewWeeklyWorkflow, recordWeeklyBriefingRequest,
  recordWeeklyReviewFeedback, reviewRoutines, suggestWeeklyBriefingChange } from './routines.mjs';
import { addHistory } from './storage.mjs';
import { localTime, TIMEZONE, windowFor } from './time.mjs';
import { candidateTripsForItinerary, previewTravelRequest, recordTravelApproval, travelAction, travelContext, travelReads, travelResearch, travelTrips } from './travel.mjs';
import { itineraryTimingCorrection, resolveItinerary, resolveRequestedItinerary, travelItemTitle } from './travel-items.mjs';
import { applyWatch, listWatches, previewWatch, watchGated, watchList } from './watches.mjs';

const root = new URL('../', import.meta.url);
const policyFile = fileURLToPath(new URL('AGENT.md', root));
const LOCAL = Object.freeze({ channel: 'local', ownerId: 'owner' });
const travelApproval = 'travel.request';
const localGated = new Set(['note.delete', 'delivery.here']);
const gated = new Set([...calendarGated, ...emailGated, ...researchGated, ...watchGated,
  travelApproval, ...localGated]);
const reading = new Set(['identity.show', 'task.list', 'note.search', 'reminder.list', 'briefing.show', 'briefing.settings',
  'briefing.plan', 'briefing.agenda', 'routine.workflow_status', ...administrationReads, ...researchReads, ...travelReads]);
export const digest = text => createHash('sha256').update(text).digest('hex');
const expires = (at, minutes) => new Date(Date.parse(at) + minutes * 60_000).toISOString();
const originKey = origin => origin.channel + ':' + origin.ownerId;
const approvalReply = (code, descriptions) => 'Please approve the following within 10 minutes\n'
  + descriptions.map(description => '- ' + description).join('\n') + '\nReply with confirm ' + code + ' or decline ' + code + '.';
const checklistAction = action => action.op.startsWith('checklist.') || ['record.delete', 'task.restore'].includes(action.op);
const routineFields = { task: ['tasks', 'reminders'], note: ['notes'], reminder: ['reminders'], travel: ['trips', 'tasks', 'checklists', 'reminders'] };
const referenceGroups = state => ({ task: visibleTasks(state), note: state.notes, reminder: state.reminders, trip: travelTrips(state),
  itinerary: travelTrips(state).flatMap(trip => trip.items), calendar: state.localEvents ?? [] });

function setRecordFocus(state, scope, kind, id, at) {
  const expiresAt = expires(at, 30);
  const turn = state.conversations[scope] ??= { refs: [], clarification: null, expiresAt };
  (turn.focus ??= {})[kind] = { id, expiresAt };
}

function focusedRecord(state, scope, kind, at) {
  const focus = state.conversations[scope]?.focus?.[kind];
  return focus?.expiresAt > at ? focus.id : null;
}

function modelFocus(state, scope, at) {
  const recordsByKind = referenceGroups(state);
  const external = state.conversations[scope]?.focus?.externalCalendar;
  if (external?.expiresAt > at) recordsByKind.externalCalendar = [external];
  return Object.fromEntries(Object.entries(recordsByKind).flatMap(([kind, records]) => {
    const current = focusedRecord(state, scope, kind, at);
    const record = records.find(entry => entry.id === current || kind === 'calendar' && current?.startsWith(entry.id + '@'));
    return record && !containsSensitive(record.title) ? [[kind, { id: record.id, title: record.title, due: record.due,
      start: record.start, end: record.end, nextAt: record.nextAt, status: record.status }]] : [];
  }));
}

const implicitReference = value => !value?.trim() || /^(?:it|that|this)(?: (?:task|reminder|trip|activity|event|note))?$/iu.test(value.trim());
const sensitiveValue = value => typeof value === 'string' ? containsSensitive(value)
  : value && typeof value === 'object' && Object.values(value).some(sensitiveValue);

function mutationTargets(state, actions, scope, at) {
  const focus = checklistFocus(state, scope, at);
  return actions.map(action => {
    const kind = action.op.split('.')[0];
    if (checklistAction(action)) {
      return [action.op, action.parent ?? focus?.parent ?? null,
        action.checklist ?? action.target ?? focus?.id ?? null];
    }
    const target = implicitReference(action.id) ? focusedRecord(state, scope, kind === 'travel' ? 'trip' : kind, at) : action.id;
    return [action.op, Object.hasOwn(action, 'id') ? target : null, action.parent ?? null, action.task ?? null,
      action.item ?? null, action.local ?? null];
  });
}

function scopeKey(origin) {
  if (origin.channel === 'local' && origin.ownerId === LOCAL.ownerId) return originKey(origin);
  if (origin.channel === 'telegram' && /^[1-9]\d{0,19}$/.test(origin.ownerId)) return originKey(origin);
  if (origin.channel === 'whatsapp' && /^user:[\w.-]{1,150}$/.test(origin.ownerId)) return originKey(origin);
  throw new Error('Invalid assistant conversation.');
}

function safeMessage(error) {
  return error instanceof CalendarError || error instanceof GmailError ? error.message : 'The action could not be verified. Check assistant status before retrying.';
}

function applyLocalApproval(state, { action, revision }, origin, at) {
  if (action.op === 'delivery.here') {
    state.settings.destination = { ...origin };
    addHistory(state, at, action.op, origin.channel);
    return 'Scheduled notifications will use this private ' + origin.channel + ' conversation.';
  }
  const record = actionTarget(state, action);
  if (digest(JSON.stringify(record)) !== revision) return 'That record changed after the preview. Review it and ask again.';
  return localAction(state, action, at);
}

export function createAgent({ store, provider, calendar, gmail, research, coordinationAdapter, clock = () => new Date() }) {
  const now = () => clock().toISOString();
  const adapterConfigured = typeof coordinationAdapter?.readSchedule === 'function';
  const delegation = delegationConnection(coordinationAdapter);
  const useLocalCalendar = (action, state) => action.op === 'calendar.travel_policy' || action.op !== 'calendar.retry'
    && action.op.startsWith('calendar.') && (action.local || !calendar || calendarSelection(state.settings) === 'none');

  async function saveConnectedReminder(item, scope, { turnId, expiresAt } = {}) {
    const selected = await resolveCalendar(calendar);
    const event = await selected.get(item.link.id, item.link.connection);
    const link = prepareLink(event, item.link.connection, item.link.leadMinutes);
    if (JSON.stringify(link) !== JSON.stringify(item.link)) return 'The event changed while I was checking it. Ask again using its current time.';
    return store.change(state => {
      const current = now();
      if (turnId && state.calendarTurns?.[scope] !== turnId) return 'A newer request replaced this reminder.';
      if (calendarRevision(state.settings) !== (item.calendarRevision ?? null)) return 'The selected calendar changed. Ask again for the current calendar.';
      if (expiresAt && current >= expiresAt || prepDue(link) <= current) return 'The requested reminder time has passed.';
      return runRoutineChange(state, scope, current, ['reminders'], 'reminder', () =>
        savePreparationReminder(state, link, prepDue(link), prepTitle(link), current, id => setRecordFocus(state, scope, 'reminder', id, current)));
    });
  }

  async function prepare(action, origin, at, turn, request) {
    if (watchGated.has(action.op)) return previewWatch(await store.read(), action, request, at, research, now);
    if (isWeeklyWorkflowChange(action)) return previewWeeklyWorkflow(await store.read(), action, request, at);
    if (action.op === travelApproval) {
      const state = await store.read();
      const preview = previewTravelRequest(state, action);
      const trip = travelTrips(state).find(record => record.id === preview.action.id);
      return { ...preview, travelRevision: digest(JSON.stringify(trip)) };
    }
    if (researchGated.has(action.op)) {
      return { ...previewResearch(await store.read(), action, request, at), researchTurn: turn };
    }
    if (emailGated.has(action.op)) {
      const email = await prepareEmail({ store, gmail, provider, action, at, origin: originKey(origin) });
      if (email.reply) return email;
      if (email.emailSend) return { ...email, emailTurn: turn };
      const { operation, connection, description, source } = email;
      const marker = { connection, turn };
      if (operation.op === 'task.create') return { action, operation, emailCapture: marker, description };
      const calendarPreview = await prepareCalendar(calendar, operation, at);
      if (calendarPreview.reply) return calendarPreview;
      return { action, ...calendarPreview, emailCapture: marker, description: calendarPreview.description + '\n' + source };
    }
    if (action.op === 'calendar.retry') return { action, ...previewCalendarRetry(await store.read(), action.id, originKey(origin)) };
    if (calendarGated.has(action.op)) {
      const state = await store.read();
      const focus = state.conversations[originKey(origin)]?.focus?.externalCalendar;
      if (implicitReference(action.id) && focus?.expiresAt > at && !action.search_start && !action.search_end) {
        action = { ...action, id: focus.id };
      }
      const prepared = await prepareCalendar(calendar, action, at);
      if (prepared.write && action.parent != null) prepared.write.parent = action.parent.toLowerCase() === 'standalone' ? null
        : resolveRecord(activityRecords(state), action.parent, { field: 'parent' }).id;
      return { action, ...prepared };
    }
    if (action.op === 'delivery.here') {
      if (origin.channel === 'local') return { reply: 'Choose the private Telegram or WhatsApp conversation where you want notifications.' };
      return { action, description: 'Send future scheduled notifications to this private ' + origin.channel + ' conversation.' };
    }
    const record = actionTarget(await store.read(), action);
    return {
      action: { ...action, id: record.id },
      revision: digest(JSON.stringify(record)),
      description: (action.op === 'note.delete' ? 'Delete ' : 'Cancel ') + record.title + ' [' + record.id + '].'
    };
  }

  async function applyConfirmed(item, origin, expiresAt) {
    const at = now();
    const { action } = item;
    if (localGated.has(action.op)) return item.localResult;
    if (delegationApproval(action.op)) return submitDelegation({ store, connection: delegation, claim: item.delegationClaim, now, expiresAt });
    if (coordinationApproval(action.op)) return item.coordinationResult;
    if (watchGated.has(action.op)) return item.watchResult;
    if (isWeeklyWorkflowChange(action)) return item.weeklyWorkflowResult;
    if (action.op === travelApproval) return item.travelApproved
      ? 'Recorded your approval locally. No booking, cancellation, or payment was performed. Use the provider directly.'
      : 'This travel preview is out of date. Review the trip and ask for a fresh approval.';
    if (researchGated.has(action.op)) {
      return store.change(state => {
        if (state.researchTurns?.[originKey(origin)] !== item.researchTurn || now() >= expiresAt) {
          return 'This research approval is no longer current. Ask for a fresh preview.';
        }
        return applyResearch(state, item, now());
      });
    }
    if (item.emailSend) return applyEmailSend({ store, gmail, item, origin: originKey(origin), expiresAt, now });
    if (item.emailCapture) {
      const scope = originKey(origin);
      if (await gmail.connection() !== item.emailCapture.connection) return 'The Gmail connection changed. Review the source again.';
      const accepted = await store.change(state => {
        if (now() >= expiresAt || state.emailTurns?.[scope] !== item.emailCapture.turn) return null;
        if (item.operation) return localAction(state, item.operation, now());
        if (calendarRevision(state.settings) !== (item.calendarRevision ?? null)) return null;
        queueCalendarWrites(state, [item], scope, now());
        return true;
      });
      if (!accepted) return 'This email capture approval is no longer current. Ask for a fresh preview.';
      if (typeof accepted === 'string') return accepted;
    }
    if (item.retryKey) {
      return applyCalendarWrite({ calendar, store, key: item.retryKey, origin: originKey(origin), expiresAt, now,
        selectionRevision: item.calendarRevision ?? null });
    }
    if (action.op === 'calendar.prepare_reminder') {
      return saveConnectedReminder(item, originKey(origin), { expiresAt });
    }
    return 'This Calendar approval needs a fresh preview. Please ask again.';
  }

  async function confirm(command, origin, scope, publish) {
    const [, word, code] = command;
    const pending = await store.change(state => {
      const at = now();
      // A confirmation command is also an intervening turn for any preview still being prepared.
      delete state.calendarTurns?.[scope];
      if (state.conversations[scope]) delete state.conversations[scope].checklistChoice;
      const item = state.confirmations[scope];
      if (!item || item.expiresAt <= at || item.code !== code.toLowerCase()) {
        delete state.confirmations[scope];
        if (item?.items.some(proposal => emailGated.has(proposal.action.op))) delete state.emailTurns?.[scope];
        return null;
      }
      delete state.confirmations[scope];
      if (word.toLowerCase() === 'confirm') {
        if (item.items.some(({ action }) => !coordinationApproval(action.op) && !delegationApproval(action.op))) {
          queueCalendarWrites(state, item.items.filter(proposal => !proposal.emailCapture), scope, at);
        }
        for (const proposal of item.items) {
          if (proposal.checklistPreview) {
            proposal.checklistResult = applyChecklistApproval(state, proposal.checklistPreview, scope, at);
          } else if (localGated.has(proposal.action.op)) {
            try { proposal.localResult = applyLocalApproval(state, proposal, origin, at); }
            catch (error) { proposal.localResult = safeMessage(error); }
          } else if (delegationApproval(proposal.action.op)) {
            proposal.delegationClaim = origin.channel === 'local'
              ? claimDelegation(state, proposal, delegation, now(), item.expiresAt)
              : { reply: 'Use local chat to approve Interview Preparation delegation.' };
          } else if (coordinationApproval(proposal.action.op)) {
            proposal.coordinationResult = origin.channel === 'local'
              ? applyCoordination(state, proposal, now(), item.expiresAt, adapterConfigured)
              : 'Interview Preparation schedule access is managed in local chat.';
          } else if (watchGated.has(proposal.action.op)) {
            const approvedAt = now();
            proposal.watchResult = approvedAt < item.expiresAt ? applyWatch(state, proposal, approvedAt)
              : 'This watch approval expired. Ask for a fresh preview.';
          } else if (isWeeklyWorkflowChange(proposal.action)) {
            proposal.weeklyWorkflowResult = applyWeeklyWorkflow(state, proposal.weeklyWorkflow, now(), item.expiresAt);
          } else if (proposal.action.op === travelApproval) {
            const trip = travelTrips(state).find(record => record.id === proposal.action.id);
            proposal.travelApproved = Boolean(now() < item.expiresAt && trip && digest(JSON.stringify(trip)) === proposal.travelRevision);
            if (proposal.travelApproved) recordTravelApproval(state, trip, proposal.action, now());
          } else addHistory(state, at, proposal.action.op, proposal.action.id ?? null, 'approved');
        }
      }
      return item;
    });
    if (!pending) return 'There is no matching active confirmation in this conversation.';
    if (word.toLowerCase() === 'decline') return pending.items.some(({ action }) => delegationApproval(action.op))
      ? 'Declined. The Interview Preparation request remains a local draft.' : 'Declined. The proposed actions were discarded.';
    const replies = [];
    for (const item of pending.items) {
      try {
        if (item.checklistResult) {
          publish(item.checklistResult);
          replies.push(item.checklistResult.text);
        } else replies.push(await applyConfirmed(item, origin, pending.expiresAt));
      }
      catch (error) {
        replies.push(safeMessage(error) + (item.retryKey ? '\nCalendar action reference ' + item.retryKey + '.' : ''));
      }
    }
    return replies.join('\n\n');
  }

  async function claimMutation(request, actions, origin, scope, at) {
    if (origin.channel === 'local') return true;
    return store.change(state => {
      const key = digest(JSON.stringify([request.normalize('NFKC').toLowerCase().replace(/\s+/g, ' '),
        mutationTargets(state, actions, scope, at)]));
      for (const [entry, previous] of Object.entries(state.recentMutations)) {
        if (previous.expiresAt <= at) delete state.recentMutations[entry];
      }
      const previous = state.recentMutations[key];
      if (previous && previous.channel !== origin.channel) return false;
      state.recentMutations[key] = { channel: origin.channel, expiresAt: expires(at, 1) };
      return true;
    });
  }

  async function perform(action, { at, origin, scope, request, standaloneBriefing, turnId, selectedChoice = false }) {
    if (action.op === watchList) return listWatches(await store.read(), at);
    if (action.op === 'research.list') return listResearch(await store.read());
    if (action.op === 'research.run') return (await research.run(researchSpec(action, request), at)).content;
    if (action.op === 'travel.research') return travelResearch(research, action, request, at);
    if (action.op.startsWith('travel.')) {
      if (action.op === 'travel.list' || action.op === 'travel.decisions') return travelAction(await store.read(), action, at);
      return store.change(state => {
        let correction;
        if (action.op === 'travel.correct') {
          correction = state.checklistUndo?.[scope];
          const previous = correction?.correction;
          if (!previous || correction.expiresAt <= at) return 'Which change should I correct? Tell me what to change and where.';
          const trip = resolveRecord(travelTrips(state), action.id ?? previous.trip, { question: 'Which trip?' });
          const alternatives = { ...trip, items: trip.items.filter(item => item.id !== previous.item) };
          const target = { item: action.item ?? '', kind: previous.kind };
          const item = selectedChoice ? resolveItinerary(alternatives, target) : resolveRequestedItinerary(alternatives, target, request);
          action = itineraryTimingCorrection(correction, trip, item);
        }
        if (Object.hasOwn(action, 'id') && implicitReference(action.id)) {
          const focus = checklistFocus(state, scope, at);
          const trips = travelTrips(state);
          const current = trips.find(trip => trip.id === focus?.parent || trip.items.some(item => item.id === focus?.parent));
          const eligible = ['travel.show', 'travel.update'].includes(action.op) ? trips : trips.filter(trip => trip.status === 'active');
          const candidates = candidateTripsForItinerary(eligible, action);
          const previous = current?.id ?? (!focus ? focusedRecord(state, scope, 'trip', at) : null);
          action = { ...action, id: resolveRecord(candidates.length ? candidates : eligible, null, { recent: previous, question: 'Which trip?' }).id };
        }
        if ((action.op === 'travel.item' && action.item != null && !correction || action.op === 'travel.reminder') && !selectedChoice) {
          const trip = resolveRecord(travelTrips(state), action.id);
          const recent = focusedRecord(state, scope, 'itinerary', at);
          const destination = resolveRequestedItinerary(trip, action, request, recent);
          action = { ...action, item: destination.id };
        }
        let edited;
        const run = () => {
          if (correction) revertRecentChange(state, scope, at, correction.id);
          const result = travelAction(state, action, at, (parent, item, kind, reminder) => {
            if (state.calendarTurns?.[scope] !== turnId) return;
            const existingTrip = focusedRecord(state, scope, 'trip', at);
            if (existingTrip !== parent || action.op === 'travel.show') {
              const focus = state.conversations[scope]?.focus;
              if (focus) delete focus.itinerary;
            }
            setRecordFocus(state, scope, 'trip', parent, at);
            if (item) {
              setRecordFocus(state, scope, 'itinerary', item, at);
              if (action.op === 'travel.item' && action.item != null) edited = { trip: parent, item, kind, action };
            }
            if (reminder) setRecordFocus(state, scope, 'reminder', reminder, at);
            const activity = kind === 'activity' ? item : parent;
            if (checklistFocus(state, scope, at)?.parent !== activity) setChecklistFocus(state, scope, activity, null, at);
          }, focusedRecord(state, scope, 'itinerary', at));
          return correction ? 'Corrected the earlier change.\n\n' + result : result;
        };
        return reading.has(action.op) ? run() : runRoutineChange(state, scope, at, routineFields.travel, 'trip', run, () => edited);
      });
    }
    if (action.op.startsWith('admin.')) {
      if (action.op === 'admin.list') return administrationAction(await store.read(), action, at);
      return store.change(state => administrationAction(state, action, at, parent => {
        if (state.calendarTurns?.[scope] === turnId) setChecklistFocus(state, scope, parent, null, at);
      }));
    }
    if (action.op === 'task.show') {
      return store.change(state => {
        const tasks = visibleTasks(state);
        const task = resolveRecord(tasks, action.id, { recent: focusedRecord(state, scope, 'task', at) });
        setRecordFocus(state, scope, 'task', task.id, at);
        if (state.calendarTurns?.[scope] === turnId) setChecklistFocus(state, scope, task.id, null, at);
        const marker = task.status === 'completed' ? '✅ ' : task.status === 'pending' ? '⬜ ' : '◻️ ';
        const children = tasks.filter(record => record.parent === task.id)
          .map(record => (record.status === 'completed' ? '✅ ' : '⬜ ') + record.title + ' [' + record.id + ']');
        return [marker + task.title + ' [' + task.id + ']', task.description, task.due && 'Due ' + task.due.replace('T', ' '),
          children.length && 'Subtasks\n' + children.join('\n'), formatParentChecklists(state, task.id)].filter(Boolean).join('\n\n');
      });
    }
    if (action.op.startsWith('email.')) return performEmail({ store, gmail, provider, action, at, origin: scope });
    if (action.op === 'routine.review') return store.change(state => reviewRoutines(state, action.view, now()));
    if (action.op === 'routine.dismiss') return store.change(state => dismissRoutine(state, action.id, request));
    if (action.op === 'routine.preference_show') return inspectWeeklyReviewPreference(await store.read(), at);
    if (action.op === 'routine.preference_feedback') {
      return store.change(state => state.calendarTurns?.[scope] === turnId
        ? recordWeeklyReviewFeedback(state, action, request, now()) : 'A newer request replaced this preference update.');
    }
    if (action.op === 'routine.workflow_status') return inspectWeeklyWorkflow(await store.read(), at);
    if (action.op === 'briefing.show') {
      const briefing = await makeBriefing(await store.read(), calendar, gmail, at, action.kind);
      if (action.kind === 'weekly') {
        // A missed routine signal should never prevent returning a completed briefing.
        await store.change(state => recordWeeklyBriefingRequest(state, at, now())).catch(() => {});
      }
      if (action.kind === 'morning' && standaloneBriefing) {
        const suggestion = await store.change(state => reviewRoutines(state, 'new', now(), { proactive: true })).catch(() => '');
        if (suggestion) return briefing.content + '\n\n' + suggestion;
      }
      return briefing.content;
    }
    if (action.op === 'briefing.settings') return showBriefingSchedules((await store.read()).settings);
    if (action.op === 'briefing.plan') return makeDailyPlan({ store, calendar, coordinationAdapter,
      local: origin.channel === 'local', at, now, date: action.date });
    if (action.op === 'briefing.agenda') return makeAgenda({ state: await store.read(), calendar, action, at, scope });
    if (action.op === 'briefing.schedule') return store.change(state => setBriefingSchedule(state, action, at));
    if (action.op.startsWith('calendar.')) {
      const state = await store.read();
      if (useLocalCalendar(action, state)) {
        if (calendarReads.has(action.op)) return readLocalCalendar(state, action, at);
        return store.change(current => {
          if (!useLocalCalendar(action, current)) return 'The selected calendar changed. Review it and ask again.';
          const recent = focusedRecord(current, scope, 'calendar', at);
          return runRoutineChange(current, scope, at, ['localEvents', 'reminders'], 'calendar', () =>
            writeLocalCalendar(current, action, at, recent, (event, reminderId) => {
              setRecordFocus(current, scope, 'calendar', event.id, at);
              if (reminderId) setRecordFocus(current, scope, 'reminder', reminderId, at);
              if (action.op === 'calendar.create' || action.op === 'calendar.create_series') setChecklistFocus(current, scope, event.id, null, at);
            }));
        });
      }
      if (action.op === 'calendar.prepare_reminder') {
        const item = await prepare(action, origin, at, turnId, request);
        return item.reply ?? saveConnectedReminder(item, scope, { turnId });
      }
      if (calendarReads.has(action.op)) {
        const personal = listLocalEvents(state, windowFor(action.start, action.end));
        const travel = travelCalendarSection(state, action);
        const text = await readCalendar(calendar, action, at, personal);
        return [text, travel].filter(Boolean).join('\n\n');
      }
    }
    if (reading.has(action.op)) return localAction(await store.read(), action, at);
    return store.change(state => {
      const kind = action.op.split('.')[0];
      const focused = focusedRecord(state, scope, kind, at);
      if (Object.hasOwn(action, 'id') && implicitReference(action.id) && focused) action = { ...action, id: focused };
      if (action.op === 'reminder.create' && action.checklist) {
        const list = checklistForReminder(state, action, scope, at);
        if (!checklistNeedsReminder(state, list.id)) return '“' + list.title + '” is already complete.';
        action = { ...action, checklist: list.id, parent: list.parent };
      }
      const run = () => localAction(state, action, at, record => {
        if (state.calendarTurns?.[scope] !== turnId) return;
        setRecordFocus(state, scope, kind, record, at);
        if (kind !== 'task') return;
        const task = state.tasks.find(task => task.id === record);
        const parent = task?.parent ?? task?.preparation?.trip ?? task?.preparation?.obligation ?? record;
        if (checklistFocus(state, scope, at)?.parent !== parent) setChecklistFocus(state, scope, parent, null, at);
      });
      return routineFields[kind] ? runRoutineChange(state, scope, at, routineFields[kind], kind, run) : run();
    });
  }

  async function beginProtectedTurn(scope, turn) {
    return store.change(state => {
      importLegacyPreparation(state);
      if (turn === null) {
        // A runtime-only read still interrupts immediate approvals and in-flight previews.
        delete state.calendarTurns?.[scope];
        delete state.emailTurns?.[scope];
        delete state.researchTurns?.[scope];
        if (state.conversations[scope]) delete state.conversations[scope].checklistChoice;
      } else {
        state.calendarTurns ??= {};
        state.calendarTurns[scope] = turn;
        if (gmail) {
          state.emailTurns ??= {};
          state.emailTurns[scope] = turn;
        }
        if (research) {
          state.researchTurns ??= {};
          state.researchTurns[scope] = turn;
        }
      }
      const pending = state.confirmations[scope]?.items[0];
      if (pending) {
        delete state.confirmations[scope];
        if (delegationApproval(pending.action.op)) return 'Interview Preparation delegation';
        if (coordinationApproval(pending.action.op)) return 'Interview Preparation access';
        if (watchGated.has(pending.action.op)) return 'watch';
        if (isWeeklyWorkflowChange(pending.action)) return 'workflow';
        if (pending.action.op === travelApproval) return 'travel';
        if (researchGated.has(pending.action.op)) return 'research';
        if (emailGated.has(pending.action.op)) return 'email';
        return calendarGated.has(pending.action.op) ? 'Calendar' : 'action';
      }
      return null;
    });
  }

  async function rememberTurn(scope, turnId, request, plan, text, at, skills) {
    const refs = [...new Set(text.match(/\b(?:task|note|rem|adm|trip)-[a-f0-9]{16}\b/g) ?? [])].slice(0, 6);
    const clarification = skills.length && !skills.includes('administration') && !skills.includes('research')
      && !skills.includes('routine') && (!skills.includes('travel') || !/@|https?:|\b\d{6,}\b/u.test(request))
      && !plan.actions.length && /\?(?:\s|$)/u.test(text)
      ? { request: request.slice(0, 800), question: text.slice(0, 300) } : null;
    await store.change(state => {
      if (state.calendarTurns?.[scope] !== turnId) return;
      for (const [key, turn] of Object.entries(state.conversations)) {
        if (turn.expiresAt <= at && !(turn.checklist?.expiresAt > at) && !(turn.checklistChoice?.expiresAt > at)
          && !Object.values(turn.focus ?? {}).some(focus => focus.expiresAt > at)) delete state.conversations[key];
      }
      if (refs.length || clarification) {
        state.conversations[scope] = { ...state.conversations[scope], refs, clarification, expiresAt: expires(at, 15) };
      } else if (state.conversations[scope]?.clarification) {
        state.conversations[scope].clarification = null;
      }
    });
  }

  async function askChoice(scope, turnId, error, actions, index, path) {
    const saved = await store.change(state => {
      if (state.calendarTurns?.[scope] !== turnId) return false;
      const expiresAt = expires(now(), 10);
      const turn = state.conversations[scope] ??= { refs: [], expiresAt };
      turn.checklistChoice = { actions, index, field: error.field, choices: error.choices, expiresAt, path };
      return true;
    });
    return saved ? error.message : 'A newer request replaced this choice.';
  }

  async function performChecklists(actions, scope, turnId, request, publish, options = {}) {
    try {
      const result = await store.change(state => {
        if (state.calendarTurns?.[scope] !== turnId) return { text: 'A newer request replaced this checklist action.' };
        const at = now();
        if (actions.some(checklistRemoval)) {
          const preview = runChecklistActions(structuredClone(state), actions, scope, at, { preview: true });
          if (!preview.changes.length) return { text: preview.text };
          if (significantChecklistRemoval(preview)) {
            if (actions.some(action => !checklistRemoval(action))) {
              return { text: 'Request the bulk removal separately so you can review its scope.' };
            }
            const code = randomBytes(4).toString('hex');
            state.confirmations[scope] = { code, items: [{ action: actions[0], checklistPreview: preview }], expiresAt: expires(at, 10) };
            return { text: approvalReply(code, [preview.text.replaceAll('🗑 Removed ', 'Remove ')
              .replace(/\nRestore or undo available\./gu, '')]) };
          }
        }
        const updated = runChecklistActions(state, actions, scope, at, options);
        if (state.conversations[scope]) {
          state.conversations[scope].clarification = null;
          delete state.conversations[scope].checklistChoice;
        }
        return updated;
      });
      publish(result);
      return result.text;
    } catch (error) {
      if (error instanceof ChecklistChoice) return askChoice(scope, turnId, error, actions, error.index, 'checklist');
      if (error.code || /assistant state is unreadable|assistant already holds/i.test(error.message)) return safeMessage(error);
      if (error.message.includes('?')) await rememberTurn(scope, turnId, request, { actions: [] }, error.message, now(), ['checklists']);
      return error.message;
    }
  }

  async function performDelegation(action, origin, scope, turnId) {
    if (origin.channel !== 'local') return 'Use local chat for Interview Preparation delegation.';
    if (action.op === 'delegation.inspect') return inspectDelegation(await store.read(), action.id, delegation);
    if (action.op === 'delegation.refresh') return refreshDelegation({ store, id: action.id, connection: delegation, now });
    const code = randomBytes(4).toString('hex');
    return store.change(state => {
      if (state.calendarTurns?.[scope] !== turnId) return 'A newer request replaced this delegation preview. Ask for a fresh preview.';
      const proposal = prepareDelegation(state, action, delegation, now());
      if (proposal.reply) return proposal.reply;
      state.confirmations[scope] = { code, items: [proposal], expiresAt: expires(now(), 10) };
      return approvalReply(code, [proposal.description]);
    });
  }

  async function performCoordination(action, origin, scope, turnId) {
    if (origin.channel !== 'local') return 'Use local chat to manage or view Interview Preparation schedule access and agent connections.';
    if (action.op === 'coordination.conflicts') {
      return checkCoordinationConflicts({ store, calendar, adapter: coordinationAdapter, now, date: action.date });
    }
    if (action.op === 'coordination.status') return formatCoordinationStatus(inspectCoordination(await store.read(), now(),
      { adapterConfigured, delegationConfigured: Boolean(delegation) }));
    if (action.op === 'coordination.read') {
      return formatCoordinationSchedule(await readCoordinationSchedule({ store, adapter: coordinationAdapter, now, date: action.date }));
    }
    if (action.op === 'coordination.handoff') {
      return store.change(state => state.calendarTurns?.[scope] === turnId
        ? saveCoordinationHandoff(state, action.payload, now(), action.exact) : 'A newer request replaced this handoff.');
    }
    const proposal = previewCoordination(await store.read(), action, adapterConfigured);
    if (proposal.reply) return proposal.reply;
    const code = randomBytes(4).toString('hex');
    const accepted = await store.change(state => {
      if (state.calendarTurns?.[scope] !== turnId) return false;
      state.confirmations[scope] = { code, items: [proposal], expiresAt: expires(now(), 10) };
      return true;
    });
    return accepted ? approvalReply(code, [proposal.description]) : 'A newer request replaced this preview. Ask for a fresh preview.';
  }

  const interpret = async (message, origin, scope, turnId, publish) => {
    if (typeof message !== 'string' || !message.trim() || message.length > 4000) {
      await beginProtectedTurn(scope, turnId);
      return 'Send a text request of up to 4,000 characters.';
    }
    const request = message.trim();
    const coordination = parseCoordinationRequest(request);
    const delegationAction = parseDelegationRequest(request);
    if (!coordination && !delegationAction && containsSensitive(request)) {
      await beginProtectedTurn(scope, turnId);
      return 'Keep passwords, tokens and sensitive identification numbers out of the conversation.';
    }
    const at = now();
    if (isWeeklyBriefingSuggestionRequest(request)) {
      await beginProtectedTurn(scope, null);
      if (origin.channel !== 'local') return 'Use local chat to review weekly briefing suggestions.';
      return suggestWeeklyBriefingChange(await store.read(), now());
    }
    if (isDailyPlanRequest(request)) {
      await beginProtectedTurn(scope, null);
      return makeDailyPlan({ store, calendar, coordinationAdapter, local: origin.channel === 'local', at, now });
    }
    const interrupted = await beginProtectedTurn(scope, coordination?.op === 'coordination.conflicts' ? null : turnId);
    if (delegationAction) return performDelegation(delegationAction, origin, scope, turnId);
    if (coordination) return performCoordination(coordination, origin, scope, turnId);
    const snapshot = await store.read();
    const choice = snapshot.conversations[scope]?.checklistChoice;
    if (choice) {
      if (choice.expiresAt > at && /^\d+$/.test(request) && !choice.choices[Number(request) - 1]) {
        return 'Choose a number from 1 to ' + choice.choices.length + '.';
      }
      const cleared = await store.change(state => {
        if (state.calendarTurns?.[scope] !== turnId) return false;
        delete state.conversations[scope]?.checklistChoice;
        return true;
      });
      if (!cleared) return 'A newer request replaced this checklist choice.';
      const label = request.toLowerCase().replace(/[.!?]+$/u, '');
      const named = choice.choices.filter(option => option.label.toLowerCase() === label || option.id === label
        || option.label.toLowerCase().split(/\s+[·→]\s+/u).includes(label));
      const selected = choice.expiresAt > at && (/^[1-8]$/.test(request) ? choice.choices[Number(request) - 1]
        : named.length === 1 ? named[0] : null);
      if (selected) {
        const actions = choice.actions;
        const [field, itemIndex] = choice.field;
        if (itemIndex === undefined) actions[choice.index][field] = selected.id;
        else actions[choice.index][field][itemIndex] = selected.id;
        if (choice.path === 'local' || choice.path === 'gated') {
          const action = actions[choice.index];
          try {
            if (choice.path === 'local') return await perform(action, { at: now(), origin, scope, request, turnId, selectedChoice: field === 'item' });
            const proposal = await prepare(action, origin, at, turnId, request);
            if (proposal.reply) return proposal.reply;
            const code = randomBytes(4).toString('hex');
            const saved = await store.change(state => {
              if (state.calendarTurns?.[scope] !== turnId || (proposal.calendarRevision ?? null) !== calendarRevision(state.settings)) return false;
              state.confirmations[scope] = { code, items: [proposal], expiresAt: expires(now(), 10) };
              return true;
            });
            return saved ? approvalReply(code, [proposal.description]) : 'A newer request replaced this preview.';
          }
          catch (error) {
            if (error instanceof RecordChoice || error instanceof ChecklistChoice) return askChoice(scope, turnId, error, actions, choice.index, choice.path);
            return error.code || /assistant state is unreadable|assistant already holds/i.test(error.message) ? safeMessage(error) : error.message;
          }
        }
        return performChecklists(actions, scope, turnId, request, publish);
      }
    }
    if (/^(?:confirm|approve|yes|decline)$/i.test(request)) {
      if (interrupted) return 'Ask for a fresh ' + interrupted + ' preview, then use its exact confirmation code in your next message.';
      if (snapshot.confirmations[scope]) return 'Use the exact confirmation or decline code shown in the proposal.';
    }
    const scopedPreference = isWeeklyReviewPreferenceRequest(request);
    const saved = scopedPreference ? null : snapshot.conversations[scope];
    const previous = saved?.expiresAt > at ? saved : null;
    const refs = previous?.refs.length ? [...visibleTasks(snapshot), ...snapshot.notes, ...snapshot.reminders, ...(snapshot.obligations ?? []), ...travelTrips(snapshot)]
      .filter(record => previous.refs.includes(record.id) && !containsSensitive(record.title)).map(({ id, title }) => ({ id, title })) : [];
    const notification = !scopedPreference && Object.values(snapshot.deliveries).filter(job => job.kind === 'reminder' && job.status === 'sent'
      && job.finishedAt > expires(at, -30) && originKey(job.recipient) === scope)
      .sort((a, b) => b.finishedAt.localeCompare(a.finishedAt))[0];
    const requestInput = { ownerRequest: request, now: localTime(at), timezone: TIMEZONE };
    const input = { ...requestInput, previous: previous?.clarification ?? null, focus: modelFocus(snapshot, scope, at),
      recentRecords: refs, recentReminderId: notification?.subject ?? null,
      checklistContext: checklistContext(snapshot, scope, at, null) };
    const lastChange = snapshot.checklistUndo?.[scope];
    if (lastChange?.expiresAt > at && lastChange.correction) {
      const trip = travelTrips(snapshot).find(trip => trip.id === lastChange.correction.trip);
      const item = trip?.items.find(item => item.id === lastChange.correction.item);
      const title = item && travelItemTitle(trip, item);
      if (title && !containsSensitive(title)) input.recentTravelEdit = { kind: item.kind, title };
    }
    let plan;
    let skills;
    try {
      const route = validateRoute(await provider.route(input));
      const requestWords = new Set(terms(request));
      const section = checklistRecords(snapshot).filter(list => list.status === 'active').some(list => checklistSections(list).some(section => {
        const label = terms(section.title);
        return label.length && label.every(word => requestWords.has(word));
      }));
      const checklistEligible = route.skills.every(skill => ['checklists', 'tasks', 'reminders', 'travel', 'briefing'].includes(skill));
      skills = section && checklistEligible && !route.skills.includes('checklists') ? [...route.skills, 'checklists'] : route.skills;
      const guides = skills.map(skill => readFile(new URL('skills/' + skill + '/SKILL.md', root), 'utf8'));
      const instructions = (await Promise.all([readFile(policyFile, 'utf8'), ...guides])).join('\n\n');
      let planningInput = { ...requestInput, records: {} };
      if (!skills.includes('routine')) {
        const current = await store.read();
        const records = relevantContext(current, skills, route.query, notification?.subject);
        if (skills.includes('administration')) records.obligations = administrationContext(current, route.query);
        if (skills.includes('research')) records.researchSchedules = researchContext(current);
        if (skills.includes('travel')) records.trips = travelContext(current, route.query, focusedRecord(current, scope, 'trip', at));
        if (skills.some(skill => ['tasks', 'reminders', 'memory', 'calendar'].includes(skill)) && route.query) {
          records.activities = matchRecords(activityRecords(current), route.query, 8).filter(record => !containsSensitive(record.title))
            .map(({ id, title, parent }) => ({ id, title, parent }));
        }
        planningInput = { ...input, records };
        if (skills.includes('checklists') || skills.includes('tasks')) planningInput.checklistContext = checklistContext(current, scope, at, route.query, request);
      }
      plan = validatePlan(await provider.plan(skills, instructions, planningInput), skills);
      if (sensitiveValue(plan)) {
        throw new Error('Sensitive content was returned by the interpreter.');
      }
    } catch {
      return 'I could not interpret that request. Please retry or check the Codex login and connection.';
    }
    if (!plan.actions.length) {
      const fallback = skills.includes('checklists') ? 'Which checklist or checklist action should I use?' : 'Could you tell me what you’d like me to do?';
      const reply = skills.includes('checklists') && !plan.message?.trim().endsWith('?') ? fallback : plan.message?.trim() || fallback;
      await rememberTurn(scope, turnId, request, plan, reply, at, skills);
      return reply;
    }

    if (plan.actions.every(checklistAction)) return performChecklists(plan.actions, scope, turnId, request, publish);

    const emailProposal = plan.actions.some(action => emailGated.has(action.op));
    if (emailProposal && plan.actions.length !== 1) return 'Request one Gmail send or email capture at a time so it can be reviewed separately.';
    const researchAction = plan.actions.some(action => action.op.startsWith('research.'));
    if (researchAction && !research) return 'Public research is unavailable in this session.';
    if (researchAction && plan.actions.length !== 1) return 'Request one research operation at a time.';
    const researchProposal = plan.actions.some(action => researchGated.has(action.op));
    const watchProposal = plan.actions.some(action => watchGated.has(action.op));
    const routineAction = plan.actions.some(action => action.op.startsWith('routine.'));
    const workflowProposal = plan.actions.some(isWeeklyWorkflowChange);
    if (skills.includes('routine') && (!(routineAction || workflowProposal) || plan.actions.length !== 1)) {
      return 'Request one routine suggestion or workflow operation at a time.';
    }
    if (workflowProposal && plan.actions.length !== 1) return 'Request one workflow change at a time so it can be reviewed separately.';
    const travelResearchAction = plan.actions.some(action => action.op === 'travel.research');
    const travelProposal = plan.actions.some(action => action.op === travelApproval);
    if ((travelResearchAction || travelProposal) && plan.actions.length !== 1) return 'Request travel research or a provider action review separately.';
    if (travelResearchAction && !research) return 'Public travel research is unavailable in this session.';
    // Routine claims and confirmed workflow changes are already serialized under the store lock.
    const mayChange = !routineAction && !workflowProposal && !watchProposal && plan.actions.some(action => !checklistAction(action) &&
      action.op !== watchList && !reading.has(action.op) && !emailReadOnly(action)
      && action.op !== 'calendar.retry' && !calendarReads.has(action.op));
    if (mayChange && !await claimMutation(request, plan.actions, origin, scope, at)) {
      return 'I recently received the same request in your other private channel. Check that conversation for its outcome.';
    }
    const needsApproval = action => gated.has(action.op) && action.op !== 'calendar.prepare_reminder' && !useLocalCalendar(action, snapshot);
    const protectedProposal = workflowProposal || plan.actions.some(needsApproval);
    const standaloneBriefing = plan.actions.length === 1 && skills.length === 1 && skills[0] === 'briefing';
    const prepared = [];
    const replies = [];
    for (let index = 0; index < plan.actions.length; index++) {
      const action = plan.actions[index];
      try {
        if (checklistAction(action)) {
          const batch = [action];
          while (index + 1 < plan.actions.length && checklistAction(plan.actions[index + 1])) batch.push(plan.actions[++index]);
          replies.push(await performChecklists(batch, scope, turnId, request, publish));
          continue;
        }
        if (!needsApproval(action) && !isWeeklyWorkflowChange(action)) {
          replies.push(await perform(action, { at: now(), origin, scope, request, standaloneBriefing, turnId }));
          continue;
        }
        const result = await prepare(action, origin, now(), turnId, request);
        if (result.reply) replies.push(result.reply);
        else prepared.push(result);
      } catch (error) {
        if ((error instanceof RecordChoice || error instanceof ChecklistChoice) && (!needsApproval(action) || action.op.startsWith('calendar.'))) {
          replies.push(await askChoice(scope, turnId, error, [action], 0, needsApproval(action) ? 'gated' : 'local'));
          break;
        } else if (error instanceof CalendarError || error instanceof GmailError) {
          replies.push(error.message);
        } else if (['ENOENT', 'EACCES', 'EPERM', 'ENOSPC', 'EIO', 'EROFS'].includes(error.code)
          || /assistant state is unreadable|assistant already holds/i.test(error.message)) {
          replies.push(safeMessage(error));
        } else {
          replies.push(error.message || safeMessage(error));
        }
        break;
      }
    }
    if (prepared.length || protectedProposal) {
      const code = randomBytes(4).toString('hex');
      const accepted = await store.change(state => {
        if (emailProposal && state.emailTurns?.[scope] !== turnId) return false;
        if (researchProposal && state.researchTurns?.[scope] !== turnId) return false;
        if (protectedProposal) {
          if (state.calendarTurns?.[scope] !== turnId) return false;
        }
        if (prepared.some(item => item.calendarRevision !== undefined && item.calendarRevision !== calendarRevision(state.settings))) return false;
        if (!prepared.length) return true;
        for (const [key, pending] of Object.entries(state.confirmations)) if (pending.expiresAt <= at) delete state.confirmations[key];
        state.confirmations[scope] = { code, items: prepared, expiresAt: expires(now(), 10) };
        return true;
      });
      if (accepted && prepared.length) {
        replies.push(approvalReply(code, prepared.map(item => item.description)));
      } else if (!accepted && prepared.length) {
        replies.push('A newer request replaced this preview. Please ask again to review the proposed changes.');
      }
    }
    const text = [...new Set(replies)].join('\n\n');
    if (routineAction || researchAction || travelResearchAction || travelProposal || plan.actions.some(action => action.op.startsWith('email.'))) return text;
    try {
      await rememberTurn(scope, turnId, request, plan, text, at, skills);
      return text;
    } catch {
      return text + '\n\nThe conversation reference could not be saved.';
    }
  };

  return {
    async reply(message, origin = LOCAL, publish = () => {}) {
      const scope = scopeKey(origin);
      const command = typeof message === 'string' && message.length <= 4000
        && /^(confirm|decline)\s+([a-f0-9]{8})$/i.exec(message.trim());
      if (command) return confirm(command, origin, scope, publish);
      const turnId = randomBytes(12).toString('hex');
      try {
        return await interpret(message, origin, scope, turnId, publish);
      } finally {
        await store.change(state => {
          if (state.calendarTurns?.[scope] === turnId) delete state.calendarTurns[scope];
        }).catch(() => {});
      }
    },
    async checklistButton(command, origin, publish) {
      if (origin.channel !== 'telegram') throw new Error('Checklist buttons are available in private Telegram.');
      const scope = scopeKey(origin);
      const turnId = randomBytes(12).toString('hex');
      const button = /^(view):(list-[a-f0-9]{16})$|^(undo):(undo-[a-f0-9]{16})$/.exec(command);
      if (!button) throw new Error('This checklist button is unavailable.');
      try {
        await beginProtectedTurn(scope, turnId);
        const action = button[1] ? { op: 'checklist.show', checklist: button[2], parent: null } : { op: 'checklist.undo' };
        return await performChecklists([action], scope, turnId, '', publish, { expectedUndo: button[4] });
      } finally {
        await store.change(state => {
          if (state.calendarTurns?.[scope] === turnId) delete state.calendarTurns[scope];
        }).catch(() => {});
      }
    }
  };
}
