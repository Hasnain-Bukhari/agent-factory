import { createHash, randomUUID } from 'node:crypto';
import {
  expectedContact, GmailError, gmailId, gmailLink, incoming, latestMail, mailText, replyReceived, replyTarget, threadId
} from './gmail.mjs';
import { validateMailAnalysis } from './model.mjs';
import { containsSensitive, localAction } from './records.mjs';
import { addHistory } from './storage.mjs';
import { dateKey, displayTime, instant, TIMEZONE } from './time.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const idFor = prefix => prefix + '-' + randomUUID().replaceAll('-', '').slice(0, 20);
const codePattern = prefix => new RegExp('^' + prefix + '-[a-f0-9]{20}$');
const ref = id => 'gmail:' + id;
const day = 86_400_000;
const alertLookback = 24 * 3600;
const recentQuery = 'newer_than:30d';
const importantQuery = 'in:inbox {is:important is:starred}';
const unansweredQuery = 'in:inbox';
const flags = message => message?.labels ?? [];
const isImportant = message => flags(message).some(label => ['IMPORTANT', 'STARRED'].includes(label));
const inboxIncoming = message => incoming(message) && flags(message).includes('INBOX');
const threadHeading = thread => 'Gmail thread [' + ref(thread.id) + '] · ' + gmailLink(thread.id);
const messageRef = message => '[message:' + message.id + ']';
const safeReceived = value => mailText(value, 150) || '(sender unavailable)';
const availableText = message => message.body || message.snippet;
const clockLine = value => value.replace('T', ' ');
const targetKey = target => digest([target.from.toLowerCase(), target.thread, target.message]);
const mailUnavailable = () => new GmailError('Gmail is not connected.', { disconnected: true });

export const emailGated = new Set(['email.send', 'email.capture']);
const readOnly = new Set(['email.search', 'email.view', 'email.read', 'email.summarize', 'email.propose', 'email.drafts',
  'email.verify', 'email.tracked', 'email.briefing']);
export const emailReadOnly = action => readOnly.has(action.op)
  || action.op === 'email.alerts' && action.important === null && action.followups === null;

function needGmail(gmail) {
  if (!gmail) throw mailUnavailable();
  return gmail;
}

function threadLine(thread) {
  const message = latestMail(thread);
  return '- ' + message.subject + ' · ' + safeReceived(message.from) + ' · ' + displayTime(message.at)
    + ' Bangkok [' + ref(thread.id) + '] ' + gmailLink(thread.id);
}

async function searchView(gmail, mode, connection, query) {
  const important = mode === 'important' || mode === 'important_unanswered';
  const result = await gmail.search(query ?? (important ? importantQuery : unansweredQuery) + ' ' + recentQuery, connection);
  const selected = result.threads.filter(thread => {
    const message = latestMail(thread);
    if (!message) return false;
    if (important) return inboxIncoming(message) && isImportant(message);
    if (mode === 'unanswered') return inboxIncoming(message);
    return true;
  });
  return { ...result, threads: selected };
}

const emailViews = { important: 'Important inbox mail', unanswered: 'Inbox threads with no later sent reply',
  important_unanswered: 'Important inbox threads with no later sent reply' };

const searchLimit = 'Checked up to 8 Gmail search matches.';
const partialSearch = 'Some results were outside the read limit or unavailable.';
function searchText(title, result) {
  const empty = result.partial ? 'No matching threads could be verified in this search.' : 'No matching threads in this search.';
  return [title, result.threads.length ? result.threads.map(threadLine).join('\n') : empty,
    searchLimit, result.partial ? partialSearch : null].filter(Boolean).join('\n');
}

function mailInput(thread, at) {
  const messages = thread.messages.map(message => ({
    id: message.id, dateBangkok: displayTime(message.at), from: message.from, subject: message.subject,
    outgoing: flags(message).includes('SENT'), excerpt: availableText(message)
  }));
  return { now: displayTime(at), timezone: TIMEZONE, messages };
}

async function analyze(provider, purpose, thread, at, options = {}) {
  try {
    return validateMailAnalysis(purpose, await provider.analyzeMail(purpose, { ...mailInput(thread, at), ...options }));
  } catch {
    throw new GmailError('The email interpreter could not produce a verified result. Retry or read the thread directly.');
  }
}

function sourceFor(thread, value) {
  const message = thread.messages.find(item => item.id === value.message_id);
  const quote = mailText(value.quote, 240, true);
  if (!message || quote.length < 6 || quote !== value.quote || !availableText(message)?.includes(quote)) return null;
  return { id: message.id, quote };
}

function cited(source) {
  return messageRef(source) + ' “' + source.quote.replace(/\s+/g, ' ') + '”';
}

function safeProposal(thread, candidate) {
  const source = sourceFor(thread, candidate);
  const title = mailText(candidate.title, 200);
  if (!source || !title || title !== candidate.title || containsSensitive(title)) return null;
  const { kind, start, end } = candidate;
  try {
    if (kind === 'task') {
      if (end !== null) return null;
      if (start !== null) instant(start, true);
    } else if (!start || !end || instant(end) <= instant(start)) return null;
  } catch { return null; }
  return { source, kind, title, start, end };
}

const proposalLabel = ({ kind, title, start, end }) => title + (kind === 'task'
  ? (start ? ' · due ' + clockLine(start) + ' (Bangkok)' : ' · task')
  : ' · ' + clockLine(start) + ' to ' + clockLine(end) + ' (Bangkok, no guests)');

async function readContents(gmail, id, connection) {
  return gmail.getThread(threadId(id), connection, { content: true });
}

async function inspect(gmail, provider, action, connection, at) {
  const thread = await readContents(gmail, action.id, connection);
  const limitation = thread.partial ? '\nSome messages were omitted or only available as snippets.' : '';
  if (!thread.messages.length) return threadHeading(thread) + '\nNo readable messages in this thread.';
  if (action.op === 'email.read') {
    return threadHeading(thread) + limitation + '\n\n' + thread.messages.map(message =>
      messageRef(message) + ' · ' + displayTime(message.at) + ' Bangkok · ' + safeReceived(message.from) + '\n'
        + message.subject + '\n' + (availableText(message) || '(text unavailable)').split('\n').map(line => '  ' + line).join('\n')).join('\n\n');
  }
  if (action.op === 'email.summarize') {
    const { points } = await analyze(provider, 'summary', thread, at);
    const checked = points.flatMap(point => {
      const source = sourceFor(thread, point);
      const text = mailText(point.text, 260);
      return source && text ? ['- ' + text + ' · ' + cited(source)] : [];
    });
    return threadHeading(thread) + '\nSummary of the available mail' + limitation + '\n'
      + (checked.join('\n') || 'No summary points had a verifiable excerpt.');
  }
  const { proposals } = await analyze(provider, 'proposals', thread, at);
  const checked = proposals.map(candidate => safeProposal(thread, candidate)).filter(Boolean);
  return threadHeading(thread) + '\nSuggested items for your review' + limitation + '\n'
    + (checked.map(proposal => '- ' + proposalLabel(proposal) + ' · ' + cited(proposal.source)).join('\n')
      || 'No task, deadline or appointment had a usable source.');
}

function getDraft(state, id, origin) {
  const item = codePattern('draft').test(id) && state.emailDrafts?.[id];
  if (!item || item.origin !== origin) throw new GmailError('Use a local draft reference from this conversation.');
  return item;
}

function getTrack(state, id) {
  const item = codePattern('reply').test(id) && state.emailTracks?.[id];
  if (!item || item.closedAt) throw new GmailError('Use an active expected-reply reference.');
  return item;
}

const draftText = draft => 'Local draft [' + draft.id + '] · [' + ref(draft.target.thread) + ']\nFrom: ' + draft.target.from
  + '\nTo: ' + draft.target.to + '\nSubject: ' + draft.target.subject + '\n\n' + draft.body.split('\n').map(line => '  ' + line).join('\n');

async function saveDraft({ store, gmail, provider, action, connection, at, origin }) {
  const hasBody = Boolean(action.body?.trim());
  const hasGoal = Boolean(action.goal?.trim());
  if (hasBody === hasGoal) throw new GmailError('Give either the exact reply text or a short goal for the draft.');
  const thread = hasGoal ? await readContents(gmail, action.id, connection) : await gmail.getThread(threadId(action.id), connection);
  const profile = await gmail.profile(connection);
  const target = replyTarget(thread, profile);
  const result = hasBody ? action.body : (await analyze(provider, 'draft', thread, at, { ownerGoal: action.goal })).body;
  const body = mailText(result, 2400, true);
  if (!body || body !== result.replace(/\r\n?/g, '\n').trim()) throw new GmailError('The reply text was empty or contained unsupported or sensitive content.');
  return store.change(state => {
    state.emailDrafts ??= {};
    const records = Object.values(state.emailDrafts);
    const existing = records.find(item => Date.parse(item.at) >= Date.parse(at) - 30 * day && item.origin === origin && item.connection === connection
      && digest(item.target) === digest(target) && item.body === body);
    if (existing) return draftText(existing) + '\nThis draft already exists.';
    for (const item of records) {
      if (Date.parse(item.at) < Date.parse(at) - 30 * day) delete state.emailDrafts[item.id];
    }
    if (Object.keys(state.emailDrafts).length >= 100) throw new GmailError('The local draft limit has been reached. Drafts expire after 30 days.');
    const item = { id: idFor('draft'), connection, target, body, at, origin };
    state.emailDrafts[item.id] = item;
    addHistory(state, at, action.op, item.id);
    return draftText(item) + '\nAsk to send this draft by its reference when you are ready to review it for approval.';
  });
}

async function currentTarget(gmail, draft) {
  const thread = await gmail.getThread(draft.target.thread, draft.connection);
  const current = replyTarget(thread, await gmail.profile(draft.connection));
  if (digest(current) !== digest(draft.target)) throw new GmailError('The Gmail reply target changed. Read the thread and create a fresh draft.');
}

function claimedText(job, origin) {
  return 'A send is already recorded for this Gmail reply target. ' + (job.origin === origin
    ? 'Ask to verify draft ' + job.id + '.' : 'Review the original conversation for its outcome.');
}

export async function prepareEmail({ store, gmail, provider, action, at, origin }) {
  needGmail(gmail);
  if (action.op === 'email.send') {
    const state = await store.read();
    const draft = getDraft(state, action.id, origin);
    if (Date.parse(draft.at) < Date.parse(at) - 30 * day) throw new GmailError('This local draft has expired.');
    const key = targetKey(draft.target);
    const job = state.emailSends?.[key];
    if (job) return { reply: claimedText(job, origin) };
    await currentTarget(gmail, draft);
    return { action, emailSend: { key, revision: digest(draft) }, description: 'Send this exact reply from Gmail\n' + draftText(draft) };
  }

  const connection = await gmail.connection();
  const thread = await readContents(gmail, action.id, connection);
  const { proposals } = await analyze(provider, 'proposals', thread, at, { kind: action.kind, ownerSelection: action.selection });
  const candidates = proposals.map(item => safeProposal(thread, item)).filter(item => item?.kind === action.kind);
  if (candidates.length !== 1) {
    return { reply: 'Choose one sourced ' + action.kind + ' to capture from ' + threadHeading(thread) + '. '
      + (candidates.length ? '\n' + candidates.map(item => '- ' + proposalLabel(item) + ' · ' + cited(item.source)).join('\n')
        : 'No matching item had a usable source.') };
  }
  const item = candidates[0];
  const source = 'From ' + threadHeading(thread) + ' · ' + cited(item.source);
  const operation = item.kind === 'task' ? {
    op: 'task.create', title: item.title, due: item.start, category: 'Email', priority: null, parent: null, repeat: null
  } : { op: 'calendar.create', title: item.title, start: item.start, end: item.end };
  return { operation, connection, description: 'Capture ' + proposalLabel(item) + '\n' + source, source };
}

const sentText = result => 'Gmail confirms the reply was sent · [message:' + result.id + '] ' + gmailLink(result.threadId);
const uncertainText = draft => 'Gmail has no verified send result for draft ' + draft.id
  + '. Ask to verify it or check Gmail Sent. The assistant keeps the send claim to prevent a duplicate.';

export async function applyEmailSend({ store, gmail, item, origin, expiresAt, now }) {
  const state = await store.read();
  const draft = getDraft(state, item.action.id, origin);
  const { key, revision } = item.emailSend;
  if (digest(draft) !== revision || key !== targetKey(draft.target)) {
    throw new GmailError('The local draft changed. Review it again before sending.');
  }
  if (state.emailSends?.[key]) return claimedText(state.emailSends[key], origin);
  await currentTarget(gmail, draft);
  const messageId = '<' + randomUUID() + '@assistant.invalid>';
  let claimed = false;
  const claim = async () => {
    if (await gmail.connection() !== draft.connection) throw new GmailError('The Gmail connection changed. Review the current account.');
    const outcome = await store.change(current => {
      if (now() >= expiresAt || current.emailTurns?.[origin] !== item.emailTurn) return 'expired';
      if (current.emailSends?.[key]) return claimedText(current.emailSends[key], origin);
      if (digest(getDraft(current, draft.id, origin)) !== revision) return 'stale';
      current.emailSends ??= {};
      if (Object.keys(current.emailSends).length >= 5000) throw new GmailError('The local Gmail send claim limit has been reached.');
      current.emailSends[key] = { id: draft.id, origin, mailbox: draft.target.from, thread: draft.target.thread,
        messageId, status: 'sending', at: now() };
      addHistory(current, now(), 'email.send', draft.id, 'sending');
      return 'claimed';
    });
    if (outcome === 'expired' || outcome === 'stale') throw new GmailError('This Gmail approval is no longer current. Ask for a fresh preview.');
    if (outcome !== 'claimed') throw new GmailError(outcome);
    claimed = true;
    if (now() >= expiresAt) {
      await store.change(current => {
        if (current.emailSends?.[key]?.messageId === messageId) delete current.emailSends[key];
      });
      claimed = false;
      throw new GmailError('This Gmail approval expired before submission. Ask for a fresh preview.');
    }
  };
  const finish = (status, result = null) => store.change(current => {
    const job = current.emailSends?.[key];
    if (job?.messageId !== messageId || job.status === 'sent') return;
    Object.assign(job, { status, result, updatedAt: now() });
    addHistory(current, now(), 'email.send', draft.id, status);
  });

  try {
    const result = await gmail.send(draft.target, draft.body, messageId, draft.connection, claim);
    if (!claimed) throw new GmailError('The Gmail adapter failed to claim the send.');
    if (!gmailId(result?.id) || result.threadId !== draft.target.thread) throw new GmailError('The Gmail adapter returned an unverified send result.');
    await finish('sent', result);
    return sentText(result);
  } catch (error) {
    if (!claimed) throw error;
    await finish('uncertain').catch(() => {});
    return uncertainText(draft);
  }
}

async function verifySend(store, gmail, action, origin, at) {
  const state = await store.read();
  const draft = state.emailDrafts?.[action.id];
  const key = draft?.origin === origin ? targetKey(draft.target) : Object.keys(state.emailSends ?? {})
    .find(entry => state.emailSends[entry].id === action.id && state.emailSends[entry].origin === origin);
  const job = state.emailSends?.[key];
  if (!job || job.origin !== origin || job.id !== action.id) return 'No send claim was recorded for that draft in this conversation.';
  const expectedThread = job.thread ?? draft?.target.thread;
  if (!gmailId(expectedThread)) return 'The original Gmail thread is unavailable in the saved draft and claim. Check Gmail Sent directly. The send claim is retained.';
  if (job.status === 'sent' && gmailId(job.result?.id) && job.result.threadId === expectedThread) return sentText(job.result);
  const connection = await gmail.connection();
  const profile = await gmail.profile(connection);
  if (profile.toLowerCase() !== job.mailbox.toLowerCase()) {
    throw new GmailError('Connect the original Gmail mailbox to verify this send.');
  }
  const result = await gmail.sentMessage(job.messageId, connection, expectedThread);
  if (!gmailId(result?.id) || result.threadId !== expectedThread) return uncertainText({ id: action.id });
  await store.change(current => {
    const saved = current.emailSends[key];
    if (saved.status === 'sent' && gmailId(saved.result?.id) && saved.result.threadId === expectedThread) return;
    Object.assign(saved, { status: 'sent', result, thread: expectedThread, updatedAt: at });
    addHistory(current, at, 'email.verify', saved.id, 'sent');
  });
  return sentText(result);
}

async function startTrack(store, gmail, action, connection, at) {
  const due = instant(action.due.length === 10 ? action.due + 'T09:00' : action.due);
  if (due <= at || Date.parse(due) - Date.parse(at) > 366 * day) {
    throw new GmailError('Choose a follow-up time within the next year.');
  }
  const thread = await gmail.getThread(threadId(action.id), connection);
  const anchor = expectedContact(thread, await gmail.profile(connection));
  return store.change(state => {
    state.emailTracks ??= {};
    const records = Object.values(state.emailTracks);
    const existing = records.find(record => !record.closedAt && record.connection === connection
      && record.thread === thread.id && record.message === anchor.message);
    for (const record of records) {
      if (record.closedAt && Date.parse(record.closedAt) < Date.parse(at) - 31 * day) delete state.emailTracks[record.id];
    }
    if (!existing && Object.keys(state.emailTracks).length >= 100) throw new GmailError('The local expected-reply limit has been reached.');
    const record = existing ?? { id: idFor('reply'), connection, thread: thread.id, ...anchor };
    if (due !== record.due) Object.assign(record, { due, updatedAt: at, generation: randomUUID(), alerted: false, fulfilledAt: null });
    state.emailTracks[record.id] = record;
    addHistory(state, at, action.op, record.id);
    return 'Tracking a reply from ' + record.contact + ' · follow up ' + displayTime(record.due) + ' Bangkok [' + record.id
      + '] [' + ref(thread.id) + '].';
  });
}

export async function inspectTrack(gmail, record, connection, at) {
  if (record.connection !== connection) return 'connection changed';
  if (record.fulfilledAt) return 'reply received';
  try {
    const thread = await gmail.getThread(record.thread, connection);
    const received = replyReceived(record, thread);
    if (received === null) return 'reply status unavailable';
    return received ? 'reply received' : record.due <= at ? 'follow-up due' : 'waiting for reply';
  } catch {
    return 'reply status unavailable';
  }
}

const openTracks = state => Object.values(state.emailTracks ?? {}).filter(record => !record.closedAt)
  .sort((a, b) => a.due.localeCompare(b.due) || a.id.localeCompare(b.id));

async function tracksView(state, gmail, connection, at) {
  const tracks = openTracks(state);
  const entries = await Promise.all(tracks.slice(0, 8).map(async record => ({ record, status: await inspectTrack(gmail, record, connection, at) })));
  const lines = entries.map(({ record, status }) => '- ' + record.contact + ' · ' + status + ' · ' + displayTime(record.due)
    + ' Bangkok [' + record.id + '] [' + ref(record.thread) + '] ' + gmailLink(record.thread));
  return { entries, partial: tracks.length > entries.length,
    content: ['Expected replies', lines.join('\n') || 'No active expected replies.', tracks.length > entries.length && 'Showing the first 8 by follow-up time.']
      .filter(Boolean).join('\n') };
}

async function readEmailBriefing(state, gmail, at) {
  let connection;
  try { connection = await needGmail(gmail).connection(); }
  catch (error) {
    return {
      unavailable: error instanceof GmailError ? error.message : 'Gmail could not be read.',
      retryable: !error?.disconnected, partial: true
    };
  }
  const [important, unanswered, tracks] = await Promise.all([
    searchView(gmail, 'important', connection).catch(() => null),
    searchView(gmail, 'unanswered', connection).catch(() => null),
    tracksView(state, gmail, connection, at)
  ]);
  return {
    important, unanswered, tracks, retryable: !important || !unanswered
      || tracks.entries.some(item => item.status === 'reply status unavailable'),
    partial: !important || !unanswered || important.partial || unanswered.partial || tracks.partial
      || tracks.entries.some(item => ['connection changed', 'reply status unavailable'].includes(item.status))
  };
}

export async function emailBriefingCounts(state, gmail, at) {
  const { unavailable, important, unanswered, tracks, partial, retryable } = await readEmailBriefing(state, gmail, at);
  return {
    unavailable, partial, retryable,
    counts: [
      important?.threads.length,
      unanswered?.threads.length,
      tracks?.entries.filter(item => item.status === 'follow-up due').length
    ]
  };
}

export async function makeEmailBriefing(state, gmail, at) {
  const { unavailable, important, unanswered, tracks, partial } = await readEmailBriefing(state, gmail, at);
  if (unavailable) return { available: false, partial, content: 'Email briefing · ' + dateKey(at) + '\n' + unavailable };
  return {
    available: Boolean(important || unanswered), partial,
    content: ['Email briefing · ' + dateKey(at) + ' (Bangkok)',
      important ? searchText('Important inbox mail', important) : 'Important inbox mail is unavailable.',
      unanswered ? searchText('Inbox threads with no later sent reply', unanswered) : 'Unanswered inbox mail is unavailable.',
      tracks.content].join('\n\n')
  };
}

function editAlerts(state, action, at) {
  const existing = state.settings.emailAlerts ?? {};
  const settings = { ...existing };
  if (action.important !== null) {
    if (action.important && !existing.importantSince) settings.importantSince = at;
    if (!action.important) delete settings.importantSince;
  }
  if (action.followups !== null) settings.followups = action.followups;
  if (!emailReadOnly(action)) {
    state.settings.emailAlerts = settings;
    delete state.settings.emailAlertIssue;
    addHistory(state, at, action.op, null);
  }
  return 'Gmail important-email alerts are ' + (settings.importantSince ? 'on' : 'off')
    + '. Expected-reply follow-up alerts are ' + (settings.followups ? 'on' : 'off') + '. '
    + (state.settings.destination ? 'Alerts use your configured private notification destination.'
      : 'Set a private notification destination to receive enabled alerts.')
    + (state.settings.emailAlertIssue ? '\nLatest scheduled check · ' + state.settings.emailAlertIssue.outcome
      + ' at ' + displayTime(state.settings.emailAlertIssue.at) + ' (Bangkok).' : '');
}

export async function performEmail({ store, gmail, provider, action, at, origin }) {
  if (action.op === 'email.alerts') return emailReadOnly(action) ? editAlerts(await store.read(), action, at)
    : store.change(state => editAlerts(state, action, at));
  if (action.op === 'email.drafts') {
    const records = Object.values((await store.read()).emailDrafts ?? {}).filter(record => record.origin === origin
      && Date.parse(record.at) >= Date.parse(at) - 30 * day).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 8);
    return records.length ? 'Recent local drafts\n' + records.map(record => '- ' + record.target.subject + ' · ' + record.target.to
      + ' [' + record.id + ']').join('\n') : 'No current local drafts in this conversation.';
  }
  if (action.op === 'email.close') return store.change(state => {
    const record = getTrack(state, action.id);
    record.closedAt = at;
    addHistory(state, at, action.op, record.id);
    return 'Stopped tracking expected reply [' + record.id + '].';
  });
  if (action.op === 'email.briefing') return (await makeEmailBriefing(await store.read(), gmail, at)).content;
  needGmail(gmail);
  if (action.op === 'email.verify') return verifySend(store, gmail, action, origin, at);
  const connection = await gmail.connection();
  switch (action.op) {
    case 'email.search': return searchText('Gmail search', await searchView(gmail, 'search', connection, action.query));
    case 'email.view': return searchText(emailViews[action.view], await searchView(gmail, action.view, connection));
    case 'email.read':
    case 'email.summarize':
    case 'email.propose': return inspect(gmail, provider, action, connection, at);
    case 'email.draft': return saveDraft({ store, gmail, provider, action, connection, at, origin });
    case 'email.track': return startTrack(store, gmail, action, connection, at);
    case 'email.tracked': return (await tracksView(await store.read(), gmail, connection, at)).content;
    default: throw new GmailError('That email operation is unavailable.');
  }
}

export function emailAlertCurrent(state, job, at) {
  const settings = state.settings.emailAlerts;
  if (job.kind === 'email-important') {
    return settings?.importantSince === job.emailLink.enabledAt && Date.parse(job.emailLink.at) > Date.parse(at) - alertLookback * 1000;
  }
  const record = state.emailTracks?.[job.subject];
  return settings?.followups && record && !record.closedAt && !record.fulfilledAt && record.generation === job.emailLink.generation;
}

export function emailAlertFailure(error) {
  if (error?.status === 429) return 'Gmail rate limited the alert check';
  if (error?.disconnected || [401, 403].includes(error?.status)) return 'Gmail authorization unavailable';
  return 'Gmail alert check unavailable';
}

export async function collectEmailAlerts(state, gmail, at, checkedTracks) {
  const settings = state.settings.emailAlerts;
  if (!gmail || (!settings?.importantSince && !settings?.followups)) return { candidates: [], fulfilled: [] };
  const connection = await gmail.connection();
  const reusable = key => !state.deliveries[key] || state.deliveries[key].status === 'retry' && state.deliveries[key].retryAt <= at;
  const cutoff = settings.importantSince ? Math.max(Date.parse(settings.importantSince), Date.parse(at) - alertLookback * 1000) : Infinity;
  const tracks = openTracks(state);
  const followupKey = record => 'email-followup:' + record.id + ':' + record.generation;
  const active = new Set(tracks.map(record => record.id));
  for (const id of checkedTracks.keys()) if (!active.has(id)) checkedTracks.delete(id);
  const followups = settings.followups ? tracks.filter(record => !record.fulfilledAt && record.connection === connection && record.due <= at
    && (!record.alerted || state.deliveries[followupKey(record)]?.status === 'retry') && reusable(followupKey(record)))
    .sort((a, b) => (checkedTracks.get(a.id) ?? '').localeCompare(checkedTracks.get(b.id) ?? '')).slice(0, 5) : [];
  let issue;
  const [important, tracking] = await Promise.all([
    settings.importantSince ? searchView(gmail, 'important', connection,
      importantQuery + ' is:unread after:' + Math.floor(cutoff / 1000)).catch(error => {
      issue = emailAlertFailure(error);
      return null;
    }) : null,
    Promise.all(followups.map(async record => {
      checkedTracks.set(record.id, at);
      const status = await inspectTrack(gmail, record, connection, at);
      if (status === 'reply received') return { fulfilled: record };
      if (status === 'reply status unavailable') return { unavailable: true };
      if (status !== 'follow-up due') return null;
      return { key: followupKey(record), kind: 'email-followup', subject: record.id,
        emailLink: { connection, generation: record.generation },
        text: 'Gmail follow-up due · Expected reply [' + record.id + '] · ' + gmailLink(record.thread) };
    }))
  ]);
  const priority = (important?.threads ?? []).flatMap(thread => {
    const message = latestMail(thread);
    const key = 'email-important:' + digest([connection, message.id]).slice(0, 40);
    if (!flags(message).includes('UNREAD') || message.time < cutoff || message.time > Date.parse(at) || !reusable(key)) return [];
    return [{ key, kind: 'email-important', subject: ref(thread.id),
      emailLink: { connection, enabledAt: settings.importantSince, at: message.at },
      text: 'New important unread Gmail message · ' + gmailLink(thread.id) }];
  }).slice(0, 5);
  return { candidates: [...tracking.filter(item => item?.key), ...priority],
    fulfilled: tracking.flatMap(item => item?.fulfilled ? [item.fulfilled] : []),
    issue: issue ?? (tracking.some(item => item?.unavailable) ? 'One or more Gmail follow-up checks unavailable' : null) };
}
