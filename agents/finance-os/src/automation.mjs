import { processDueAutomations } from './finance.mjs';
import { readStore, updateStore } from './storage.mjs';

export function localDate(store, at = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: store.preferences.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

export async function runDueAutomations(dataDir, keys, at = new Date()) {
  const store = await readStore(dataDir, keys);
  const today = localDate(store, at);
  const preview = structuredClone(store);
  const previewResult = processDueAutomations(preview, today);
  if (JSON.stringify(preview) === JSON.stringify(store)) return { store, result: previewResult };
  return updateStore(dataDir, keys, next => processDueAutomations(next, today));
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
