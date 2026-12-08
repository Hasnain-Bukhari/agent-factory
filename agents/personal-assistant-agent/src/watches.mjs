import { containsSensitive, id } from './records.mjs';
import { normalizeEvidence, publicPage } from './research-sources.mjs';
import { matchesWorkflowDestination } from './routines.mjs';
import { addHistory, finishDelivery } from './storage.mjs';
import { displayTime } from './time.mjs';
import { watchAmount, watchCurrencies } from './watch-evidence.mjs';

export const watchGated = new Set(['research.watch_create', 'research.watch_stop']);
export const watchList = 'research.watch_list';
export const watchInterval = 3 * 3600;
export const watchLifetime = 30 * 86400;
export const watchCheckLease = 60;
export const watchRetryWindow = 30 * 60;
export const watchDeliveryKey = id => 'watch:' + id;
const addSeconds = (at, seconds) => new Date(Date.parse(at) + seconds * 1000).toISOString();
const money = (currency, amount) => currency + ' ' + (amount / 100).toFixed(2);
const privateRecipient = recipient => recipient?.channel === 'telegram' && /^[1-9]\d{0,19}$/u.test(recipient.ownerId)
  || recipient?.channel === 'whatsapp' && /^user:[\w.-]{1,150}$/u.test(recipient.ownerId);

function specFrom(action, request) {
  const { kind, label, currency } = action;
  const url = publicPage(action.url)?.href;
  const links = request.match(/https?:\/\/[^\s<>"']+/giu) ?? [];
  const words = request.replace(/https?:\/\/[^\s<>"']+/giu, '').replace(/"[^"\r\n]+"|“[^”\r\n]+”/gu, '');
  if (!url || links.length !== 1 || publicPage(links[0])?.href !== url) {
    throw new Error('Supply one exact public HTTPS listing URL without a query string or fragment.');
  }
  const quoted = [...request.matchAll(/"([^"\r\n]+)"|“([^”\r\n]+)”/gu)];
  if (!label || normalizeEvidence(label) !== label || !/[\p{L}\p{N}]/u.test(label)
    || !/^[\p{L}\p{M}\p{N} .,'’()&+–—:/-]+$/u.test(label) || containsSensitive(label)
    || /\b\d{6,}\b|https?:\/\//iu.test(label) || quoted.length !== 1
    || normalizeEvidence(quoted[0][1] ?? quoted[0][2]) !== label) {
    throw new Error('Quote the exact public item name or announcement headline.');
  }
  if (!/\b(?:watch|monitor|notify|alert)\b/iu.test(words)) {
    throw new Error('Explicitly ask to watch the public listing.');
  }
  const conditions = [
    ['price', /\b(?:price|fare|cost|cheaper)\b/iu],
    ['availability', /\b(?:availability|in stock|restock(?:s|ed)?)\b/iu],
    ['announcement', /\b(?:announcement|published|publication)\b/iu]
  ].filter(([, phrase]) => phrase.test(words));
  if (conditions.length !== 1 || conditions[0][0] !== kind) throw new Error('Choose one watch condition: price, in stock, or announcement.');
  if (kind === 'price') {
    if (/\b(?:cheaper|(?:price|fare) (?:drops?|falls?)|lower (?:price|fare))\b/iu.test(words) && !/\bat or below\b/iu.test(words)) {
      if (currency !== null || action.amount !== null) throw new Error('A price-drop watch reads its starting price and currency from the listing.');
      return { kind, label, url, currency: null, amount: null, lower: true };
    }
    const amount = watchAmount(action.amount);
    const thresholds = [...words.matchAll(/\b([A-Z]{3})[ \t]+(\d+(?:\.\d+)?)(?=$|[^\w.,]|[.,](?!\d))/gu)];
    if (!/\bat or below\b/iu.test(words) || !watchCurrencies.includes(currency) || amount === null
      || thresholds.length !== 1 || thresholds[0][1] !== currency || watchAmount(thresholds[0][2]) !== amount) {
      throw new Error('State an inclusive price limit as “at or below USD 120.00” using the listing currency.');
    }
    return { kind, label, url, currency, amount };
  }
  if (currency !== null || action.amount !== null) throw new Error('This watch does not take a price limit.');
  return { kind, label, url };
}

function condition(spec) {
  if (spec.kind === 'price') return 'in stock ' + (spec.lower ? 'below the verified starting price of ' : 'at or below ')
    + money(spec.currency, spec.amount);
  return spec.kind === 'availability' ? 'in stock' : 'published during the watch';
}

const deliveryFor = (state, record) => state.deliveries[watchDeliveryKey(record.id)];
export const activeWatch = (state, record, at) => !record.stoppedAt && record.expiresAt > at
  && (!record.matchedAt || ['sending', 'retry'].includes(deliveryFor(state, record)?.status));
const visible = (record, at) => (record.stoppedAt ?? record.matchedAt ?? record.expiresAt) > addSeconds(at, -watchLifetime);
const sameWatch = (record, spec, recipient) => matchesWorkflowDestination(recipient, record.recipient)
  && (record.spec.lower && spec.lower ? record.spec.url === spec.url && record.spec.label === spec.label
    : JSON.stringify(record.spec) === JSON.stringify(spec));
const duplicateReply = record => (record.matchedAt ? 'This watch already matched “' : 'Already watching “')
  + record.spec.label + '” [' + record.id + '].';
const describe = (record, state, at) => {
  const status = deliveryFor(state, record)?.status;
  if (record.stoppedAt) return status ? 'stopped · delivery ' + status : 'stopped';
  if (record.matchedAt) return 'matched · delivery ' + (status ?? 'recorded');
  if (record.expiresAt <= at) return 'expired';
  if (!matchesWorkflowDestination(record.recipient, state.settings.destination)) return 'waiting for the approved private destination';
  return 'watching';
};

export function inspectWatches(state, at) {
  return Object.values(state.watches ?? {}).filter(record => visible(record, at)).reverse().slice(0, 25)
    .map(record => ({
      reference: record.id, status: describe(record, state, at), channel: record.recipient.channel,
      expires_at: record.expiresAt, next_at: !record.stoppedAt && !record.matchedAt && record.expiresAt > record.nextAt
        && record.expiresAt > at && matchesWorkflowDestination(record.recipient, state.settings.destination) ? record.nextAt : undefined,
      last_check_at: record.lastCheck?.at, last_check: record.lastCheck?.outcome,
      delivery: deliveryFor(state, record)?.status,
      attempts: deliveryFor(state, record)?.attempts, retry_at: deliveryFor(state, record)?.status === 'retry'
        ? deliveryFor(state, record).retryAt : undefined
    }));
}

export function listWatches(state, at) {
  const all = inspectWatches(state, at);
  const rows = all.sort((left, right) =>
    Number(activeWatch(state, state.watches[right.reference], at)) - Number(activeWatch(state, state.watches[left.reference], at))).slice(0, 5);
  if (!rows.length) return 'No conditional watches to show.';
  return rows.map(row => {
    const { spec, startedAt } = state.watches[row.reference];
    return spec.label + ' [' + row.reference + '] · ' + row.status + ' · created ' + displayTime(startedAt).slice(0, 10) + ' (Bangkok)\n'
      + 'Condition · ' + condition(spec) + '\n' + spec.url
      + (row.last_check_at ? '\nLast check · ' + displayTime(row.last_check_at) + ' (Bangkok) · ' + row.last_check : '')
      + (row.next_at ? '\nNext check due · ' + displayTime(row.next_at) + ' (Bangkok)' : '')
      + (row.retry_at ? '\nDelivery retry due · ' + displayTime(row.retry_at) + ' (Bangkok)' : '');
  }).join('\n\n') + (all.length > rows.length ? '\n\nSee assistant status for more watch history.' : '');
}

export function previewWatchStop(record) {
  return { action: { op: 'research.watch_stop', id: record.id },
    description: 'Stop watching “' + record.spec.label + '” [' + record.id + '] at ' + record.spec.url + '.' };
}

export async function previewWatch(state, action, request, at, research, now) {
  if (action.op === 'research.watch_stop') {
    const record = state.watches?.[action.id];
    const references = request.match(/\bwatch-[a-f0-9]{16}\b/gu) ?? [];
    if (!record || !activeWatch(state, record, at) || references.length !== 1 || references[0] !== action.id
      || !/\b(?:stop|cancel)\b/iu.test(request)) {
      return { reply: 'Give the exact active watch reference shown in your conditional watches to stop it.' };
    }
    return previewWatchStop(record);
  }
  const spec = specFrom(action, request);
  const recipient = state.settings.destination;
  if (!privateRecipient(recipient)) return { reply: 'Select a private Telegram or WhatsApp notification conversation first.' };
  const previous = Object.values(state.watches ?? {}).filter(record => visible(record, at) && sameWatch(record, spec, recipient));
  const existing = previous.find(record => activeWatch(state, record, at));
  if (existing) return { reply: duplicateReply(existing) };
  let baselineAt;
  if (spec.lower) {
    const observation = await Promise.resolve().then(() => research.checkWatch({ spec, startedAt: at })).catch(() => null);
    const observed = observation?.value;
    const current = now();
    if (!(observation?.checkedAt >= at) || observation.checkedAt > current || !(observation.freshUntil > current)
      || !Number.isSafeInteger(observed?.amount) || observed.amount < 0 || !watchCurrencies.includes(observed.currency)) {
      return { reply: 'I could not verify a current in-stock price from that exact listing. A price-drop watch needs a supported public listing with a verifiable starting price.' };
    }
    Object.assign(spec, { currency: observed.currency, amount: observed.amount });
    baselineAt = observation.checkedAt;
  }
  return { action, watch: { spec, recipient, previousId: previous.at(-1)?.id ?? null, baselineAt },
    description: 'Watch “' + spec.label + '” at ' + spec.url + ' for ' + condition(spec)
      + (baselineAt ? ' (checked ' + displayTime(baselineAt) + ' Bangkok)' : '')
      + '. Check when the service is running, then every three hours for up to 30 days. One verified alert will go to your configured private '
      + recipient.channel + ' conversation.' };
}

export function applyWatch(state, proposal, at) {
  if (proposal.action.op === 'research.watch_stop') {
    const record = state.watches?.[proposal.action.id];
    if (!record || !activeWatch(state, record, at)) return 'That watch is no longer active.';
    record.stoppedAt = at;
    const job = deliveryFor(state, record);
    if (job?.status === 'retry') finishDelivery(state, job, 'skipped', at);
    addHistory(state, at, proposal.action.op, record.id);
    return 'Stopped “' + record.spec.label + '” [' + record.id + '].';
  }
  const { spec, recipient, previousId, baselineAt } = proposal.watch;
  if (!matchesWorkflowDestination(recipient, state.settings.destination)) {
    return 'The private notification destination changed after the preview. Ask for a fresh preview.';
  }
  state.watches ??= {};
  for (const record of Object.values(state.watches)) if (!visible(record, at)) delete state.watches[record.id];
  const watching = Object.values(state.watches).filter(record => activeWatch(state, record, at));
  const duplicate = watching.find(record => sameWatch(record, spec, recipient));
  if (duplicate) return duplicateReply(duplicate);
  const latest = Object.values(state.watches).findLast(record => sameWatch(record, spec, recipient));
  if (latest && latest.id !== previousId) {
    return 'Another approval created this watch [' + latest.id + ']. Ask for a fresh preview to start a new one.';
  }
  if (watching.length >= 5) return 'You can have up to five active conditional watches. Stop one before adding another.';
  if (Object.keys(state.watches).length >= 150) return 'The recent watch history is full. Please try again after older watches age out.';
  const record = { id: id('watch'), spec, recipient, startedAt: at, expiresAt: addSeconds(at, watchLifetime), nextAt: at };
  if (baselineAt) record.baselineAt = baselineAt;
  state.watches[record.id] = record;
  addHistory(state, at, proposal.action.op, record.id);
  return 'Watching “' + spec.label + '” [' + record.id + '] for ' + condition(spec) + '.';
}

export function watchAlert(record, observation) {
  const { spec } = record;
  const fact = spec.kind === 'price' ? 'Listed in stock at ' + money(spec.currency, observation.value.amount)
    : spec.kind === 'availability' ? 'Listed in stock'
      : 'Listed as published ' + displayTime(observation.value.publishedAt) + ' (Bangkok)';
  return 'Watch matched · ' + spec.label + ' [' + record.id + ']\n' + fact + '\n' + spec.url
    + '\nChecked ' + displayTime(observation.checkedAt) + ' (Bangkok)';
}
