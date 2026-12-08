import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { configuredChannels, pollChannel } from './channels.mjs';
import { createScheduler } from './scheduler.mjs';
import { withLock } from './storage.mjs';

export const channelNames = ['telegram', 'whatsapp'];

export async function runChannelService({ store, agent, calendar, gmail, research, selection = 'all', control, ready, startupSignal }) {
  return withLock(path.join(store.directory, 'service.lock'), async () => {
    const channels = {};
    const pollers = new Map();
    const stopping = new AbortController();
    const signal = stopping.signal;
    const active = channel => pollers.has(channel) && !pollers.get(channel).controller.signal.aborted;
    const activeNames = () => channelNames.filter(active);
    const selectedNames = choice => choice === 'all' ? channelNames : [choice];
    const send = Object.fromEntries(channelNames.map(channel => [channel, {
      get ownerId() { return active(channel) && !signal.aborted ? channels[channel].owner : undefined; },
      // A delivery claimed before a channel was stopped may finish while it drains.
      send: text => channels[channel].client.send(channels[channel].owner, text, undefined, true)
    }]));
    const scheduler = createScheduler({ store, calendar, gmail, research, send });

    function configuredFor(choice) {
      if (selectedNames(choice).some(channel => !channels[channel])) {
        for (const [channel, settings] of Object.entries(configuredChannels())) channels[channel] ??= settings;
      }
      const wanted = selectedNames(choice).filter(channel => channels[channel]);
      if (!wanted.length) {
        throw new Error(choice === 'all' ? 'Set up a private Telegram or WhatsApp account first.' : `Run npm run ${choice}:setup before starting this channel.`);
      }
      return wanted;
    }

    function start(wanted) {
      if (signal.aborted) throw new Error('The background worker is still stopping. Try again shortly.');
      if (wanted.some(channel => pollers.has(channel) && !active(channel))) {
        throw new Error('A selected channel is still finishing in-flight work. Try again shortly.');
      }
      for (const channel of wanted.filter(channel => !active(channel))) {
        const controller = new AbortController();
        const { client, owner } = channels[channel];
        const done = pollChannel({ channel, owner, client, store, agent, signal: AbortSignal.any([signal, controller.signal]) })
          .finally(() => pollers.delete(channel));
        pollers.set(channel, { controller, done });
      }
      return activeNames();
    }

    function stop(choice) {
      const stopped = selectedNames(choice).filter(active);
      for (const channel of stopped) pollers.get(channel).controller.abort();
      const remaining = activeNames();
      if (!remaining.length) stopping.abort();
      return { stopped, active: remaining };
    }

    const shutdown = () => stopping.abort();
    let closeControl;
    let researchTick;
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    startupSignal?.addEventListener('abort', shutdown, { once: true });
    try {
      const wanted = configuredFor(selection);
      await scheduler.recover();
      closeControl = await control?.({ start: choice => start(configuredFor(choice)), stop });
      if (startupSignal?.aborted || signal.aborted) throw new Error('Background startup was interrupted.');
      const started = start(wanted);
      ready?.(started);
      console.log('Personal Assistant is listening on ' + started.join(' and ') + '.');
      while (!signal.aborted) {
        researchTick ??= scheduler.tickResearch()
          .catch(() => console.error('The scheduler could not verify its latest research tick. Check assistant status.'))
          .finally(() => { researchTick = null; });
        try { await scheduler.tick(); }
        catch { console.error('The scheduler could not verify its latest tick. Check assistant status.'); }
        await delay(5000, null, { signal }).catch(() => {});
      }
    } finally {
      shutdown();
      await Promise.allSettled([...pollers.values()].map(poller => poller.done).concat(researchTick));
      await closeControl?.();
      startupSignal?.removeEventListener('abort', shutdown);
      process.off('SIGINT', shutdown);
      process.off('SIGTERM', shutdown);
    }
  }, 0);
}
