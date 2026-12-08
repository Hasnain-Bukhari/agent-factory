import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { channelLinkState, createTelegramClient, createWhatsAppClient, saveChannelBinding } from './channels.mjs';

async function promptForKey(label) {
  if (!process.stdin.isTTY || !process.stderr.isTTY) throw new Error('Run setup in an interactive terminal for hidden credential entry.');
  process.stderr.write(label + ' (input hidden): ');
  const terminal = createInterface({ input: process.stdin, output: new Writable({ write(_chunk, _encoding, done) { done(); } }),
    terminal: true, historySize: 0 });
  try {
    return await new Promise(resolve => {
      terminal.once('line', resolve);
      terminal.once('close', () => resolve(''));
      terminal.once('SIGINT', () => terminal.close());
    });
  } finally {
    terminal.close();
    process.stderr.write('\n');
  }
}

const providers = {
  telegram: { name: 'Telegram', label: 'Telegram bot token', format: /^\d{1,20}:[a-zA-Z0-9_-]{1,200}$/, client: createTelegramClient,
    chat: 'your dedicated bot’s private Telegram chat' },
  whatsapp: { name: 'WhatsApp', label: 'WhatsApp Personal Agent API key', format: /^[!-~]{1,2048}$/, client: createWhatsAppClient,
    chat: 'this Personal Agent’s private WhatsApp chat' }
};

export async function runChannelSetup(channel, { linkState = () => channelLinkState(channel), readKey = promptForKey,
  saveBinding = binding => saveChannelBinding(channel, binding), report = console.log, fetchImpl = fetch, wait = delay,
  clock = Date.now, signal } = {}) {
  const { name, label, format, client: createClient, chat } = providers[channel];
  const existing = linkState();
  if (existing === 'linked') return report(`This assistant already has a ${name} link in macOS Keychain.`);
  if (existing !== 'missing') throw new Error(`This assistant has an incomplete ${name} link in macOS Keychain. Existing settings were preserved.`);

  const credential = (await readKey(label)).trim();
  if (!format.test(credential)) throw new Error(`Enter the ${label} in the hidden terminal prompt.`);
  const client = createClient({ credential, fetchImpl, enrollment: true });
  await client.checkEnrollment?.(signal);
  const code = 'Link PA ' + randomBytes(16).toString('hex');
  const issued = Math.floor(clock() / 1000);
  const deadline = signal ?? AbortSignal.timeout(120_000);
  let cursor;
  try {
    while (!deadline.aborted) {
      const started = performance.now();
      const pending = client.poll(cursor, deadline);
      if (cursor === undefined) {
        report(`Send this code as a new message in ${chat} within two minutes.`);
        report(code);
        cursor = null;
      }
      const batch = await pending;
      const latest = Math.floor(clock() / 1000) + 5;
      const owners = new Set(batch.messages.filter(message => message.text === code
        && (channel !== 'telegram' || message.timestamp >= issued && message.timestamp <= latest)).map(message => message.ownerId));
      if (owners.size > 1) throw new Error(`${name} returned conflicting sender identities. Run setup again.`);
      if (owners.size === 1 && !deadline.aborted) {
        if (linkState() !== 'missing') throw new Error(`The ${name} link changed during setup. Existing settings were preserved.`);
        saveBinding({ owner: [...owners][0], credential });
        return report(`Private ${name} link verified and saved in macOS Keychain.`);
      }
      cursor = batch.cursor ?? null;
      // Stay below WhatsApp's 15-polls-per-minute limit when updates arrive immediately.
      await wait(Math.max(0, 4_100 - (performance.now() - started)), undefined, { signal: deadline });
    }
  } catch (error) {
    if (!deadline.aborted) throw error;
  }
  throw new Error(`No matching private ${name} message arrived in time. Run npm run ${channel}:setup and send the new code.`);
}
