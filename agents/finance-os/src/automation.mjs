import config from '../config.json' with { type: 'json' };
import { formatOverview, splitReport } from './chat.mjs';
import { enqueue, processDueAutomations, summarize } from './finance.mjs';
import { readStore, updateStore } from './storage.mjs';

export function localDate(store, at = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: store.preferences.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

export async function runDueAutomations(dataDir, keys, at = new Date()) {
  const store = await readStore(dataDir, keys);
  const preview = structuredClone(store);
  const previewResult = processScheduledWork(preview, at);
  if (JSON.stringify(preview) === JSON.stringify(store)) return { store, result: previewResult };
  return updateStore(dataDir, keys, next => processScheduledWork(next, at));
}

function processScheduledWork(store, at) {
  const today = localDate(store, at);
  const result = processDueAutomations(store, today);
  const monday = new Date(`${today}T00:00:00Z`);
  if (monday.getUTCDay() !== 1) return result;
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: store.preferences.timezone, hour: '2-digit', hourCycle: 'h23' }).format(at));
  if (hour < 10) return result;

  const channels = config.weekly_report_channels.filter(channel => !store.notification_outbox.some(item => item.channel === channel && item.metadata?.weekly_report_date === today));
  if (!channels.length) return result;
  const daysBefore = days => new Date(monday.getTime() - days * 86_400_000).toISOString().slice(0, 10);
  const summary = summarize(store, 'overview', { from: daysBefore(7), to: daysBefore(1) });
  const report = formatOverview(summary, { weekly: true, defaultCurrency: store.preferences.currency });
  for (const [index, part] of splitReport(report).entries()) enqueue(store, `weekly:${today}:${index}`, channels, part, { weekly_report_date: today });
  return result;
}

export async function pendingNotifications(dataDir, keys, channel) {
  const store = await readStore(dataDir, keys);
  return store.notification_outbox.filter(item => item.channel === channel && !item.sent_at).map(item => ({ ...item }));
}

export async function markNotificationSent(dataDir, keys, id) {
  return updateStore(dataDir, keys, store => {
    const item = store.notification_outbox.find(entry => entry.id === id);
    if (!item) throw new Error('Notification no longer exists.');
    if (!item.sent_at) item.sent_at = new Date().toISOString();
    return item;
  });
}

export async function notificationTarget(dataDir, keys, channel) {
  const store = await readStore(dataDir, keys);
  return store.preferences.channel_targets[channel] || null;
}
