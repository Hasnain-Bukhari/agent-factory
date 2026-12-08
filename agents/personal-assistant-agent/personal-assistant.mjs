#!/usr/bin/env node
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createAgent } from './src/agent.mjs';
import { briefingSchedules } from './src/briefing.mjs';
import { connectCalendar, createCalendar } from './src/calendar.mjs';
import { connectGmail, createGmail } from './src/gmail.mjs';
import { calendarCredentials, configuredChannels, gmailCredentials, pollChannel, saveCalendarCredentials, saveGmailCredentials, setupChannel } from './src/channels.mjs';
import { inspectCoordination } from './src/coordination.mjs';
import { createCodexProvider } from './src/model.mjs';
import { createResearch } from './src/research.mjs';
import { weeklyWorkflowId } from './src/routines.mjs';
import { createScheduler } from './src/scheduler.mjs';
import { createStore, withLock } from './src/storage.mjs';
import { inspectWatches } from './src/watches.mjs';

const directory = fileURLToPath(new URL('.', import.meta.url));
const repository = await realpath(path.join(directory, '..', '..'));
const memoryDir = process.env.PERSONAL_ASSISTANT_MEMORY_DIR ? path.resolve(process.env.PERSONAL_ASSISTANT_MEMORY_DIR) : path.join(directory, 'memory');
const argumentsFor = process.argv.slice(3);

function option(flag) {
  const index = argumentsFor.indexOf(flag);
  return index === -1 ? undefined : argumentsFor[index + 1];
}

async function serve(store, agent, calendar, gmail, research) {
  const channels = configuredChannels();
  const selection = option('--channel');
  if (selection && !['telegram', 'whatsapp'].includes(selection)) throw new Error('Choose telegram or whatsapp.');
  const entries = Object.entries(channels).filter(([key]) => !selection || key === selection);
  if (!entries.length) throw new Error('Set up a private Telegram or WhatsApp account first.');
  return withLock(path.join(store.directory, 'service.lock'), async () => {
    const send = Object.fromEntries(entries.map(([channel, { client, owner }]) => [channel, {
      ownerId: owner,
      send: text => client.send(owner, text, undefined, true)
    }]));
    const scheduler = createScheduler({ store, calendar, gmail, research, send });
    await scheduler.recover();
    const stopping = new AbortController();
    const stop = () => stopping.abort();
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    const signal = stopping.signal;
    const pollers = entries.map(([channel, { client, owner }]) => pollChannel({ channel, owner, client, store, agent, signal }));
    console.log('Personal Assistant is listening on ' + entries.map(([channel]) => channel).join(' and ') + '.');
    let researchTick;
    try {
      while (!signal.aborted) {
        researchTick ??= scheduler.tickResearch()
          .catch(() => console.error('The scheduler could not verify its latest research tick. Check assistant status.'))
          .finally(() => { researchTick = null; });
        try { await scheduler.tick(); }
        catch { console.error('The scheduler could not verify its latest tick. Check assistant status.'); }
        await delay(5000, null, { signal }).catch(() => {});
      }
    } finally {
      stopping.abort();
      await Promise.allSettled([...pollers, researchTick]);
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
    }
  }, 0);
}

async function canonicalTarget(file) {
  try { return await realpath(file); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return path.join(await canonicalTarget(path.dirname(file)), path.basename(file));
  }
}

async function main() {
  const action = process.argv[2] || 'help';
  switch (action) {
    case 'telegram-setup':
    case 'whatsapp-setup': {
      const channel = action.split('-')[0];
      const ownerId = option('--owner-id');
      if (!ownerId) throw new Error('Supply the private account identifier with --owner-id.');
      setupChannel(channel, ownerId);
      console.log('Private ' + channel + ' settings verified in macOS Keychain.');
      return;
    }
    case 'calendar-connect': {
      const clientFile = option('--client');
      if (!clientFile) throw new Error('Supply the location of your Google Desktop OAuth client file with --client.');
      await connectCalendar({ clientFile, repositoryDir: repository, saveCredentials: saveCalendarCredentials });
      console.log('Google Calendar consent is saved in macOS Keychain.');
      return;
    }
    case 'gmail-connect': {
      const clientFile = option('--client');
      if (!clientFile) throw new Error('Supply the location of your Google Desktop OAuth client file with --client.');
      await connectGmail({ clientFile, repositoryDir: repository, saveCredentials: saveGmailCredentials });
      console.log('Gmail consent is saved in macOS Keychain.');
      return;
    }
    case 'help':
      console.log('Personal Assistant · npm run init | npm run chat | npm run status | npm run serve');
      return;
    default:
      if (!['init', 'chat', 'status', 'serve'].includes(action)) throw new Error('Unknown action. Run node personal-assistant.mjs help.');
  }

  const target = await canonicalTarget(memoryDir);
  const relative = path.relative(repository, target).split(path.sep);
  const insideRepo = relative[0] !== '..';
  if (insideRepo && !(relative[0] === 'agents' && relative[1] === 'personal-assistant-agent' && relative[2] === 'memory')) {
    throw new Error('Use the Personal Assistant memory namespace or a directory outside this repository.');
  }
  const store = createStore(target);
  await store.init();
  if (action === 'init') {
    console.log('Personal Assistant storage is ready.');
    return;
  }
  if (action === 'status') {
    const state = await store.read();
    const started = Object.entries(state.channels).map(([scope, source]) => ({
      channel: scope.split(':')[0], messages_needing_review: Object.values(source.claims).filter(item => ['started', 'unverified'].includes(item.status)).length
    }));
    const delivery = Object.values(state.deliveries).slice(-20)
      .map(({ kind, subject, status, createdAt, researchOutcome, briefingKind, briefingOutcome, attempts, retryAt }) => ({
        kind, subject, status, createdAt, research_outcome: researchOutcome,
        briefing_kind: kind === 'briefing' ? briefingKind ?? 'morning' : undefined, briefing_outcome: briefingOutcome,
        attempts: briefingKind === 'weekly' ? attempts : undefined,
        retry_at: briefingKind === 'weekly' && status === 'retry' ? retryAt : undefined
      }));
    const briefings = briefingSchedules(state.settings);
    console.log(JSON.stringify({
      agent_name: state.settings.agent_name ?? 'Personal Assistant',
      timezone: 'Asia/Bangkok',
      briefing_time: briefings.morning?.time ?? null, delivery_channel: state.settings.destination?.channel ?? null,
      briefing_schedules: Object.fromEntries(Object.entries(briefings).map(([kind, { time, weekday, status }]) =>
        [kind, kind === 'weekly' ? { time, weekday, status: status ?? 'active', workflow: weeklyWorkflowId } : { time, weekday }])),
      pending_tasks: state.tasks.filter(task => task.status === 'pending').length,
      active_notes: state.notes.filter(note => !note.archived).length,
      pending_reminders: state.reminders.filter(reminder => reminder.status === 'pending').length,
      calendar_actions_needing_review: Object.values(state.calendarWrites ?? {}).filter(job => job.status === 'open')
        .map(({ key, origin, op, updatedAt }) => ({ reference: key, channel: origin.split(':')[0], operation: op, updated_at: updatedAt })),
      gmail_sends_needing_review: Object.values(state.emailSends ?? {}).filter(job => ['sending', 'uncertain'].includes(job.status))
        .map(({ id, origin, at }) => ({ draft: id, channel: origin.split(':')[0], started_at: at })),
      tracked_gmail_replies: Object.values(state.emailTracks ?? {}).filter(record => !record.closedAt).length,
      gmail_alert_issue: state.settings.emailAlertIssue ?? null,
      active_research_schedules: Object.values(state.researchSchedules ?? {}).filter(record => !record.stoppedAt).length,
      conditional_watches: inspectWatches(state, new Date().toISOString()),
      agent_connections: inspectCoordination(state, new Date().toISOString()),
      channels: started, recent_deliveries: delivery
    }, null, 2));
    return;
  }

  const calendar = createCalendar({ readCredentials: calendarCredentials });
  const gmail = createGmail({ readCredentials: gmailCredentials });
  const provider = createCodexProvider();
  const research = createResearch({ provider });
  const agent = createAgent({ store, calendar, gmail, research, provider });
  if (action === 'serve') return serve(store, agent, calendar, gmail, research);
  const message = option('--message');
  if (argumentsFor.includes('--message')) {
    if (!message?.trim()) throw new Error('Supply a text request after --message.');
    console.log(await agent.reply(message));
    return;
  }
  const reader = createInterface({ input: process.stdin, output: process.stdout, terminal: Boolean(process.stdin.isTTY) });
  if (process.stdin.isTTY) {
    console.log('Personal Assistant · Press Ctrl+D to exit.');
    reader.setPrompt('You: ');
    reader.prompt();
  }
  for await (const line of reader) {
    if (line.trim()) console.log(await agent.reply(line));
    if (process.stdin.isTTY) reader.prompt();
  }
}

try {
  await main();
} catch (error) {
  console.error(error.code ? 'The assistant could not access a required local resource.' : error.message);
  process.exitCode = 1;
}
