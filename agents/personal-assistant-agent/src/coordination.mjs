import { randomUUID } from 'node:crypto';
import { addHistory } from './storage.mjs';
import { dateKey, instant, shiftDay } from './time.mjs';

const source = 'interview-preparation';
const operation = 'schedule.read';
const scheduleFormats = {
  aggregate: { envelope: Object.freeze({ version: 1, source, operation }),
    fields: Object.freeze(['date', 'plannedMinutes']), handoffBytes: 512, receiptBytes: 1024 },
  exact: { envelope: Object.freeze({ version: 2, source, operation }),
    fields: Object.freeze(['date', 'plannedMinutes', 'blocks']), handoffBytes: 1024, receiptBytes: 1536 }
};
const { envelope, fields } = scheduleFormats.aggregate;
const receiptKeys = [...Object.keys(envelope), 'requestId', 'status', 'snapshot'];
const maxBlocks = 16;
const maxAge = 24 * 60 * 60 * 1000;
const readTimeoutMs = 2000;
const sourceLabels = {
  [source]: 'Interview Preparation', 'finance-os': 'Finance OS', 'knowledge-agent': 'Knowledge',
  'job-search-agent': 'Job Search', fitness: 'Fitness'
};
const hasKeys = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const matchesEnvelope = (value, expected) => Object.entries(expected).every(([key, field]) => value[key] === field);
const newReference = () => 'coord-' + randomUUID();
const isReference = value => typeof value === 'string' && /^coord-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);

export const coordinationApproval = op => ['coordination.grant', 'coordination.grant_blocks', 'coordination.revoke'].includes(op);

export function parseCoordinationRequest(request) {
  if (/^show agent connections$/i.test(request)) return { op: 'coordination.status' };
  const permission = /^allow interview preparation schedule (handoff|adapter)$/i.exec(request);
  if (permission) return { op: 'coordination.grant', mode: permission[1].toLowerCase() };
  if (/^allow interview preparation schedule time blocks$/i.test(request)) return { op: 'coordination.grant_blocks' };
  if (/^revoke interview preparation schedule access$/i.test(request)) return { op: 'coordination.revoke' };
  const blockHandoff = /^hand off interview preparation schedule blocks(?:\s+([\s\S]+))?$/i.exec(request);
  if (blockHandoff) return { op: 'coordination.handoff', payload: blockHandoff[1] ?? '', exact: true };
  const handoff = /^hand off interview preparation schedule(?:\s+([\s\S]+))?$/i.exec(request);
  if (handoff) return { op: 'coordination.handoff', payload: handoff[1] ?? '' };
  const read = /^show interview preparation schedule(?:\s+([\s\S]+))?$/i.exec(request);
  if (read) return { op: 'coordination.read', date: read[1] ?? null };
  const conflicts = /^check (?:my )?(?:interview preparation (?:(?:schedule|scheduling) )?|scheduling )conflicts(?:\s+(?:on\s+)?([\s\S]+))?$/i.exec(request);
  if (conflicts) return { op: 'coordination.conflicts', date: conflicts[1] ?? null };
  return null;
}

function activePermission(state) {
  const grant = state.coordination?.permission;
  if (!grant || grant.revokedAt || !isReference(grant.reference) || !matchesEnvelope(grant, envelope)
    || !Array.isArray(grant.fields) || grant.fields.length !== fields.length
    || !fields.every((field, index) => grant.fields[index] === field)
    || !['handoff', 'adapter'].includes(grant.mode)) return null;
  return grant;
}

function blockPermission(state) {
  const grant = state.coordination?.blockPermission;
  return isReference(grant?.reference) ? grant : null;
}

export function previewCoordination(state, action, adapterConfigured) {
  const current = activePermission(state);
  if (action.op === 'coordination.revoke') {
    if (!current) return { reply: 'Interview Preparation schedule access is already off.' };
    return { action, revision: current.reference,
      description: 'Revoke Interview Preparation schedule access, including any time-block approval, and remove any saved schedule handoffs.' };
  }
  if (action.op === 'coordination.grant_blocks') {
    if (!current) return { reply: 'Approve Interview Preparation schedule handoff or adapter access first.' };
    if (current.mode === 'adapter' && !adapterConfigured) return { reply: 'No Interview Preparation adapter is configured.' };
    if (blockPermission(state)) return { reply: 'Interview Preparation time-block access is already approved.' };
    return { action, revision: current.reference,
      description: 'Allow the ' + current.mode + ' to provide exact Bangkok start and end times for Interview Preparation on one date. '
        + 'Use those times in local chat to check for overlaps with your primary Google Calendar.' };
  }
  if (action.mode === 'adapter' && !adapterConfigured) return { reply: 'No Interview Preparation adapter is configured.' };
  if (current) return { reply: 'Interview Preparation schedule access is already approved for ' + current.mode + '. Revoke it before changing modes.' };
  const method = action.mode === 'handoff' ? 'an owner-provided handoff' : 'the configured read-only adapter';
  return { action, revision: null, description: 'Allow Interview Preparation schedule reads through ' + method
    + ' in local chat. Accept only the Bangkok schedule date and planned minutes, with a capture timestamp for freshness.' };
}

export function applyCoordination(state, proposal, at, expiresAt, adapterConfigured) {
  const current = activePermission(state);
  if (at >= expiresAt || (current?.reference ?? null) !== proposal.revision) {
    return 'This Interview Preparation approval is no longer current. Ask for a fresh preview.';
  }
  const { op, mode } = proposal.action;
  if (op === 'coordination.revoke') {
    if (!current) return 'Interview Preparation schedule access is already off.';
    state.coordination = { permission: { ...current, revokedAt: at } };
    addHistory(state, at, op, current.reference);
    return 'Interview Preparation schedule access revoked. The saved handoff, if present, was removed.';
  }
  if (op === 'coordination.grant_blocks') {
    if (!current || (current.mode === 'adapter' && !adapterConfigured)) return 'The approved Interview Preparation source is unavailable.';
    if (blockPermission(state)) return 'Interview Preparation time-block access is already approved.';
    const reference = newReference();
    state.coordination.blockPermission = { reference, grantedAt: at };
    addHistory(state, at, op, reference);
    return 'Interview Preparation time-block access approved for ' + current.mode + ' in local chat.';
  }
  if (!['handoff', 'adapter'].includes(mode) || (mode === 'adapter' && !adapterConfigured)) {
    return 'The approved Interview Preparation source is unavailable.';
  }
  const reference = newReference();
  state.coordination = { permission: { ...envelope, fields, reference, mode, grantedAt: at } };
  addHistory(state, at, op, reference);
  return 'Interview Preparation schedule access approved for ' + mode + ' in local chat.';
}

function parsePayload(payload, maxBytes) {
  if (typeof payload !== 'string' || Buffer.byteLength(payload) > maxBytes) return null;
  try { return JSON.parse(payload); }
  catch { return null; }
}

function validDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  try { return Boolean(instant(date, true)); }
  catch { return false; }
}

function validBlocks(blocks, plannedMinutes) {
  if (!Array.isArray(blocks) || blocks.length > maxBlocks) return false;
  const wallTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  const minutes = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
  let total = 0;
  let previousEnd = '00:00';
  for (const block of blocks) {
    if (!hasKeys(block, ['start', 'end']) || typeof block.start !== 'string' || typeof block.end !== 'string'
      || block.start.length !== 5 || block.end.length !== 5
      || !wallTime.test(block.start) || !(wallTime.test(block.end) || block.end === '24:00')
      || block.start < previousEnd || block.start >= block.end) return false;
    total += minutes(block.end) - minutes(block.start);
    previousEnd = block.end;
  }
  return total === plannedMinutes;
}

function snapshotStatus(snapshot, at, format = scheduleFormats.aggregate) {
  const snapshotKeys = [...Object.keys(format.envelope), 'capturedAt', ...format.fields];
  if (!hasKeys(snapshot, snapshotKeys) || !matchesEnvelope(snapshot, format.envelope) || !validDate(snapshot.date)
    || !Number.isInteger(snapshot.plannedMinutes) || snapshot.plannedMinutes < 0 || snapshot.plannedMinutes > 1440
    || typeof snapshot.capturedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(snapshot.capturedAt)) return 'invalid';
  const captured = new Date(snapshot.capturedAt);
  const canonical = snapshot.capturedAt.includes('.') ? snapshot.capturedAt : snapshot.capturedAt.replace('Z', '.000Z');
  if (!Number.isFinite(captured.getTime()) || captured.toISOString() !== canonical || captured > new Date(at)) return 'invalid';
  const today = dateKey(at);
  if (Date.parse(at) - captured.getTime() > maxAge || snapshot.date < today) return 'stale';
  if (format === scheduleFormats.exact && !validBlocks(snapshot.blocks, snapshot.plannedMinutes)) return 'invalid';
  return snapshot.date <= shiftDay(today, 6) ? 'available' : 'invalid';
}

export function saveCoordinationHandoff(state, payload, at, exact = false) {
  if (activePermission(state)?.mode !== 'handoff') return 'Approve Interview Preparation schedule handoff access first.';
  if (exact && !blockPermission(state)) return 'Approve Interview Preparation schedule time blocks first.';
  const format = exact ? scheduleFormats.exact : scheduleFormats.aggregate;
  const key = exact ? 'blockHandoff' : 'handoff';
  const snapshot = parsePayload(payload, format.handoffBytes);
  const status = snapshotStatus(snapshot, at, format);
  if (status === 'stale') return 'The Interview Preparation handoff is stale. Use a current schedule and capture time.';
  if (status !== 'available') return 'The Interview Preparation handoff is invalid. Use the documented schedule fields and a valid capture time.';
  const previous = state.coordination[key];
  if (previous) {
    const delta = Date.parse(snapshot.capturedAt) - Date.parse(previous.snapshot.capturedAt);
    if (delta === 0 && snapshot.date === previous.snapshot.date && snapshot.plannedMinutes === previous.snapshot.plannedMinutes
      && (!exact || snapshot.blocks.every((block, index) => block.start === previous.snapshot.blocks[index]?.start
        && block.end === previous.snapshot.blocks[index]?.end) && snapshot.blocks.length === previous.snapshot.blocks.length)) {
      return 'That owner-provided schedule is already saved [' + previous.reference + '].';
    }
    if (delta <= 0) return 'The handoff needs a capture time newer than the saved schedule.';
  }
  const reference = newReference();
  state.coordination[key] = { reference, snapshot };
  addHistory(state, at, 'coordination.handoff', reference);
  return 'Saved an owner-provided Interview Preparation ' + (exact ? 'time-block schedule' : 'schedule') + ' [' + reference + '].';
}

export function inspectCoordination(state, at, { adapterConfigured = false, delegationConfigured = false } = {}) {
  const permission = activePermission(state);
  const handoff = permission?.mode === 'handoff' ? state.coordination.handoff : null;
  let status = state.coordination?.permission?.revokedAt ? 'revoked' : 'permission_required';
  if (permission?.mode === 'handoff') status = handoff ? snapshotStatus(handoff.snapshot, at) : 'no_snapshot';
  if (permission?.mode === 'adapter') status = adapterConfigured ? 'read_on_request' : 'source_unavailable';
  const availability = [{ source, status, mode: permission?.mode ?? null, reference: handoff?.reference ?? null },
    ...Object.keys(sourceLabels).filter(name => name !== source).map(name => ({ source: name, status: 'no_connection' }))];
  return { coverage: 'partial', sources: availability, interview_preparation_delegation: delegationConfigured ? 'approval_required' : 'unavailable' };
}

async function readReceipt(adapter, request, format) {
  const controller = new AbortController();
  const { requestId } = request;
  let timeout;
  try {
    const deadline = new Promise((_, reject) => {
      timeout = setTimeout(() => {
        reject(new Error('Adapter read timed out.'));
        controller.abort();
      }, readTimeoutMs);
    });
    const payload = await Promise.race([deadline, adapter.readSchedule(request, { signal: controller.signal })]);
    const receipt = parsePayload(payload, format.receiptBytes);
    if (!hasKeys(receipt, receiptKeys) || !matchesEnvelope(receipt, format.envelope)
      || receipt.requestId !== requestId) return { status: 'invalid' };
    if (receipt.status === 'unavailable' && receipt.snapshot === null) return { status: 'source_unavailable' };
    if (format === scheduleFormats.exact && receipt.status === 'partial' && receipt.snapshot === null) return { status: 'incomplete' };
    if (receipt.status === 'complete' && receipt.snapshot) return { status: 'received', snapshot: receipt.snapshot };
    return { status: 'invalid' };
  } catch {
    return { status: 'source_unavailable' };
  } finally {
    clearTimeout(timeout);
  }
}

export async function readCoordinationSchedule({ store, adapter, now, date, exact = false }) {
  const today = dateKey(now());
  const requestedDate = date ?? today;
  if (!validDate(requestedDate) || requestedDate < today || requestedDate > shiftDay(today, 6)) return { status: 'invalid_date' };
  const state = await store.read();
  const grant = activePermission(state);
  if (!grant) return { status: state.coordination?.permission?.revokedAt ? 'revoked' : 'permission_required' };
  const blockGrant = exact ? blockPermission(state) : null;
  if (exact && !blockGrant) return { status: 'block_permission_required' };
  const format = exact ? scheduleFormats.exact : scheduleFormats.aggregate;

  let reference;
  let snapshot;
  if (grant.mode === 'handoff') {
    const handoff = exact ? state.coordination.blockHandoff : state.coordination.handoff;
    if (!handoff) return { status: exact ? 'incomplete' : 'no_snapshot' };
    ({ reference, snapshot } = handoff);
  } else {
    if (typeof adapter?.readSchedule !== 'function') return { status: 'source_unavailable' };
    reference = newReference();
    const receipt = await readReceipt(adapter, { ...format.envelope, requestId: reference, fields: format.fields,
      ...(exact ? { date: requestedDate } : {}) }, format);
    const current = await store.read();
    if (activePermission(current)?.reference !== grant.reference
      || (exact && blockPermission(current)?.reference !== blockGrant.reference)) return { status: 'permission_changed', reference };
    if (receipt.status !== 'received') return { status: receipt.status, reference };
    snapshot = receipt.snapshot;
  }

  const status = snapshotStatus(snapshot, now(), format);
  if (status !== 'available') return { status, reference };
  if (snapshot.date !== requestedDate) return { status: 'date_unavailable', reference };
  return { status, reference, mode: grant.mode, date: snapshot.date, plannedMinutes: snapshot.plannedMinutes, capturedAt: snapshot.capturedAt,
    ...(exact ? { blocks: snapshot.blocks, approvalReference: blockGrant.reference } : {}) };
}

export async function recheckCoordinationBlocks(store, result, now) {
  const state = await store.read();
  const grant = activePermission(state);
  if (!grant || blockPermission(state)?.reference !== result.approvalReference) return 'permission_changed';
  if (grant.mode === 'handoff' && state.coordination.blockHandoff?.reference !== result.reference) return 'source_changed';
  const at = now();
  if (result.date < dateKey(at) || Date.parse(at) - Date.parse(result.capturedAt) > maxAge) return 'stale';
  return 'available';
}

const statusText = {
  available: 'A current owner handoff is available.', no_snapshot: 'Waiting for an owner handoff.',
  read_on_request: 'The approved adapter can be checked on request.', no_connection: 'No live connection.',
  source_unavailable: 'The source is unavailable.', revoked: 'Access was revoked.', permission_required: 'Approval is required.',
  block_permission_required: 'Exact time blocks need separate approval. Planned minutes give duration only.',
  incomplete: 'Coverage is incomplete. No complete set of exact time blocks was supplied for the check.',
  invalid: 'The source data could not be validated.', stale: 'The source data is stale.',
  invalid_date: 'Use a valid Bangkok date from today through the next six days.',
  date_unavailable: 'The source supplied no schedule for the requested date.',
  permission_changed: 'Permission changed during the read. The result was withheld.',
  source_changed: 'The saved time blocks changed during the check. Ask again for a current result.'
};

export function formatCoordinationStatus(status) {
  const delegation = status.interview_preparation_delegation === 'approval_required'
    ? 'Interview Preparation practice delegation requires approval for each request.'
    : 'Interview Preparation practice delegation is unavailable. Local drafts are available.';
  return ['Agent connections · partial coverage', ...status.sources.map(entry => {
    const connection = entry.source === source && entry.mode !== 'adapter' ? ' No live connection.' : '';
    return '- ' + sourceLabels[entry.source] + ' · ' + statusText[entry.status] + connection;
  }), delegation].join('\n');
}

export function formatCoordinationSchedule(result) {
  const reference = result.reference ? ' [' + result.reference + ']' : '';
  if (result.status !== 'available') return 'Interview Preparation schedule' + reference + ' · ' + statusText[result.status];
  const provenance = result.mode === 'handoff' ? 'owner handoff, no live connection' : 'adapter receipt';
  return 'Interview Preparation schedule' + reference + ' · ' + result.date + ' (Bangkok) · '
    + result.plannedMinutes + ' planned minutes. Source ' + provenance + ', captured ' + result.capturedAt + '.';
}
