import { CalendarError } from './calendar.mjs';
import { connectOutlookCalendar, createOutlookCalendar } from './outlook-calendar.mjs';
import { dateKey, shiftDay, windowFor } from './time.mjs';

export async function runOutlookTestSetup({ calendarName, clientId, tenant, whatsappLinked, readCredentials, saveCredentials,
  fetchImpl, launch, serverFactory, clock = () => new Date(), report = console.log }) {
  if (typeof calendarName !== 'string' || !calendarName.trim() || calendarName.length > 120 || calendarName.startsWith('--')
    || /[\p{Cc}\p{Cf}]/u.test(calendarName)) {
    throw new CalendarError('Choose your dedicated Outlook test calendar by exact name with --calendar. Create a separate calendar in Outlook first if needed.');
  }
  report(whatsappLinked() ? 'WhatsApp link found in this assistant’s Keychain settings.'
    : 'WhatsApp link missing. Use npm run whatsapp:setup to link this assistant, then rerun this check.');
  report('This check reads Outlook calendar data. WhatsApp validation uses local settings.');

  const read = () => {
    try { return readCredentials(); } catch { return null; }
  };
  const connect = async previous => {
    const id = clientId ?? previous?.client_id;
    if (!id) throw new CalendarError('First register a Microsoft Entra public desktop app with Calendars.ReadBasic and http://localhost/oauth. Rerun with --client-id YOUR_APPLICATION_ID.');
    await connectOutlookCalendar({ clientId: id, tenant: tenant ?? previous?.tenant, readOnly: true,
      saveCredentials, fetchImpl, launch, serverFactory });
  };
  const calendar = createOutlookCalendar({ readOnly: true, readCredentials: read, fetchImpl,
    rotateCredentials(previous, rotated) {
      const current = read();
      if (current?.grant_id === previous.grant_id && current.refresh_token === previous.refresh_token) return saveCredentials(rotated);
    }
  });
  const previous = read();
  const reconnect = previous?.read_only !== true || clientId !== undefined && previous.client_id !== clientId
    || tenant !== undefined && previous.tenant !== tenant;
  if (reconnect) await connect(previous);
  const today = dateKey(clock());
  const end = shiftDay(today, 7);
  const window = windowFor(today, end);
  let count;
  try { count = await calendar.checkTestCalendar(calendarName, window); }
  catch (error) {
    if (!error.disconnected || reconnect) throw error;
    await connect(previous);
    count = await calendar.checkTestCalendar(calendarName, window);
  }
  report('Outlook test calendar “' + calendarName + '” verified. Read ' + count + (count === 1 ? ' event' : ' events')
    + ' from ' + today + ' through ' + shiftDay(end, -1) + ' (Bangkok).');
}
