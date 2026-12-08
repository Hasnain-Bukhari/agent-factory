#!/usr/bin/env node
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createAgent } from './src/agent.mjs';
import { controlBackground, runBackgroundWorker } from './src/background-channels.mjs';
import { briefingSchedules } from './src/briefing.mjs';
import { connectCalendar, createCalendar } from './src/calendar.mjs';
import { calendarSelection, createSelectedCalendar, setCalendarProvider, withCalendarWriteLock } from './src/calendar-selection.mjs';
import { connectGmail, createGmail } from './src/gmail.mjs';
import { channelNames, runChannelService } from './src/channel-service.mjs';
import { runChannelSetup } from './src/channel-setup.mjs';
import { calendarCredentials, gmailCredentials, outlookCalendarCredentials, outlookTestCredentials,
  saveCalendarCredentials, saveGmailCredentials, saveOutlookCalendarCredentials, saveOutlookTestCredentials, whatsappLinkAvailable } from './src/channels.mjs';
import { inspectCoordination } from './src/coordination.mjs';
import { createCodexProvider } from './src/model.mjs';
import { connectOutlookCalendar, createOutlookCalendar } from './src/outlook-calendar.mjs';
import { runOutlookTestSetup } from './src/outlook-test-setup.mjs';
import { createResearch } from './src/research.mjs';
import { weeklyWorkflowId } from './src/routines.mjs';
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
    case 'setup-outlook-test':
      return runOutlookTestSetup({ calendarName: option('--calendar'), clientId: option('--client-id'), tenant: option('--tenant'),
        whatsappLinked: whatsappLinkAvailable, readCredentials: outlookTestCredentials, saveCredentials: saveOutlookTestCredentials });
    case 'whatsapp-setup':
    case 'telegram-setup': {
      const channel = action.split('-')[0];
      if (argumentsFor.length) throw new Error(`Run npm run ${channel}:setup without arguments for private verification.`);
      return runChannelSetup(channel);
    }
    case 'gmail-connect': {
      const clientFile = option('--client');
      if (!clientFile) throw new Error('Supply the location of your Google Desktop OAuth client file with --client.');
      await connectGmail({ clientFile, repositoryDir: repository, saveCredentials: saveGmailCredentials });
      console.log('Gmail consent is saved in macOS Keychain.');
      return;
    }
    case 'help':
      console.log('Personal Assistant · npm run init | npm run chat | npm run status | npm run channels:start | npm run channels:stop | npm run serve | npm run calendar:use -- google|outlook|none | npm run setup:outlook-test');
      return;
    default:
      if (!['init', 'chat', 'status', 'serve', 'calendar-connect', 'calendar-outlook-connect', 'calendar-use',
        'channels-start', 'channels-stop', 'channels-worker'].includes(action)) {
        throw new Error('Unknown action. Run node personal-assistant.mjs help.');
      }
  }

  const target = await canonicalTarget(memoryDir);
  const relative = path.relative(repository, target).split(path.sep);
  const insideRepo = relative[0] !== '..';
  if (insideRepo && !(relative[0] === 'agents' && relative[1] === 'personal-assistant-agent' && relative[2] === 'memory')) {
    throw new Error('Use the Personal Assistant memory namespace or a directory outside this repository.');
  }
  const selection = action === 'serve' ? (option('--channel') ?? (argumentsFor.includes('--channel') ? '' : 'all')) : argumentsFor[0];
  if ((action === 'serve' || action.startsWith('channels-')) && !['all', ...channelNames].includes(selection)) {
    throw new Error('Choose telegram, whatsapp, or all channels.');
  }
  if (action === 'channels-start' || action === 'channels-stop') {
    const operation = action === 'channels-start' ? 'start' : 'stop';
    const result = await controlBackground({ directory: target, entry: fileURLToPath(import.meta.url), operation, selection });
    if (operation === 'start') console.log('Personal Assistant is running in the background on ' + result.active.join(' and ') + '.');
    else if (result.stopped.length) console.log('Stopped accepting new requests on ' + result.stopped.join(' and ') + '. In-flight work can finish.');
    else console.log('The selected Personal Assistant channels are already stopped in the background.');
    return;
  }
  const store = createStore(target);
  const outlookLock = operation => withLock(path.join(target, 'outlook-credential.lock'), operation);
  if (action !== 'channels-worker') await store.init();
  if (action === 'calendar-use') {
    const selected = argumentsFor[0];
    await setCalendarProvider(store, selected);
    console.log(selected === 'none' ? 'Calendar is disabled. Local planning and standalone reminders are available.'
      : (selected === 'google' ? 'Google Calendar' : 'Outlook Calendar') + ' is selected. A connection is required to read or schedule events.');
    return;
  }
  if (action === 'calendar-connect') {
    const clientFile = option('--client');
    if (!clientFile) throw new Error('Supply the location of your Google Desktop OAuth client file with --client.');
    await connectCalendar({ clientFile, repositoryDir: repository,
      saveCredentials: credentials => withCalendarWriteLock(store, () => saveCalendarCredentials(credentials)) });
    console.log('Google Calendar consent is saved in macOS Keychain.');
    return;
  }
  if (action === 'calendar-outlook-connect') {
    await connectOutlookCalendar({ clientId: option('--client-id'), tenant: option('--tenant'),
      saveCredentials: credentials => withCalendarWriteLock(store, () => outlookLock(() => saveOutlookCalendarCredentials(credentials))) });
    console.log('Outlook Calendar consent is saved in macOS Keychain. Run npm run calendar:use -- outlook to select it.');
    return;
  }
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
      calendar_provider: calendarSelection(state.settings),
      briefing_time: briefings.morning?.time ?? null, delivery_channel: state.settings.destination?.channel ?? null,
      briefing_schedules: Object.fromEntries(Object.entries(briefings).map(([kind, { time, weekday, status }]) =>
        [kind, kind === 'weekly' ? { time, weekday, status: status ?? 'active', workflow: weeklyWorkflowId } : { time, weekday }])),
      pending_tasks: state.tasks.filter(task => task.status === 'pending').length,
      active_notes: state.notes.filter(note => !note.archived).length,
      pending_reminders: state.reminders.filter(reminder => reminder.status === 'pending').length,
      calendar_actions_needing_review: Object.values(state.calendarWrites ?? {}).filter(job => job.status === 'open')
        .map(({ key, origin, op, updatedAt, provider }) => ({ reference: key, channel: origin.split(':')[0], operation: op,
          provider: provider ?? 'google', updated_at: updatedAt })),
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

  const calendar = createSelectedCalendar({ store, google: createCalendar({ readCredentials: calendarCredentials }),
    outlook: createOutlookCalendar({ readCredentials: outlookCalendarCredentials, rotateCredentials: (previous, updated) => outlookLock(() => {
      const current = outlookCalendarCredentials();
      if (current?.grant_id === previous.grant_id && current.refresh_token === previous.refresh_token) saveOutlookCalendarCredentials(updated);
    }) }) });
  const gmail = createGmail({ readCredentials: gmailCredentials });
  const provider = createCodexProvider();
  const research = createResearch({ provider });
  const agent = createAgent({ store, calendar, gmail, research, provider });
  const service = { store, agent, calendar, gmail, research, selection };
  if (action === 'serve') return runChannelService(service);
  if (action === 'channels-worker') return runBackgroundWorker(service);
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
