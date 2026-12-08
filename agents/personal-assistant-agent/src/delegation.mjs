import { randomUUID } from 'node:crypto';
import { addHistory } from './storage.mjs';
import { dateKey, instant, shiftDay } from './time.mjs';

const envelope = Object.freeze({ version: 1, source: 'interview-preparation', operation: 'practice.request' });
const referencePattern = /^deleg-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const receiptKeys = [...Object.keys(envelope), 'requestId', 'status'];
const receiptStatuses = new Set(['accepted', 'completed', 'rejected', 'unavailable']);
const refreshable = new Set(['claimed', 'accepted', 'uncertain']);
const receiptTimeoutMs = 2000;

export const delegationApproval = op => op === 'delegation.submit';

export function parseDelegationRequest(request) {
  if (/^delegate interview preparation\b/i.test(request)) {
    const match = /^delegate interview preparation practice on (\d{4}-\d{2}-\d{2}) for ([1-9]\d{0,2}) minutes?$/i.exec(request);
    return { op: 'delegation.draft', date: match?.[1], minutes: Number(match?.[2]) };
  }
  const lookup = /^(show|refresh) delegation(?:\s+([\s\S]+))?$/i.exec(request);
  return lookup ? { op: lookup[1].toLowerCase() === 'show' ? 'delegation.inspect' : 'delegation.refresh',
    id: lookup[2]?.toLowerCase() } : null;
}

export function delegationConnection(adapter) {
  const endpoint = adapter?.delegationEndpoint;
  if (typeof adapter?.submitPracticeRequest !== 'function' || typeof endpoint !== 'string'
    || endpoint.length > 200) return null;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.href !== endpoint) return null;
  } catch { return null; }
  return { endpoint, submit: adapter.submitPracticeRequest.bind(adapter),
    read: typeof adapter.readPracticeReceipt === 'function' ? adapter.readPracticeReceipt.bind(adapter) : null };
}

function validPractice(date, minutes, at) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isInteger(minutes) || minutes < 15 || minutes > 120) return false;
  try { instant(date, true); }
  catch { return false; }
  const today = dateKey(at);
  return date >= today && date <= shiftDay(today, 6);
}

const disclosure = record => ({ ...envelope, requestId: record.id, date: record.date, minutes: record.minutes });
const statusText = {
  draft: 'Local draft. No submission has been attempted.',
  claimed: 'Submission is unverified. The local claim prevents another submission.',
  accepted: 'The endpoint acknowledged the request. Completion is pending.',
  completed: 'The endpoint confirmed completion.',
  rejected: 'The endpoint rejected the request.',
  unavailable: 'The endpoint reported that it could not accept the request.',
  uncertain: 'Submission is uncertain. No valid receipt was received. The assistant will not resend it.'
};

function formatDelegation(record) {
  return 'Interview Preparation practice [' + record.id + '] · ' + record.date + ' (Bangkok) · '
    + record.minutes + ' minutes. ' + statusText[record.status];
}

export function inspectDelegation(state, id, connection) {
  if (!referencePattern.test(id)) return 'Use “Show delegation” followed by the delegation reference.';
  const record = state.delegations?.[id];
  if (!record) return 'No delegation was found for that reference.';
  const available = record.endpoint ? record.endpoint === connection?.endpoint : Boolean(connection);
  return formatDelegation(record) + (available ? '' : ' Interview Preparation delegation is unavailable in this chat runtime.');
}

export function prepareDelegation(state, action, connection, at) {
  const { date, minutes } = action;
  if (!validPractice(date, minutes, at)) {
    return { reply: 'Use “Delegate Interview Preparation practice on YYYY-MM-DD for 30 minutes.” Choose a Bangkok date from today through the next six days and 15 to 120 whole minutes.' };
  }
  state.delegations ??= {};
  let record = Object.values(state.delegations).find(item => item.date === date && item.minutes === minutes);
  if (!record) {
    const id = 'deleg-' + randomUUID();
    record = state.delegations[id] = { id, date, minutes, status: 'draft', createdAt: at };
    addHistory(state, at, action.op, id, 'draft');
  }
  if (record.status !== 'draft' || !connection) return { reply: inspectDelegation(state, record.id, connection) };
  const payload = disclosure(record);
  return { action: { op: 'delegation.submit', id: record.id }, endpoint: connection.endpoint, payload, lookupApproved: Boolean(connection.read),
    description: 'Submit Interview Preparation practice [' + record.id + '] to ' + connection.endpoint
      + ' in your next local message. The date is in Bangkok. Exact submission fields\n' + JSON.stringify(payload)
      + (connection.read ? '\nIf you ask to refresh later, send only the operation identifiers and request ID to the same endpoint. Exact lookup fields\n'
        + JSON.stringify({ ...envelope, requestId: record.id }) : '') };
}

export function claimDelegation(state, proposal, connection, at, expiresAt) {
  const record = state.delegations?.[proposal.action.id];
  if (!connection || connection.endpoint !== proposal.endpoint) {
    return { reply: 'The previewed Interview Preparation endpoint is unavailable. The delegation remains local.' };
  }
  if (at >= expiresAt || !record || record.status !== 'draft' || !validPractice(record.date, record.minutes, at)
    || JSON.stringify(disclosure(record)) !== JSON.stringify(proposal.payload)) {
    return { reply: 'That delegation preview is no longer current. Ask for a fresh preview.' };
  }
  Object.assign(record, { status: 'claimed', endpoint: connection.endpoint, claimedAt: at, lookupApproved: proposal.lookupApproved === true });
  addHistory(state, at, proposal.action.op, record.id, 'claimed');
  return { payload: disclosure(record), claimedAt: at };
}

function validatedReceipt(raw, requestId) {
  if (typeof raw !== 'string' || Buffer.byteLength(raw) > 512) return 'uncertain';
  const receipt = JSON.parse(raw);
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)
    || Object.keys(receipt).length !== receiptKeys.length || !receiptKeys.every(key => Object.hasOwn(receipt, key))
    || !Object.entries(envelope).every(([key, value]) => receipt[key] === value)
    || receipt.requestId !== requestId || !receiptStatuses.has(receipt.status)) return 'uncertain';
  return receipt.status;
}

async function requestReceipt(invoke, payload) {
  const controller = new AbortController();
  let timer;
  try {
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error('Delegation receipt timed out.'));
        controller.abort();
      }, receiptTimeoutMs);
    });
    const raw = await Promise.race([deadline, invoke(Object.freeze(payload), { signal: controller.signal })]);
    return validatedReceipt(raw, payload.requestId);
  } catch { return 'uncertain'; }
  finally { clearTimeout(timer); }
}

export async function submitDelegation({ store, connection, claim, now, expiresAt }) {
  if (claim.reply) return claim.reply;
  const { payload, claimedAt } = claim;
  const at = now();
  const status = at < expiresAt && validPractice(payload.date, payload.minutes, at)
    ? await requestReceipt(connection.submit, payload) : 'draft';
  return store.change(state => {
    const record = state.delegations?.[payload.requestId];
    if (record?.claimedAt !== claimedAt) return 'The delegation outcome could not be verified.';
    if (record.status !== 'claimed' && !(record.status === 'accepted' && ['completed', 'rejected'].includes(status))) {
      return formatDelegation(record);
    }
    record.status = status;
    if (status === 'draft') {
      delete record.endpoint;
      delete record.claimedAt;
      delete record.lookupApproved;
    } else record.updatedAt = now();
    addHistory(state, now(), envelope.operation, record.id, status);
    return formatDelegation(record);
  });
}

export async function refreshDelegation({ store, id, connection, now }) {
  const state = await store.read();
  if (!referencePattern.test(id)) return 'Use “Refresh delegation” followed by the delegation reference.';
  const record = state.delegations?.[id];
  if (!record || !refreshable.has(record.status)) return inspectDelegation(state, id, connection);
  if (!record.lookupApproved || !connection?.read || record.endpoint !== connection.endpoint) {
    return formatDelegation(record) + ' Receipt lookup is unavailable for this approval.';
  }
  if (record.status === 'claimed' && Date.parse(now()) - Date.parse(record.claimedAt) < receiptTimeoutMs) {
    return formatDelegation(record) + ' The submission may still be in progress.';
  }
  const status = await requestReceipt(connection.read, { ...envelope, requestId: id });
  return store.change(current => {
    const latest = current.delegations?.[id];
    if (!latest || latest.claimedAt !== record.claimedAt) return 'The delegation changed during the lookup.';
    if (!refreshable.has(latest.status)) return formatDelegation(latest);
    if (status === 'uncertain' || status === 'unavailable') {
      return formatDelegation(latest) + ' The endpoint did not verify an updated status.';
    }
    if (latest.status !== status) {
      Object.assign(latest, { status, updatedAt: now() });
      addHistory(current, latest.updatedAt, envelope.operation, id, status);
    }
    return formatDelegation(latest);
  });
}
