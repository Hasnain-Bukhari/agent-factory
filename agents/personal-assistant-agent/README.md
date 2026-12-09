# Personal Assistant Agent

A personal assistant that runs on your Mac for a single owner. It manages tasks, notes, reminders, administrative deadlines and trips. Ask for a daily plan, get morning, evening or weekly briefings, or research a public topic and watch a supported listing for changes.

Start in local chat. You can use one primary calendar from Google or Outlook, or work with local planning alone. Gmail and private messaging through Telegram or WhatsApp Personal Agent are optional. An approved Interview Preparation handoff adds planned minutes to the local daily plan and can support precise Calendar conflict checks. Practice delegation in the standalone CLI saves local drafts.

## Start on your Mac

Install Node.js 22 or later and Codex CLI, then sign in to Codex with your ChatGPT account. The assistant uses that saved sign-in for model-backed requests. The project has no package dependencies.

Open a terminal in your Agent Factory checkout and run the following commands. Initialization creates the assistant's local store. The next two commands save a sample task and read it back in a fresh chat process.

~~~sh
cd agents/personal-assistant-agent
npm run init
npm run chat -- --message "Add a high-priority task to review my sample checklist"
npm run chat -- --message "Show my daily plan"
~~~

The daily plan includes the sample task and shows Calendar as unavailable until you connect it. Use `npm run chat` for an interactive conversation, `npm run chat -- --message` for one request, and `npm run status` to inspect schedules, source availability and recent delivery outcomes.

## Try a request

- “Add a high-priority task to renew my insurance before next Friday. Remind me three days before.”
- “Remember that I prefer morning flights.” Later, “What did I say about flight times?”
- “I finished renewing my insurance.” Then, “What’s on my list today?”
- “Remind me every three months to clean the air conditioner.”
- “Am I free on Friday from 7 to 8 PM?” or “Put dinner on my calendar Friday at 7 PM.”
- “Give me today’s briefing.” or “Set my morning briefing for 8 AM.”
- “Call yourself Maple.” Later, “What is your name?”

Times use Asia/Bangkok. A date-only task is due through the end of that day. A reminder without a time defaults to 9 AM, and a timed Calendar event without a duration proposes one hour. For an approval, use the exact confirm or decline code in your next message in the same conversation within ten minutes.

## Connect private messaging

Use a dedicated bot or Personal Agent for this assistant. You can configure either channel or both.

1. For Telegram, create a dedicated bot through BotFather. Run `npm run telegram:setup` and paste its bot token into the hidden terminal prompt. [Telegram bot setup](https://core.telegram.org/bots/features#botfather)
2. For WhatsApp, run `npm run whatsapp:setup` and paste the Personal Agent API key from the assistant's WhatsApp chat info into the hidden terminal prompt. [WhatsApp Agent Platform developer manual](https://www.whatsapp.com/developer/WhatsApp-Agent-Platform-Developer-Manual.pdf)
3. Within two minutes, send the displayed code as a new message in that bot's or agent's private chat. The assistant saves the verified owner and credential together in macOS Keychain. Setup reuses a previously saved link.
4. Start your preferred channel or both in the background using the commands below.
5. In the private channel where you want scheduled messages, say “Send my scheduled notifications here” and confirm it. This sets one destination across the agent. Replies to your requests still go back to the originating channel. Say “Turn off scheduled notifications” to stop scheduled delivery. Say “Turn off my morning briefing” to keep other reminders active.

Telegram and WhatsApp accept and send private text. The assistant ignores voice notes, audio, images, documents and their captions. Type your request as a separate message. Open Gmail directly to view email attachments.

| Channels | Start in the background | Stop |
| --- | --- | --- |
| WhatsApp | `npm run whatsapp:start` | `npm run whatsapp:stop` |
| Telegram | `npm run telegram:start` | `npm run telegram:stop` |
| All linked channels | `npm run channels:start` | `npm run channels:stop` |

The start commands return you to the terminal. Channels share one worker and scheduler, and starting a channel twice keeps one listener. Stopping a channel stops it from accepting new work. Requests and notifications already in progress can finish. The worker exits after the last channel drains. Background channels run while your Mac is awake and need to be started again after a reboot.

For troubleshooting, stop the background channels and run `npm run serve` in the terminal. Add `-- --channel whatsapp` or `-- --channel telegram` for one channel. Press `Ctrl+C` to stop the foreground service. Background startup and connection messages are written to `memory/.channels/worker.log` with the default memory location.

Reminders use the same scheduler for both channels. If your Mac sleeps or the process stops, the next run catches up pending reminders. Recurring reminders collapse multiple missed occurrences to one alert and keep their original cadence. If a send was interrupted after it may have reached the provider, the assistant records an uncertain outcome and avoids an automatic resend. Run `npm run status` to inspect recent delivery outcomes.

## Get personal briefings

- “Give me today’s briefing” shows today's selected calendar, priorities, near-term deadlines and reminders.
- “Give me my evening briefing” shows pending work, tasks completed today and tomorrow's calendar, deadlines, preparation tasks and reminders. With Gmail connected, it includes bounded counts of important inbox threads, inbox threads with no later sent reply, and expected replies due for follow-up. Use the email briefing for individual threads.
- “Give me my weekly briefing” shows task deadlines, administrative deadlines and renewals over the next seven Bangkok dates, including today, plus overdue work. Administrative document reference labels stay in individual obligation views.

Briefings show when Calendar or Gmail is unavailable or a view covers only part of the source. The evening and weekly views show a limited number of items per section.

Say “Set my morning briefing for 8 AM,” “Schedule my evening briefing for 7 PM,” or “Set my weekly briefing for Friday at 4 PM.” If you omit the day for a new weekly workflow, the preview uses your confirmed review day, then your last scheduled weekday, then Monday as a fallback. A time-only edit keeps the scheduled weekday. Each schedule is opt-in and uses your configured private notification destination while the service runs. Weekly changes use the workflow approval below. Ask “Show my briefing schedules” or “Turn off my evening briefing” to manage an individual schedule.

Each briefing can catch up for up to four hours on its scheduled Bangkok date. The scheduler skips empty briefings and repeats of the previous day's or week's content at the same destination. It retries provider rejections that explicitly permit retry, within the original delivery window. Stopping a schedule suppresses pending delivery and retry attempts. Run `npm run status` to inspect the schedules and recent outcomes.

## See today's daily plan

Ask “Show my daily plan” in local chat or either private messaging channel. The plan shows today's selected calendar, pending tasks due through today, undated high-priority tasks, pending reminders through today, administrative deadlines due or overdue, and active trips or dated itinerary items for the Bangkok date. Each section reports empty results, limits or unavailable reads. A separate task suggestion carries no scheduled time.

Ask “What’s my plan tomorrow?”, “What’s still pending for my trip?” or “What do I need to do before my flight?” for a shorter view. Related tasks, events and reminders appear together when their links are known.

Local chat also shows the approved Interview Preparation schedule for today when the snapshot is current, including the source, capture time and reference. A current handoff can report zero planned minutes. The local plan points to the conflict check for separately approved time blocks. Messaging directs you to local chat for this source. The plan is on demand and read-only.

## Discover a routine

Ask “Show new routine suggestions.” The assistant looks back over 28 Bangkok dates for on-demand weekly briefing requests recorded since this feature was installed. It treats several requests on one date as one occasion. If one weekday leads with at least three distinct dates and you have no weekly briefing scheduled, it shows the observed dates and suggests that weekday for a weekly review. The activity record contains dates only, and scheduled deliveries never count as requests.

The same first suggestion can appear at the end of “Give me today’s briefing.” The assistant shows it once across local chat and both private channels, whether you first see it in the on-demand morning briefing or in routine review. Scheduled briefings omit suggestions. Ask “Show previously shown routine suggestions” to revisit a suggestion that still fits and see the setup options. Say “Dismiss routine-monday” using the reference shown to dismiss that weekday suggestion even if new evidence appears.

## Manage your preferred review day

Ask “What is my preferred weekly review day?” The reply labels an inferred day and shows the observed Bangkok dates. Say “Confirm Monday as my weekly review day” to save a current suggestion, or “My preferred weekly review day is Thursday” to specify a day directly or correct a saved day. Say “Decline weekly review suggestions” to opt out of suggestions about this preference.

The assistant learns only the weekday of a weekly review. It keeps the suggestion’s dated evidence and your feedback in its local store. This preference is separate from preferences you explicitly save as notes. The confirmed review day also fills in the weekday when you request a new weekly briefing workflow and omit the day. The preview still requires the workflow approval below.

## Manage a recurring weekly workflow

Set your private scheduled notification destination first. Say “Set up routine-monday at 9:30 AM” using the reference you were shown, or “Set my weekly briefing for Friday at 4 PM.” The preview shows the Bangkok schedule, first eligible occurrence, briefing contents and private destination. Use its exact confirmation code in your next message in the same conversation, within ten minutes.

Ask “Inspect my weekly briefing workflow” for the schedule and up to five recent occurrence results. Say “Pause my weekly briefing workflow,” “Change my weekly workflow to Friday at 10 AM,” “Resume my weekly briefing workflow” or “Stop my weekly briefing workflow.” Each change has its own approval. A paused workflow keeps its timing and can be edited while paused. Resuming starts at the next eligible time. Stopping or pausing suppresses pending occurrences and retries. A send already submitted to the messaging provider can still finish. If you change the shared notification destination, approve a workflow change to use the new conversation.

In local chat, ask “Show weekly briefing suggestions.” If your active briefing is on a different weekday from the review day you set in the past 28 Bangkok dates, the assistant shows both weekdays and when you set the preference. It offers a command to move the briefing while keeping the current time. The command opens the usual preview for your approval.

Each weekly occurrence has a persistent claim for its scheduled Bangkok date. The assistant makes up to three attempts per occurrence when the provider explicitly allows retry, within the original four-hour window and the same Bangkok date. Inspection shows a pending retry, rejection, or uncertain delivery. An uncertain occurrence stays claimed across restart and the assistant skips an automatic resend. Empty and unchanged briefings are skipped. The scheduler retains terminal claims for about one month.

## Choose a calendar

Run `npm run calendar:use -- google`, `npm run calendar:use -- outlook`, or `npm run calendar:use -- none`. Existing installations default to Google and retain their connection. Check the current choice with `npm run status`. With `none`, the personal calendar is available for local events, availability and reminders. Say “on my personal calendar” to use it while an external provider is selected. “Show travel milestones on my personal calendar” turns on the dated itinerary view.

Switching invalidates unconfirmed calendar previews. Previously saved event-linked reminders wait until their original connection is selected. Unresolved writes retain their original provider and account. Use a fresh confirmation to review one after switching back. Copy the full event reference from a current listing, including its provider and connection stamp. Relist an event if you have a reference from an older listing without a stamp.

## Connect Google Calendar

1. Enable Google Calendar API in a Google Cloud project, configure OAuth consent and download the JSON for a **Desktop app** OAuth client. Keep the file outside this repository. If the project is in testing mode, add your account as a test user. [Google OAuth client setup](https://developers.google.com/identity/protocols/oauth2/native-app)
2. Run `npm run calendar:connect -- --client` followed by the quoted path to that file. Sign in and approve Calendar access in the browser. The assistant saves the connection in macOS Keychain.
3. Select Google, then ask “What’s on my calendar tomorrow?” to check the connection.

Calendar reads, conflicts and suitable-time suggestions use your primary Google Calendar. The daily plan reports when Calendar is unavailable, and Interview Preparation conflict checks report incomplete coverage in that case. Try “Find a 45-minute slot Friday between 10 AM and 3 PM.” Date-only slot searches default to 9 AM–6 PM in Bangkok. Schedule views include Google's recurring occurrences and show references for disambiguation.

Try “Move Friday’s design review to 3 PM,” “Create a weekly review for four Mondays at 10 AM” or “Cancel just next Monday’s review.” Use the displayed confirmation code in your next message in the same conversation. If you send another request first, ask for a fresh preview. The assistant supports timed creation, title and time changes, and cancellation for personally organized events without guests. It supports one recurring occurrence or the whole series. Daily, weekly and monthly series creation is limited to 2–52 occurrences within one year. An entire series can be retimed or given a new repeat rule if it has yet to start, uses a simple Bangkok rule or is all-day, and has no exceptions. Shared calendar writes, invitations, and “this and following” edits remain outside scope. [Google Calendar access scopes](https://developers.google.com/workspace/calendar/api/auth)

Try “Remind me an hour before Friday’s review.” The assistant saves a local reminder after verifying the event. Before sending, it checks the event again. For an all-day event, the lead time is measured from midnight in Bangkok. A fixed reschedule, such as “Move the reminder to 8 PM,” replaces its relative timing.

If a write is interrupted, ask to retry its `cal-` reference from the original conversation. You can find unresolved references in `npm run status`. The assistant checks Google for the earlier result and requires current approval before it can write again. Connecting a new Google account or issuing new consent credentials invalidates pending Calendar approvals and prevents old links from acting on the new connection. Recreate affected preparation reminders after checking the connection.

## Connect Outlook Calendar

1. Register a Microsoft Entra **Mobile and desktop applications** public client for the account types you intend to use. Register `http://localhost/oauth` and grant the delegated Microsoft Graph `Calendars.ReadWrite` permission. The desktop flow requests offline access and uses PKCE without an application secret. Work or school accounts are subject to their tenant's consent rules. [Microsoft desktop app registration](https://learn.microsoft.com/en-us/entra/identity-platform/scenario-desktop-app-registration) · [Redirect URI rules](https://learn.microsoft.com/en-us/entra/identity-platform/reply-url)
2. Run `npm run calendar:outlook-connect -- --client-id YOUR_APPLICATION_ID`. For a specific Entra tenant, append `--tenant TENANT_ID`. Sign in and consent in the browser. Outlook and Google grants use separate macOS Keychain entries.
3. Run `npm run calendar:use -- outlook`, then ask “What’s on my calendar tomorrow?” or “Find a 45-minute slot Friday between 10 AM and 3 PM.”

Outlook supports reads, conflicts, availability, linked preparation reminders, and approved creation of personal timed events and bounded daily, weekly and monthly series. Choose the 28th or earlier for monthly recurrence. An all-day event from another timezone may appear as a timed interval in Bangkok so that conflict checks preserve its actual boundaries. Ask to verify an interrupted creation from its `cal-` reference. The assistant looks up the saved creation marker and keeps unverified submissions claimed.

Move or cancel an Outlook event in Outlook. The assistant refreshes linked reminders from that source. Assistant-side edits and cancellations remain gated until an approved live test calendar proves stale writes are rejected. [Microsoft Graph event creation](https://learn.microsoft.com/en-us/graph/api/calendar-post-events?view=graph-rest-1.0) · [Update event](https://learn.microsoft.com/en-us/graph/api/event-update?view=graph-rest-1.0) · [Delete event](https://learn.microsoft.com/en-us/graph/api/event-delete?view=graph-rest-1.0)

### Check an Outlook test calendar and your WhatsApp link

Use a dedicated, unshared Outlook calendar and supply its exact, unique name. For first-time consent, use a Microsoft Entra **Mobile and desktop applications** public client registered with `http://localhost/oauth` and delegated `Calendars.ReadBasic`. Supply its application ID. The setup check opens Microsoft sign-in when the separate test grant is missing or expired. Once saved, the application ID may be omitted on later runs. [Desktop app registration](https://learn.microsoft.com/en-us/entra/identity-platform/scenario-desktop-app-registration) · [Microsoft Graph calendar permissions](https://learn.microsoft.com/en-us/graph/api/user-list-calendars?view=graph-rest-1.0)

```sh
npm run setup:outlook-test -- --calendar "Personal Assistant Test" --client-id YOUR_APPLICATION_ID
```

The output reports whether this assistant's WhatsApp link is configured and gives the existing linking command if it is missing. Once Outlook verifies the selected calendar is non-default and unshared, the check reports the number of events returned for the next seven Bangkok dates. The check uses calendar metadata and that calendar's event times. The production calendar selection, assistant state, and bot process remain untouched. The WhatsApp result checks local configuration. Delivery requires a separate live exchange.

## Connect Gmail

1. Enable the Gmail API and create a dedicated Google Desktop OAuth client for Gmail. Keep the downloaded client file outside this repository. If the consent screen uses testing mode, add your Gmail account as a test user. [Google Desktop OAuth setup](https://developers.google.com/identity/protocols/oauth2/native-app)
2. Run `npm run gmail:connect -- --client` followed by the quoted path to that file. In the browser, grant Gmail read and send permissions. The assistant saves this grant separately from Calendar in macOS Keychain. [Gmail permission scopes](https://developers.google.com/workspace/gmail/api/auth/scopes)
3. Try “Search Gmail for subject:handover,” then “Summarize gmail:THREAD” using the returned reference. “Show important email,” “Show unanswered email” and “Give me an email briefing” provide bounded views. Important mail is marked important or starred in Gmail. Unanswered refers to recent inbox threads whose newest message is incoming.

Search displays up to eight matches. Thread excerpts come from up to six recent messages, using inline plain text or Gmail snippets. Summaries cite the message and supporting excerpt. Open the Gmail link for the full thread or attachments. The Codex provider receives selected excerpts when you request a summary, a generated draft or a suggested capture.

Try “Draft a reply to gmail:THREAD thanking them for the update.” Drafts stay in the assistant’s local store and are visible in their originating conversation for 30 days. Ask “Send draft DRAFT_REFERENCE” to see the exact sender, recipient, subject and message. Use the displayed confirmation code in your next message in that conversation, within ten minutes. Replies are plain text from the connected mailbox to the latest message’s single sender. Alternate reply addresses, reply-all, forwarding, new messages and attached files are outside this workflow.

If a send loses its result, ask “Verify draft DRAFT_REFERENCE” from the original conversation. The runtime checks Gmail Sent using the outgoing message identifier. Run `npm run status` for unresolved references. A possible send keeps its local claim across restarts and reconnections to the same mailbox. The assistant blocks further submissions to that reply target. If Gmail cannot verify it, inspect Sent in Gmail before deciding how to proceed.

Try “Suggest tasks and appointments from gmail:THREAD” or “Capture the handover deadline from gmail:THREAD.” A capture asks you to review the exact details and source excerpt. An approved deadline becomes a local task. An approved appointment uses the primary Calendar, checks for conflicts and adds zero guests.

Try “Track a reply to gmail:THREAD by Friday at 10 AM” for a thread whose latest message you sent to one person. Use “Show expected replies” or “Stop tracking reply REPLY_REFERENCE” to manage it. The assistant checks for a later message from that recipient in the same thread. You can independently enable or disable important-email alerts and expected-reply follow-up alerts. Both start off and use your configured private notification destination. Important alerts cover recent unread inbox mail flagged important or starred since you enabled alerts, looking back up to 24 hours. An expected-reply alert runs once per follow-up time and requires Gmail to verify that the reply is still outstanding. The assistant checks mail about once a minute while serving. Alerts include a thread link, keeping mail excerpts and subjects out of scheduled notifications.

## Track administrative deadlines

Try “Track my passport expiry for 30 June 2027. Use Home travel folder as the reference and remind me 30 days before.” You can track passports, visas, permits, insurance, memberships, subscriptions, warranties and other dated obligations. Use a short reference label of plain words. Keep identification numbers, links, file paths and document contents out of the conversation.

Say “Create preparation tasks for my passport expiry” to get a checklist of general steps, or supply up to eight short steps of your own. These are ordinary tasks. Use their IDs to set individual deadlines or mark them complete. Ask “List my administrative deadlines” or “Show my passport expiry” to inspect the record and its checklist. If titles match, use the returned `adm-` ID.

An advance reminder is optional and runs at 9 AM Bangkok on the requested number of days before the obligation date. If the service catches up late, it can send the reminder until the obligation date begins. To adjust the date, reference or lead time, ask to update the obligation. Say “Cancel my passport renewal reminder” to stop only the reminder. Mark the obligation complete when it is handled. That stops the linked alert and preserves the checklist and each task’s status. Live alerts use the configured private notification destination.

## Organize a trip

Try “Create a trip called Sample Singapore Weekend to Singapore from 12 to 14 February 2027.” Follow up with flights, hotel stays, room reservations, transportation and activities as you learn the details. Say “Move my return flight to the 15th” or “Remind me two hours before the Family Room checkout.” Supply destination-local times when you know them. An approximate activity time stays approximate. Use descriptive references such as “Airline receipt” or “Hotel confirmation folder.” Keep booking locators, ticket numbers, passenger identifiers, payment details and private links with the provider.

The sample itinerary uses Bangkok time. The flight and booking details are fictional.

| Date | Itinerary | Reference label |
| --- | --- | --- |
| 12 Feb, 09:00 | Outbound flight, recorded as already booked | Airline receipt |
| 12 Feb, 13:00 | Airport rail transfer, planned | Rail map |
| 12–14 Feb | Hotel stay, recorded as already booked | Hotel confirmation folder |

Ask “Create preparation tasks for my Sample Singapore Weekend” for the default checklist, or give your own steps and deadlines. In the sample, check the official entry guidance, review the hotel cancellation deadline on 9 February and check in for the outbound flight by 11 February at 18:00. Ask for an alert on a step by name. You can also link an existing note, task or obligation by its name. “Show my Sample Singapore Weekend” displays the itinerary and checklists. Ask for its history when you want to see recent changes.

Ask “Research entry requirements for Singapore” for dated excerpts from the destination government. Singapore and Japan have configured government sources. Apply the current official guidance to your travel document, status, purpose, transit and dates. For flight, accommodation or ground transport options, state the public topic and paste up to three public provider pages. Research shows what those pages say and reports unavailable sources. Fare quotes, live availability and schedule changes require verification with the provider. [Singapore Immigration & Checkpoints Authority](https://www.ica.gov.sg/information-and-e-services/entry-and-departure/entering-singapore) [Japan Ministry of Foreign Affairs](https://www.mofa.go.jp/j_info/visit/visa/index.html)

Asking to book, cancel or spend on an itinerary item presents the exact request for approval. Use its code in your next message in the same conversation, within ten minutes. Approval records the decision locally. Complete the transaction with the provider. If you report the result afterward, the itinerary can show the booking as owner-reported. Public travel listings can use the conditional watch workflow when their data meets its source requirements.

## Manage checklists

Start with “Create a return trip,” then say “Create Packing, Before Trip and On-the-Way checklists.” Try “Add passport, charger and headphones to Packing,” followed by “Mark passport done,” “Remove headphones,” or “Move charger to Before Trip.” “Show Packing” shows just that list. “Show my trip” shows its checklists and overall progress. The same commands work for tasks, personal projects saved as tasks, and administrative obligations. Say “Create a standalone Groceries checklist” for a list of its own.

A conversation remembers its current activity, checklist and section for 30 minutes. Say the activity name to switch targets. If names match in several places, choose by name or number. Try “Add a clothes section,” “Add socks under clothes,” “Move running shoes to equipment,” or “Show only clothes.” Undo reverses the last supported change in that conversation if the affected records still match. Telegram offers **View checklist** and **Undo** after applicable changes. WhatsApp uses the same progress and selection text.

Say “Delete the Packing checklist” or “Delete the task Pay the library fee.” One routine removal is immediate and recoverable. Bulk removals use a preview. When a task and checklist share a title, an unqualified deletion offers a choice. “List deleted tasks” finds recoverable tasks. Say “Restore the task” with its title or “Undo” to reverse the last supported deletion in that conversation.

Ask “Audit my checklist organization” to find old task trees or unresolved checklist links. To reuse an old task tree, say “Use [old task] and its subtasks as a checklist under [activity].” The checklist references the existing subtasks and their completion. Removing an entry from a checklist leaves its linked task available in Tasks. Use task operations for dates and reminders.

## Research public topics

Try “Give me a sourced Bangkok weekend briefing” or “Compare cable cars vs ferries.” Paste up to three public HTTPS page addresses without query strings or fragments to choose the sources yourself. General topics without links use English Wikipedia search. The Bangkok weekend briefing covers Saturday and Sunday and checks two public venue listings. Each report shows verified excerpts and their links, when the pages were read, and any coverage gaps. [Bangkok Art and Culture Centre](https://www.bacc.or.th/en/whats-on) [River City Bangkok](https://rivercitybangkok.com/whats-on/)

Say “Schedule a weekly Bangkok weekend briefing every Friday at 9 AM.” You can also schedule a weekly report on an explicit public topic. Approve the preview with its code in your next message in the same conversation. Friday at 9 AM Bangkok is the default. Reports use your configured private notification destination while the service is running. Ask “List my research schedules” or “Stop research schedule RES_REFERENCE” and approve the stop from the same conversation.

A report can catch up for four hours on its scheduled Bangkok date. Scheduled delivery requires new verified findings. Empty, unavailable and unchanged occurrences are skipped. Run `npm run status` to see recent outcomes. The reader supports public pages with readable text and may miss content behind sign-in, interactive pages, or unstable sources. The Bangkok sources cover the two venues and may omit later changes and current ticket or admission details.

## Watch a public listing

Select a private scheduled notification conversation first. Quote the exact product name or the expected announcement headline and supply one public HTTPS listing URL without queries or fragments. Replace the fictional addresses and names in these examples with your source.

- “Watch the price of "Fixture Camera" at https://catalog.example.com/products/fixture-camera and alert at or below USD 120.00.”
- “Monitor the price of "Fixture Camera" at https://catalog.example.com/products/fixture-camera and tell me if it becomes cheaper.” The preview shows the verified starting price. An alert requires a strictly lower price in the same currency.
- “Watch availability of "Fixture Camera" at https://catalog.example.com/products/fixture-camera”
- “Watch for the announcement "Fixture opening" at https://bulletin.example.com/news/fixture-opening”

Approve the preview with its code in your next message in the same conversation, within ten minutes. The service checks eligible watches when it can reach the approved private destination, then waits at least three hours between checks. Up to five watches can be active for up to 30 days each. Each watch claims one matching alert. Ask “Show my conditional watches” or run `npm run status` to inspect check and delivery outcomes. Say “Stop conditional watch” with its `watch-` reference and approve the stop. A send past its final check can still complete. Changing the configured destination suspends checks until the approved conversation is restored. To switch the watch to the new conversation, stop it and approve a new watch.

“Cancel the monitoring request I created yesterday” can identify either a weekly research schedule or a conditional watch by its Bangkok creation date. Select a reference if more than one request matches or an older schedule has an unknown creation date. The assistant shows the exact target before asking you to approve the stop.

Supported pages return readable HTML from the exact address, with a fresh HTTP Date and, when present, cache Age of at most five minutes. The page must publish one direct Schema.org JSON-LD object in an explicit HTML head. An eligible product has an exact name and URL and one Offer at that same URL. The offer must report `InStock`, `OutOfStock`, or `SoldOut`. Price watches require `InStock` and a single decimal price in the expected THB, USD, EUR, GBP or SGD currency. The threshold is inclusive. The offer can supply a price validity date and a new-item condition. Variants, aggregate or qualified prices, other stock states, redirects and interactive or signed-in pages are unsupported. An announcement requires an exact `NewsArticle` headline and URL, with a publication timestamp that includes a time zone and falls during the watch. The alert reports what the page lists and when the service checked it.

Unavailable, stale and unverifiable reads appear in watch status and produce no private alert. Explicit provider rejections can retry at most twice within 30 minutes of the initial claim, with a new check before each attempt. An uncertain submission stays claimed across restart. Live validation still requires a compatible public listing and a configured private conversation.

## Inspect an Interview Preparation schedule

In local chat, say “Show agent connections” to see which sources can contribute. Interview Preparation supports a handoff for one day's planned minutes. Finance OS, Knowledge, Job Search and Fitness have no live connections. `npm run status` shows the same connection statuses without schedule values.

1. Say “Allow Interview Preparation schedule handoff” and approve the preview with its code in the next local message, within ten minutes.
2. Use the planned minutes visible in your Interview Preparation schedule. Send a one-line handoff in the format below, replacing the fictional date, minutes and capture time with your values. The capture time is when you checked the source, in UTC.
3. Say “Show Interview Preparation schedule” for today in Bangkok, or append the exact date. The reply identifies the owner handoff, its capture time and its reference. Ask “Revoke Interview Preparation schedule access” and confirm to remove the saved handoff and disable further reads and imports.

```text
Hand off Interview Preparation schedule {"version":1,"source":"interview-preparation","operation":"schedule.read","capturedAt":"2027-02-01T02:50:00Z","date":"2027-02-01","plannedMinutes":45}
```

The handoff limit is 512 UTF-8 bytes and its fields are fixed. `date` must be a Bangkok date from today through the next six days. `plannedMinutes` is a whole number from 0 to 1,440. `capturedAt` must be a UTC timestamp ending in `Z`, with seconds and optional three-digit milliseconds. The assistant refuses a capture from the future or more than 24 hours old and keeps only the latest accepted handoff. The handoff is owner-reported. Live verification stays in Interview Preparation.

The standalone CLI has no live cross-agent adapter. For a synthetic integration, the assistant accepts an injected `readSchedule(request, { signal })` adapter. Its separate local approval is “Allow Interview Preparation schedule adapter.” The request contains `version`, `source`, `operation`, `requestId` and `fields` (`date` and `plannedMinutes`). The public receipt is a UTF-8 JSON string of at most 1,024 bytes with the matching `version`, `source`, `operation` and `requestId`, plus `status` and `snapshot`. `complete` carries the handoff shape above. `unavailable` carries a null snapshot. The adapter has two seconds to return its receipt. The assistant applies the same freshness and field checks, filters the requested date locally and withholds results if permission changes during the read. Receipts are for that read only. They carry no request submission or delivery claim.

## Check Interview Preparation conflicts

After approving schedule handoff access, say “Allow Interview Preparation schedule time blocks” in local chat. Confirm the separate preview in your next message. When you have exact times for all planned minutes, send a handoff like this with your own date, capture time and blocks.

```text
Hand off Interview Preparation schedule blocks {"version":2,"source":"interview-preparation","operation":"schedule.read","capturedAt":"2027-02-01T02:50:00Z","date":"2027-02-01","plannedMinutes":45,"blocks":[{"start":"10:00","end":"10:45"}]}
```

Supply up to 16 blocks in time order within one Bangkok date. Each block contains only `start` and `end` in 24-hour `HH:mm` format. Blocks can touch at their endpoints and must have positive duration and no overlaps. Use `24:00` only for an end at the following midnight. Block durations must add up to `plannedMinutes`. Use an empty array only when there are zero planned minutes. The handoff limit is 1,024 UTF-8 bytes. The freshness and date limits above still apply. The assistant keeps the latest exact handoff separately from the planned-minutes handoff. Revoking schedule access removes both approvals and both handoffs.

Ask “Check Interview Preparation conflicts” to check today, or append a date such as “on 2027-02-01.” The check reads the selected primary calendar and reports overlaps with busy timed or all-day events. Events that touch a block only at its start or end are excluded. A missing, stale, unapproved or unavailable source produces an incomplete result. The check is read-only, and the exact times and results stay in local chat.

For an approved synthetic adapter, a conflict check sends a version 2 request with the same metadata, `fields` set to `["date","plannedMinutes","blocks"]`, and the requested Bangkok `date`. The matching version 2 receipt is limited to 1,536 UTF-8 bytes. `complete` carries the exact handoff shape above. `partial` and `unavailable` carry a null snapshot. The two-second read deadline still applies. Planned-minutes reads continue to use version 1.

## Delegate Interview Preparation practice

In local chat, say “Delegate Interview Preparation practice on 2027-02-01 for 30 minutes” with your preferred date and duration. Choose a Bangkok date from today through the next six days and 15 to 120 whole minutes. The assistant saves a local draft with a `deleg-…` reference. Use “Show delegation” followed by that reference to inspect the saved status. Requests for the same date and duration reuse the reference.

The standalone CLI supports local drafts. “Show agent connections” reports current availability. With an approved integration available, the preview shows the exact target and disclosure. Send its confirmation code in your next message in the same local chat, within ten minutes. When included in the approval, “Refresh delegation” followed by the reference checks for a receipt at the same endpoint. The assistant records a claim before submitting and makes a single submission attempt. A lost or invalid receipt leaves the result unverified. An acceptance receipt leaves completion pending.

An integration must supply the Interview Preparation agent's verified public HTTPS `delegationEndpoint` and `submitPracticeRequest(request, { signal })`. The only operation is `practice.request`. The submission fields are `version` (1), `source` (`interview-preparation`), `operation`, `requestId`, Bangkok `date` and `minutes`. A read-only `readPracticeReceipt(request, { signal })` may verify a receipt using just the first four fields. Both methods have a two-second deadline. A receipt is a JSON string of at most 512 UTF-8 bytes with exactly the matching `version`, `source`, `operation` and `requestId`, plus `status` (`accepted`, `completed`, `rejected` or `unavailable`). Text and extra fields are rejected. This interface has been exercised with synthetic adapters. Production use requires a verified agent-owned endpoint and a fresh approval for the exact request.

## Inspect and correct personal data

Use requests such as “List my overdue tasks,” “Find my notes about the atlas,” “Show my pending reminders,” or “Archive the atlas note.” Use the returned record ID when two titles are alike. Only explicitly stated notes and preferences are saved as confirmed information. The interpreter receives a small set of matching records and recent conversational references.

Use your selected calendar app or Gmail to inspect full source records. Use the assistant to edit local records and confirm deletions. Keep credentials, sensitive identifiers and document contents out of messages or notes.

## How the assistant runs

The Node.js runtime serves local chat and both optional messaging channels. It authenticates private channel messages before interpreting them. For model-backed requests, it sends your request and bounded relevant context to the Codex CLI using your saved sign-in. The runtime validates structured model output, applies allowed changes, and verifies outcomes. Channel replies go to the originating conversation. Calendar and Gmail remain the authoritative sources for their records.

The assistant stores personal records, drafts, permissions, handoffs, schedule settings and delivery claims in its own plaintext `memory/state.json` by default. Git ignores this private directory. Calendar and Gmail use separate OAuth grants. The assistant keeps those grants and channel credentials in its own macOS Keychain namespace. The runtime retains delivery and submission claims across restarts to prevent duplicate attempts when an outcome is uncertain.

Include the private memory directory in your encrypted Mac backup. If `state.json` becomes unreadable or disappears, keep a copy of the affected directory and stop the service before recovery. Restore the latest known-good `state.json` in its original memory directory, with owner-only file permissions. Run `npm run status` before resuming delivery. Compare recent notifications, Calendar actions and Gmail sends with the provider records, since an older backup can predate an action claim. Review any newer actions before enabling scheduled delivery again. Keep backups and restored copies out of Git.

Local chat keeps Interview Preparation schedule details, conflict results and the weekly briefing change suggestion out of messaging and scheduled briefings. A workflow suggestion leaves the current schedule in effect until you approve a change. Each delegated practice submission requires its own local approval covering the exact endpoint and fields.

## Validation and live connection status

Run `npm test` in this directory for tests with synthetic records and simulated connections. The independent daily-use audit passed 132 tests and validated all eleven skill frontmatters. The local core is validated for the tested workflows. Live acceptance still depends on account setup and verification. [Roadmap and validation evidence](ROADMAP.md#daily-use-audit)

Live acceptance is tracked separately.

- **Google Calendar** · Complete primary Calendar consent and verify approved event operations. Check the daily plan and compare exact conflicts against an approved Interview Preparation handoff.
- **Outlook Calendar** · Complete separate Microsoft consent and verify primary calendar reads, an approved test creation, and a private reminder after an external event move. Outlook edits and cancellations remain gated.
- **Gmail** · Complete separate consent, verify mailbox reads and an approved test reply, and check the configured private alert delivery.
- **Private messaging** · Verify a private Telegram exchange and receipt of scheduled reminders and briefings. WhatsApp Personal Agent is optional and remains unverified live.
- **Interview Preparation** · Copy the schedule through the owner handoff in local chat. Live schedule reads and practice delegation require verified, agent-owned public interfaces and separate owner approval. A live delegation test also needs a verified submission receipt and a correlated read-only outcome.
- **Public sources** · Verify a compatible watch and receipt of its private alert. Verify travel guidance through the normal reader when the configured government sources are reachable.
