import path from 'node:path';
import { createStableId, readJson, updateJson, writeJson } from './storage.mjs';
import { TOPICS, TRACKS, matchingTopics } from './coaching-topics.mjs';
import { age, dateOffset, focusOf, makePlan, planDay, planInput, readiness, renderRoadmap, renderTask, todayCandidates, topicFor } from './coaching-plan.mjs';
import { coachingModel } from './coaching-model.mjs';
import { readingLink, renderReadings, researchReadings } from './coaching-research.mjs';
import { assess, learnFromSession, mockSession, nextQuestion, opening, report, reviewQuestion } from './coaching-mock.mjs';

const HELP = `Interview preparation
“I want to prepare for a senior software engineer coding interview in one month” · confirm with yes
“What should I prepare today?” · then say “I’ve done today’s task”
“Review the last two weeks” · start a review mock with your recorded topics

/coach-profile · inspect settings
/coach-profile minutes 60 · change the daily budget
/tracks · list tracks and starting diagnostics
/track activate design · also pause, resume, complete, or prioritize design 5
/plan 12 weeks | senior backend | 60 · preview a roadmap
/plan research 7 days | PUBLIC TOPIC · verify a Day 1 reading during preview
/today 45 · today's schedule with an optional one-day budget
/company · interview processes and readiness
/company add NAME | YYYY-MM-DD | ROLE | JD or recruiter notes
/learn TOPIC and /revise TOPIC · a concrete practice brief
/research PUBLIC TOPIC or /source HTTPS_URL · inspect public reading
/reading TOPIC | QUESTION · discuss the inspected excerpt
/mock strict TOPIC · also practice, quick or company COMPANY_ID
/review · recent activity, gaps and resources to recheck`;

const COMMAND = /^\/(coach|coach-profile|tracks|track|plan|accept|today|company|learn|revise|research|source|reading|mock|answer|hint|finish|feedback|done|review)(?:\s+([\s\S]+))?$/i;
const DEFAULT_PROFILE = {
  minutes: 60, level: 'senior', years: null, skills: [], roles: [], markets: [],
  preferences: [], timezone: Intl.DateTimeFormat().resolvedOptions().timeZone
};
const LEVELS = ['junior', 'mid', 'senior', 'staff', 'principal', 'architect'];
const KEY = /^[a-z0-9][a-z0-9_-]{0,100}$/;
const DATE = /^\d{4}-\d\d-\d\d$/;
const REGISTRY_FIELDS = ['profile', 'tracks', 'progress', 'sources'];
const MOCK_ID = /^coaching-mock_[0-9a-f-]{36}$/;
const NUMBER = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, six: 6, twelve: 12 };
const DURATION = '(\\d+|a|an|one|two|three|four|six|twelve)[ -]+(days?|weeks?|months?)';
const TIMED_GOAL = new RegExp(`^(.+?)[, ]+(?:in|within|over|for|during) +${DURATION}$`, 'i');
const TIMED_REVIEW = new RegExp(`^(?:please )?(?:review|test me on|quiz me on) (?:what i (?:studied|practiced|learnt|learned) )?(?:in |over |from )?(?:(?:the )?(?:last|past|previous) )?(?:${DURATION}|(week|month))$`, 'i');
const durationDays = (count, unit) => (NUMBER[count] || Number(count)) * (/^m/i.test(unit) ? 30 : /^w/i.test(unit) ? 7 : 1);

function initialState() {
  return { version: 1, basis: 0, profile: DEFAULT_PROFILE, tracks: {}, companies: [], progress: {},
    sources: {}, pending: [], dialogs: {}, activeMock: null, sessions: [], lastActivity: null };
}

function validate(state) {
  if (state?.version !== 1 || !Number.isSafeInteger(state.basis) ||
      REGISTRY_FIELDS.some(key => !state[key] || typeof state[key] !== 'object' || Array.isArray(state[key])) ||
      ['companies', 'pending', 'sessions'].some(key => !Array.isArray(state[key])) ||
      (state.activeMock !== null && (!MOCK_ID.test(state.activeMock?.id) || !Array.isArray(state.activeMock.turns))) ||
      (state.lastActivity !== null && !DATE.test(state.lastActivity)) ||
      !Number.isInteger(state.profile.minutes) || state.profile.minutes < 15 || state.profile.minutes > 240 ||
      !LEVELS.includes(state.profile.level) ||
      ['skills', 'roles', 'markets', 'preferences'].some(key => !Array.isArray(state.profile[key])) ||
      Object.entries(state.tracks).some(([key, item]) => !Object.hasOwn(TRACKS, key) ||
        !['active', 'paused', 'completed'].includes(item?.status) || !Array.isArray(item?.topics)) ||
      state.companies.some(company => !Array.isArray(company?.topics) || !Array.isArray(company?.matches)) ||
      state.sessions.some(session => !MOCK_ID.test(session?.id) || !Number.isInteger(session.turnCount))) {
    throw new Error('Coaching memory is invalid. Review recovery before continuing.');
  }
  state.dialogs ??= {};
  if (typeof state.dialogs !== 'object' || Array.isArray(state.dialogs)) throw new Error('Coaching conversation memory is invalid.');
  return state;
}

function dateInZone(value, zone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(value);
  const part = name => parts.find(item => item.type === name).value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function requireDate(value) {
  if (!DATE.test(value) || !Number.isFinite(Date.parse(value)) || dateOffset(value, 0) !== value) {
    throw new Error('Use a valid date in YYYY-MM-DD format.');
  }
  return value;
}

function clean(value, limit, label) {
  const text = value?.trim();
  if (!text || text.length > limit || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) {
    throw new Error(`${label} must contain 1–${limit} characters.`);
  }
  return text;
}

function budget(input) {
  const amount = Number(input);
  if (!Number.isInteger(amount) || amount < 15 || amount > 240) throw new Error('Set a budget from 15 to 240 minutes.');
  return amount;
}

function parseAction(message) {
  const explicit = COMMAND.exec(message);
  if (explicit) return [explicit[1].toLowerCase(), explicit[2]?.trim() || ''];
  const text = message.replace(/[.!?,]+\s*$/, '').replace(/[’‘]/g, "'").trim();
  if (/^yes$/i.test(text)) return ['confirm', 'yes'];
  if (/^no$/i.test(text)) return ['confirm', 'no'];
  const today = /^(?:what should i (?:prepare|study|practice) today|what(?:'s| is) (?:my )?(?:plan|prep) for today)$/i.exec(text);
  if (today) return ['today', ''];
  const plan = /^(?:please\s+)?(?:make|create|give me|build)\s+(?:me\s+)?(?:an?\s+)?(?:(?:interview |study )?plan (?:for |over )?)?(\d+|one|two|three|four|six|twelve)[ -]*(days?|weeks?|months?)\s+(?:plan (?:for |on )?|of |for |on )?(.+)$/i.exec(text);
  if (plan) {
    return ['offer-plan', `${NUMBER[plan[1].toLowerCase()] || plan[1]} ${plan[2]} | ${plan[3]}`];
  }
  const goal = /^(?:i (?:want|need|would like) to (?:prepare|practice|study)|help me prepare|i(?:'m| am) preparing)\s+(?:for\s+)?(.+)$/i.exec(text);
  const timed = goal && TIMED_GOAL.exec(goal[1]);
  if (timed) return ['offer-plan', `${NUMBER[timed[2].toLowerCase()] || timed[2]} ${timed[3]} | ${timed[1]}`];
  const review = TIMED_REVIEW.exec(text);
  if (review) return ['review-mock', String(durationDays(review[1]?.toLowerCase() || 'one', review[2] || review[3]))];
  const finished = /^(?:i(?:'ve|'m| have| am)?\s+)?(?:done|finished|completed)(?:\s+(?:with\s+)?(.+))?$/i.exec(text);
  if (finished) return ['offer-daily', finished[1] || ''];
  if (/^(?:(?:can i have|give me) a hint|hint|a hint please)$/i.test(text)) return ['hint', ''];
  if (/^(?:(?:stop|end|finish) (?:the |this )?(?:mock|review)(?: interview)?|end the session)$/i.test(text)) return ['finish', ''];
  if (/^(?:resume|continue) (?:the |my )?(?:mock|review)$/i.test(text)) return ['mock', ''];
  const research = /^(?:please\s+)?(?:find|show me|give me|suggest|recommend)\s+(?:(?:verified|current|some)\s+){0,2}(?:learning materials|learning resources|study materials|study resources)\s+(?:for|on)\s+(.+?)[.!?]?$/i.exec(message);
  if (research) return ['research', research[1]];
  const mock = /^(?:please\s+)?(?:start|run|conduct)\s+(?:an?\s+)?(?:(strict|practice|quick)\s+)?mock interview\s+(?:for|on|about)\s+(.+?)[.!?]?$/i.exec(message);
  if (mock) return ['mock', `${mock[1]?.toLowerCase() || 'strict'} ${mock[2]}`];
  return null;
}

function newTrack(id) {
  return { status: 'active', priority: 3, topics: matchingTopics(id), plan: null };
}

function profileChange(profile, input) {
  const [field, ...rest] = input.split(/\s+/);
  const value = rest.join(' ');
  if (field === 'minutes') return { ...profile, minutes: budget(value) };
  if (field === 'level' && LEVELS.includes(value)) return { ...profile, level: value };
  if (field === 'years' && /^\d{1,2}$/.test(value) && Number(value) <= 60) return { ...profile, years: Number(value) };
  if (field === 'timezone') {
    dateInZone(new Date(), clean(value, 80, 'Time zone'));
    return { ...profile, timezone: value };
  }
  if (['skills', 'roles', 'markets', 'preferences'].includes(field)) {
    const values = value === 'clear' ? [] : [...new Set(value.split(',').map(item => clean(item, 100, field)))];
    if (values.length <= 20) return { ...profile, [field]: values };
  }
  throw new Error('Set minutes, level (junior, mid, senior, staff, principal, architect), years, timezone, or a comma-separated list of skills, roles, markets or preferences.');
}

function activePlan(state, track, day) {
  const choices = [...Object.values(state.tracks), ...state.companies].filter(value => value.plan);
  const company = state.companies.find(item => item.id === track);
  const selected = track ? (state.tracks[track]?.plan || company?.plan ||
    choices.flatMap(item => item.previousPlans || []).find(item => item.id === track)) :
    choices.length === 1 ? choices[0].plan : null;
  if (!selected) throw new Error('Use /plan show TRACK or /plan day TRACK NUMBER for an accepted plan.');
  const number = day ? Number(day) : 1;
  if (!Number.isInteger(number) || number < 1 || number > selected.duration) throw new Error('That day is outside the accepted plan.');
  return [selected, number];
}

function allTopics(state) {
  const plans = [...Object.values(state.tracks), ...state.companies].flatMap(value => [value.plan, ...(value.previousPlans || [])]);
  return Object.assign({}, TOPICS, ...plans.filter(Boolean).map(plan => plan.custom));
}

function resolveTopic(query, state) {
  const available = allTopics(state);
  if (KEY.test(query) && Object.hasOwn(available, query)) return query;
  const exact = Object.keys(available).find(key => available[key].title.toLowerCase() === query.toLowerCase());
  if (exact) return exact;
  return focusOf(query);
}

function progressFor(state, key) {
  return state.progress[key] ??= { study: 0, day: null, last_action: null, notes: [], observations: [], weaknesses: {} };
}

function recordStudy(state, key, day, note = '') {
  const progress = progressFor(state, key);
  const existing = progress.notes.find(item => item.day === day);
  if (existing) {
    if (note && !existing.insights.includes(note)) existing.insights.push(note);
  } else {
    progress.study += 1;
    progress.notes.push({ day, insights: note ? [note] : [] });
  }
  if (!progress.day || day >= progress.day) {
    progress.day = day;
    progress.last_action = 'study';
  }
  if (!state.lastActivity || day > state.lastActivity) state.lastActivity = day;
}

function activatePlan(state, plan) {
  const owner = plan.company ? state.companies.find(item => item.id === plan.company) :
    (state.tracks[plan.track] ??= newTrack(plan.track));
  if (owner.plan) (owner.previousPlans ??= []).push(owner.plan);
  owner.plan = plan;
  if (!plan.company) {
    owner.status = 'active';
    owner.topics = [...new Set([...matchingTopics(plan.track), ...plan.units])];
  }
  state.basis += 1;
}

function dialogFor(state, scope, day) {
  if (state.dialogs[scope]?.day !== day) state.dialogs[scope] = { day, daily: [], offer: null };
  return state.dialogs[scope];
}

function reviewTopics(state, topics, from, day) {
  const inWindow = date => date >= from && date <= day;
  const lastDates = new Map();
  function add(key, date) {
    if (Object.hasOwn(topics, key) && inWindow(date) && date > (lastDates.get(key) || '')) lastDates.set(key, date);
  }
  for (const [key, progress] of Object.entries(state.progress)) {
    for (const item of [...progress.notes, ...progress.observations]) add(key, item.day);
  }
  for (const item of state.sessions) {
    if (item.turnCount) {
      const date = dateInZone(new Date(item.finished), state.profile.timezone);
      for (const key of item.reviewKeys || [item.key]) add(key, date);
    }
  }
  const gaps = key => Math.max(0, ...Object.values(state.progress[key]?.weaknesses || {})
    .filter(item => inWindow(item.day)).map(item => item.count));
  return [...lastDates].sort(([first, firstDate], [second, secondDate]) =>
    gaps(second) - gaps(first) || secondDate.localeCompare(firstDate)).map(([key]) => key);
}

function updateMockProgress(state, session) {
  if (!session.turns.length) return;
  const day = dateInZone(new Date(session.finished), state.profile.timezone);
  const keys = session.review ? session.review.cards.slice(0, session.turns.length).map(card => card.key) : [session.key];
  keys.forEach((key, index) => {
    const progress = progressFor(state, key);
    const sample = session.review ? {
      ...session, turns: [session.turns[index]],
      assessment: session.assessment?.filter(finding => finding.turn === index + 1)
    } : session;
    learnFromSession(progress, sample, day);
    if (!progress.day || day >= progress.day) {
      progress.day = day;
      progress.last_action = 'mock';
    }
  });
  if (session.daily && session.turns.length >= session.limit) recordStudy(state, session.daily.key, session.daily.day);
  if (!state.lastActivity || day > state.lastActivity) state.lastActivity = day;
}

function showCompany(company, state, day) {
  const date = company.date || 'Date open';
  const lines = company.topics.map(key => {
    const current = state.progress[key];
    const source = company.matches.find(item => item.topic === key)?.quote;
    return `- ${TOPICS[key].title} · ${readiness(current, day)}${current?.study ? ` · ${current.study} study session(s)` : ''}${source ? ` · intake “${source}”` : ''}`;
  });
  return [
    `**${company.name}** · ${company.role} · ${company.status} · ${company.id}`,
    `Owner-provided interview date ${date}.`,
    company.stage ? `Owner-provided stage or format “${company.stage}”.` : 'Stage and format are open.',
    ...lines,
    company.unmatched.length ? `Still to scope from intake: ${company.unmatched.join(' / ')}` : '',
    company.exercise ? `Role-specific practice: ${company.exercise}` : '',
    ...(company.publicSources || []).map(item => `Public reading · ${readingLink(item)} · opened ${item.day}. Its applicability to your interview needs recruiter confirmation.`),
    `Use /plan 7 days | ${company.id} or /mock company ${company.id}.`
  ].filter(Boolean).join('\n');
}

export function createCoaching({ memoryDir, agentDir, policy, provider, time = () => new Date(), inspect, legacySchedule }) {
  const file = path.join(memoryDir, 'coaching.json');
  const ask = coachingModel({ agentDir, policy, provider });
  const read = async () => validate(await readJson(file, initialState()));
  const change = fn => updateJson(file, initialState(), async current => {
    validate(current);
    await fn(current);
    return validate(current);
  });
  const sessionFile = id => {
    if (!MOCK_ID.test(id)) throw new Error('Invalid mock session ID.');
    return path.join(memoryDir, 'coaching-sessions', `${id}.json`);
  };

  async function companyAction(input, state, day) {
    if (!input) return state.companies.length
      ? state.companies.map(item => showCompany(item, state, day)).join('\n\n')
      : 'No conversational interview processes yet. Use /company add NAME | YYYY-MM-DD | ROLE | JD or recruiter notes.';
    const [action] = input.split(/\s+/);
    const [target, second, third, ...description] = input.slice(action.length).trimStart().split('|');
    const handle = target.trim();
    const value = second?.trim();
    const role = third?.trim();
    if (action === 'view' && state.companies.some(item => item.id === handle)) {
      return showCompany(state.companies.find(item => item.id === handle), state, day);
    }
    if (['date', 'status', 'stage'].includes(action)) {
      const next = action === 'date' ? (value === 'open' ? null : requireDate(value)) :
        action === 'stage' ? (value === 'open' ? null : clean(value, 500, 'Stage')) : value;
      if (action === 'status' && !['active', 'paused', 'completed'].includes(next)) throw new Error('Choose active, paused or completed.');
      const saved = await change(current => {
        const company = current.companies.find(item => item.id === handle);
        if (!company) throw new Error('Use the company ID from /company.');
        if (company[action] === next) return;
        (company.changes ??= []).push({ field: action, previous: company[action] ?? null, current: next, day });
        company[action] = next;
        current.basis += 1;
      });
      return showCompany(saved.companies.find(item => item.id === handle), saved, day);
    }
    if (action === 'research') {
      if (!state.companies.some(item => item.id === handle)) throw new Error('Use a company ID from /company.');
      const query = clean(value, 180, 'Public company query');
      if (query.includes('\n')) throw new Error('Use a short public query about the company or its engineering blog.');
      const result = await researchReadings({ query, day, ask, inspect });
      if (result.sources.length) {
        await change(current => { current.companies.find(item => item.id === handle).publicSources = result.sources; });
      }
      return renderReadings(result, query);
    }
    if (action !== 'add' && action !== 'intake') throw new Error('Use /company add NAME | DATE or open | ROLE | JD, /company date ID | YYYY-MM-DD, or /company intake ID | NEW NOTES.');
    const existing = action === 'intake' ? state.companies.find(item => item.id === handle) : null;
    if (action === 'intake' && !existing) throw new Error('Use a process ID from /company.');
    const name = existing?.name || clean(handle, 100, 'Company name');
    const position = existing?.role || clean(role, 160, 'Role');
    const raw = clean(existing ? [second, third, ...description].filter(item => item !== undefined).join('|') :
      description.join('|'), 12000, 'Job or recruiter notes');
    const date = existing?.date ?? (existing || value === 'open' ? null : requireDate(value));
    const split = raw.split(/[,;\n]|\.\s+/).map(item => item.trim()).filter(Boolean);
    const extracted = split.flatMap(part => matchingTopics(part).map(topic => ({ topic, quote: part.slice(0, 220) })));
    const output = await ask('company', { role: position, source: raw, topics: Object.keys(TOPICS) });
    const checked = output?.matches.filter(item => Object.hasOwn(TOPICS, item.topic) &&
      item.quote.length >= 6 && raw.includes(item.quote)) || [];
    const modelUnmatched = output?.unmatched.filter(item => raw.includes(item)) || [];
    const locallyUnmatched = split.filter(part => !matchingTopics(part).length).map(part => part.slice(0, 180));
    const matches = [...new Map([...extracted, ...checked].map(item => [item.topic, item])).values()];
    const id = existing?.id || createStableId('process');
    const saved = await change(current => {
      if (existing) {
        const company = current.companies.find(item => item.id === id);
        if (company.raw === raw || company.intake?.some(item => item.raw === raw)) return;
        (company.intake ??= []).push({ day, raw });
        company.matches = [...new Map([...company.matches, ...matches].map(item => [item.topic, item])).values()];
        company.topics = company.matches.map(item => item.topic);
        company.unmatched = [...new Set([...company.unmatched, ...locallyUnmatched, ...modelUnmatched])].slice(0, 8);
        current.basis += 1;
        return;
      }
      if (current.companies.some(item => item.name.toLowerCase() === name.toLowerCase() &&
        item.role.toLowerCase() === position.toLowerCase() && item.status !== 'completed')) throw new Error('That company and role already have a process. Use /company date or /company status with its ID.');
      if (current.companies.filter(item => item.status === 'active').length >= 20) throw new Error('Pause or complete an interview process before adding another.');
      current.companies.push({ id, name, role: position, raw, date, added: day, status: 'active',
        topics: matches.map(item => item.topic), matches, unmatched: [...new Set([...locallyUnmatched, ...modelUnmatched])].slice(0, 8),
        exercise: output?.exercise && !/https?:\/\//i.test(output.exercise) ? output.exercise : '' });
      current.basis += 1;
    });
    return showCompany(saved.companies.find(item => item.id === id), saved, day);
  }

  async function today(input, state, day, scope) {
    let available = input ? budget(input) : state.profile.minutes;
    const parts = [`**${day}** · ${available} min available`];
    if (state.lastActivity && age(day, state.lastActivity) >= 60) {
      parts.push(`Last logged preparation was ${state.lastActivity}. Start with a cold diagnostic. Use /review to check old evidence and sources.`);
    }
    const candidates = todayCandidates(state, day);
    const legacy = legacySchedule ? (await legacySchedule(day)).items.slice(0, 8) : [];
    const urgent = legacy.find(item => Date.parse(item.due_at) <= Date.parse(dateOffset(day, 3)));
    if (urgent) {
      const minutes = Math.min(available, urgent.remaining_minutes);
      if (minutes > 0) {
        parts.push(`Reviewed task · ${urgent.title} · ${minutes} min\n${urgent.purpose}\nDue ${urgent.due_at.slice(0, 10)}. Use the existing task-progress command with ${urgent.source_tasks[0].task_id} to record it.`);
        available -= minutes;
      }
    }
    const selected = [];
    const rehearsal = state.companies.filter(item => item.status === 'active' && item.date && item.topics.length &&
      age(item.date, day) >= 0 && age(item.date, day) <= 2)
      .sort((a, b) => a.date.localeCompare(b.date)).find(item => !state.sessions.some(session =>
        session.company === item.name && session.turnCount >= 3 && age(day, session.finished.slice(0, 10)) <= 7));
    if (rehearsal && available >= 30) {
      const minutes = available >= 45 ? 25 : 15;
      parts.push(`**${rehearsal.name} rehearsal** · ${minutes} min · interview ${rehearsal.date}\n${rehearsal.stage ? `Match the reported format: ${rehearsal.stage}.\n` : ''}State the business constraint, explain the trade-off, and practice one role-specific follow-up with /mock company ${rehearsal.id}.`);
      available -= minutes;
    }
    const covered = new Set();
    const first = candidates.filter(item => {
      if (covered.has(item.track)) return false;
      covered.add(item.track);
      return true;
    });
    const slots = Math.min(3, Math.floor(available / 15), candidates.length);
    const queue = [...first, ...candidates.filter(item => !first.includes(item))].slice(0, slots);
    for (const item of queue) {
      const left = queue.length - selected.length;
      const minutes = left === 1 ? available : Math.min(available - (left - 1) * 15, Math.ceil(available / left / 5) * 5);
      const note = item.companies.length > 1 ? `shared by ${item.companies.join(', ')}. ${item.why}` : item.why;
      parts.push(renderTask(item.key, item.topic, item.kind, minutes, day, state, note, true));
      selected.push(item);
      available -= minutes;
    }
    if (!selected.length && !urgent && legacy[0]) {
      parts.push(`Reviewed task · ${legacy[0].title} · ${Math.min(available, legacy[0].remaining_minutes)} min\n${legacy[0].purpose}`);
    }
    if (parts.length === 1 || (parts.length === 2 && !selected.length && !legacy.length)) {
      parts.push(Object.values(state.tracks).some(item => item.status === 'active')
        ? 'The active tracks have no further queued work today. Use /review or /revise TOPIC.'
        : 'Activate a track with /track activate design, add an interview with /company, or use /learn for an independent topic.');
    }
    const remaining = candidates.length - selected.length;
    if (remaining) parts.push(`${remaining} other mapped topic(s) deferred to stay within the budget. Use /company for remaining company gaps.`);
    const daily = selected.map(item => item.key);
    if (daily.length || state.dialogs[scope]?.day === day) {
      await change(current => {
        const dialog = dialogFor(current, scope, day);
        dialog.daily = daily;
        if (dialog.offer?.kind === 'daily' && !daily.includes(dialog.offer.key)) dialog.offer = null;
      });
    }
    if (selected.length) {
      parts.push(`Start with ${selected[0].topic.title}. When you finish, say “I’ve done today’s task” for a short mock.`);
    }
    return parts.join('\n\n');
  }

  return async function reply(message, scope = 'local') {
    let action = parseAction(message);
    if (!action && message.startsWith('/')) return null;
    const state = await read();
    if ((!action || action[0] === 'offer-daily') && state.activeMock?.chatScope === scope) action = ['answer', message];
    if (!action) return null;
    const [command, input] = action;
    const now = time();
    const day = dateInZone(now, state.profile.timezone);
    const topics = allTopics(state);
    const dialog = state.dialogs[scope]?.day === day ? state.dialogs[scope] : null;
    const [arg, label, amount] = input.split(/\s+/);
    const showProfile = profile => [
      `${profile.level} · ${profile.minutes} min/day · ${profile.timezone}`,
      profile.years === null ? 'Experience not specified' : `${profile.years} years of experience`,
      ...['skills', 'roles', 'markets', 'preferences'].map(key => `${key} · ${profile[key].join(', ') || 'open'}`)
    ].join('\n');

    switch (command) {
      case 'coach': return HELP;
      case 'offer-plan': {
        const { goal, duration, minutes } = planInput(input, state.profile.minutes);
        const offer = { id: createStableId('confirmation'), kind: 'plan', input, basis: state.basis };
        await change(current => {
          if (current.basis !== state.basis) throw new Error('Preparation settings changed. Please ask for the plan again.');
          dialogFor(current, scope, day).offer = offer;
        });
        return `Create and start a ${duration}-day plan for **${goal}** at ${minutes} min/day? Reply **yes** or **no**.`;
      }
      case 'offer-daily': {
        const namedTopic = input && !/^(?:today|today'?s (?:task|practice)|the (?:task|exercise|practice)|my (?:task|exercise|practice)|it)$/i.test(input);
        const key = namedTopic ? resolveTopic(input, state) :
          dialog?.daily.find(item => !state.progress[item]?.notes.some(note => note.day === day));
        if (!key || !Object.hasOwn(topics, key)) {
          return 'Which task did you finish? Say “I finished” followed by its topic, or ask “What should I prepare today?”';
        }
        if (state.progress[key]?.notes.some(note => note.day === day)) return `Your study of **${topics[key].title}** is already recorded for today.`;
        const offer = { id: createStableId('confirmation'), kind: 'daily', key };
        await change(current => { dialogFor(current, scope, day).offer = offer; });
        return `Ready for a short mock on **${topics[key].title}**? Reply **yes** to start or **no** to leave the task open. I’ll record it as done after you answer.`;
      }
      case 'confirm': {
        const offer = dialog?.offer;
        if (!offer) return state.activeMock?.chatScope === scope ? opening(state.activeMock) :
          'There is nothing awaiting confirmation in this chat. Ask for a plan or today’s preparation to get started.';
        if (input === 'no') {
          await change(current => {
            const live = dialogFor(current, scope, day);
            if (live.offer?.id === offer.id) live.offer = null;
          });
          return offer.kind === 'plan' ? 'Plan request cancelled.' : 'The task is still open. Tell me when you’re ready for its mock.';
        }
        if (offer.kind === 'plan') {
          if (state.basis !== offer.basis) return 'Your preparation settings changed. Ask for the plan again so I can confirm the updated details.';
          const plan = await makePlan(offer.input, state, day, ask, createStableId('roadmap'));
          let activated = false;
          const saved = await change(current => {
            const live = dialogFor(current, scope, day);
            if (live.offer?.id !== offer.id || current.basis !== offer.basis) return;
            activatePlan(current, plan);
            live.daily = [planDay(plan, 1).key];
            live.offer = null;
            activated = true;
          });
          if (!activated) return 'That confirmation has changed or already been used. Ask “What should I prepare today?” to see your current work.';
          return `Plan started.\n\n${renderRoadmap(plan, saved, day, 1, true)}\n\nWhen you finish Day 1’s task, say “I’ve done today’s task.”`;
        }
        if (state.activeMock) return 'You already have a mock in progress. Finish it first, then tell me when you’re ready for today’s mock.';
        let started = false;
        const session = mockSession(createStableId('coaching-mock'), offer.key, topics[offer.key],
          'quick', now.toISOString(), state.profile.level);
        session.chatScope = scope;
        session.daily = { day, key: offer.key };
        await change(current => {
          const live = dialogFor(current, scope, day);
          if (live.offer?.id !== offer.id || current.activeMock) return;
          live.offer = null;
          if (current.progress[offer.key]?.notes.some(note => note.day === day)) return;
          current.activeMock = session;
          started = true;
        });
        return started ? opening(session) : 'That task or mock has already been handled. Ask for today’s preparation or resume your current mock.';
      }
      case 'coach-profile': {
        if (!input) return showProfile(state.profile);
        const saved = await change(current => {
          const updated = profileChange(current.profile, input);
          if (JSON.stringify(updated) === JSON.stringify(current.profile)) return;
          current.profile = updated;
          current.basis += 1;
        });
        return showProfile(saved.profile);
      }
      case 'tracks': return Object.entries(TRACKS).map(([id, title]) => {
        const track = state.tracks[id];
        const keys = track?.topics || matchingTopics(id);
        const levels = keys.map(key => `${topics[key].title} · ${readiness(state.progress[key], day)}`);
        return `${id} · ${title} · ${track?.status || 'inactive'}${track ? ` · priority ${track.priority}` : ''}\n${levels.join(' / ')}\nStart with /mock quick ${keys[0]}`;
      }).join('\n\n');
      case 'track': {
        if (!Object.hasOwn(TRACKS, label) || !['activate', 'pause', 'resume', 'complete', 'prioritize'].includes(arg)) {
          throw new Error('Use /track activate TRACK or /track prioritize TRACK 1–5. Use /tracks for keys.');
        }
        const priority = Number(amount);
        if (arg === 'prioritize' && (!Number.isInteger(priority) || priority < 1 || priority > 5)) throw new Error('Priority must be 1–5.');
        const status = { activate: 'active', resume: 'active', pause: 'paused', complete: 'completed' };
        const saved = await change(current => {
          if (!current.tracks[label] && arg !== 'activate') throw new Error('Activate the track first.');
          const existing = current.tracks[label];
          if (existing && (arg === 'prioritize' ? existing.priority === priority : existing.status === status[arg])) return;
          const track = current.tracks[label] ??= newTrack(label);
          if (arg === 'prioritize') track.priority = priority;
          else track.status = status[arg];
          current.basis += 1;
        });
        return `${TRACKS[label]} is ${saved.tracks[label].status} at priority ${saved.tracks[label].priority}. Checkpoint: ${TOPICS[matchingTopics(label)[0]].checkpoint}`;
      }
      case 'plan': {
        if (arg === 'show' || arg === 'day') {
          const [plan, number] = activePlan(state, label, arg === 'day' ? amount : undefined);
          return renderRoadmap(plan, state, day, number);
        }
        const research = arg === 'research';
        const plan = await makePlan(research ? input.slice(arg.length).trim() : input, state, day, ask, createStableId('roadmap'));
        if (research && plan.company) throw new Error('Use /company research ID | PUBLIC QUERY for company reading.');
        const key = plan.units[0];
        const topic = topicFor(key, plan);
        const result = research ? await researchReadings({ query: plan.goal, topic, day, ask, inspect }) : null;
        const saved = await change(current => {
          if (current.basis !== state.basis) throw new Error('Preparation settings changed while planning. Please regenerate the preview.');
          current.pending = [...current.pending.slice(-5), { plan, basis: state.basis, day }];
          if (result?.sources.length) current.sources[key] = result.sources;
        });
        const note = result && !result.sources.length ? '\n\nThe public research request could not verify a new Day 1 reading.' : '';
        return `${renderRoadmap(plan, saved, day)}${note}\n\nPreview. Use /accept ${plan.id} to begin this roadmap.`;
      }
      case 'accept': {
        const saved = await change(current => {
          const preview = current.pending.find(item => item.plan.id === input);
          if (!preview || preview.basis !== current.basis || preview.day !== day) throw new Error('Preview expired or preparation settings changed. Generate a new plan.');
          const { plan } = preview;
          activatePlan(current, plan);
          current.pending = current.pending.filter(item => item !== preview);
          dialogFor(current, scope, day).daily = [planDay(plan, 1).key];
        });
        const company = saved.companies.find(item => item.plan?.id === input);
        const track = Object.keys(saved.tracks).find(key => saved.tracks[key].plan?.id === input);
        return `Roadmap accepted for ${company?.name || TRACKS[track]}. Use /today or /plan day ${company?.id || track} 1.`;
      }
      case 'today': return today(input, state, day, scope);
      case 'company': return companyAction(input, state, day);
      case 'learn':
      case 'revise': {
        const key = resolveTopic(input, state);
        if (!key) return 'No exact catalog match yet. Use /plan 1 week | YOUR TOPIC for a custom plan, or /research PUBLIC TOPIC to verify reading.';
        return renderTask(key, topics[key], command === 'learn' ? 'Study and implement' : 'Revision', state.profile.minutes, day, state);
      }
      case 'research':
      case 'source': {
        const [target, ...search] = command === 'research' ? input.split('|') : [input];
        const key = command === 'research' ? resolveTopic(target.trim(), state) : null;
        const topic = topics[key];
        if (search.length && !key) throw new Error('Use /research TOPIC-KEY | PUBLIC SEARCH TERMS to attach reading.');
        const query = clean(search.join('|') || topic?.reading || topic?.title || target,
          command === 'source' ? 1400 : 180, 'Public research input');
        if (/\n/.test(query)) throw new Error('Use a short public topic or URL. Keep private interview details out of research.');
        const result = await researchReadings({ query, topic, day, ask, inspect, direct: command === 'source' });
        if (key) {
          await change(current => {
            if (result.sources.length) current.sources[key] = result.sources;
            else if (current.sources[key]?.length) current.sources[key] = current.sources[key].map(item => ({ ...item, status: 'recheck' }));
            else if (topic.source) current.sources[key] = [{ ...topic.source, day: topic.source.reviewed, status: 'recheck' }];
          });
        }
        return renderReadings(result, query);
      }
      case 'reading': {
        const [target, ...question] = input.split('|');
        const key = resolveTopic(target.trim(), state);
        const prompt = clean(question.join('|'), 700, 'Reading question');
        const selected = state.sources[key]?.[0];
        if (!selected?.excerpt || selected.status !== 'verified' || age(day, selected.day) > 120) {
          return 'Use /research TOPIC first so I can answer from an inspected source excerpt.';
        }
        const output = await ask('reading', { question: prompt, excerpt: selected.excerpt });
        if (!output || /https?:\/\//i.test(output.answer) || (output.quote && !selected.excerpt.includes(output.quote))) {
          return 'I could not validate a source-based answer. Open the section using /research or ask about a narrower point.';
        }
        return output.quote ? `${output.answer}\n\n${readingLink(selected)} · opened ${selected.day}` :
          'The inspected passage does not support an answer. Try another verified section.';
      }
      case 'done': {
        const [keyInput, ...notes] = input.split('|');
        const key = resolveTopic(keyInput.trim(), state);
        if (!key) throw new Error('Use /done TOPIC-KEY | optional insight.');
        const note = notes.length ? clean(notes.join('|'), 500, 'Learning insight') : '';
        const saved = await change(current => recordStudy(current, key, day, note));
        return `Study recorded for ${topics[key].title}. Observed readiness · ${readiness(saved.progress[key], day)}.`;
      }
      case 'mock': {
        if (!input) return state.activeMock ? opening(state.activeMock) : 'Use /mock strict design, /mock practice TOPIC, /mock quick TOPIC or /mock company COMPANY_ID.';
        if (state.activeMock) throw new Error('Resume the current mock with /mock or finish it with /finish.');
        const [mode, ...selection] = input.split(/\s+/);
        const target = selection.join(' ');
        const company = mode === 'company' ? state.companies.find(item => item.id === target && item.status === 'active') : null;
        const key = company?.topics[0] || (mode !== 'company' ? resolveTopic(target, state) : null);
        if (!key) throw new Error('Select a known topic or active company with mapped requirements.');
        const session = mockSession(createStableId('coaching-mock'), key, topics[key], mode,
          now.toISOString(), state.profile.level, company);
        session.chatScope = scope;
        await change(current => {
          if (current.activeMock) throw new Error('A mock already started. Use /mock to resume.');
          current.activeMock = session;
        });
        return opening(session);
      }
      case 'review-mock': {
        if (state.activeMock) return 'A mock is already in progress. Say “Resume my mock” or “End the mock” before starting a review.';
        const period = Number(input);
        if (!Number.isInteger(period) || period < 1 || period > 365) return 'Choose a review period between one day and one year.';
        const from = dateOffset(day, 1 - period);
        const keys = reviewTopics(state, topics, from, day).slice(0, period <= 7 ? 3 : period <= 14 ? 4 : 5);
        if (!keys.length) return `There’s no recorded study or mock practice from ${from} through ${day}. Ask what to prepare today to start building review material.`;
        const cards = keys.map(key => {
          const { title, exercise, questions } = topics[key];
          const attempts = state.progress[key]?.observations.length || 0;
          return { key, title, exercise, question: questions[attempts % questions.length] };
        });
        const session = mockSession(createStableId('coaching-mock'), keys[0], topics[keys[0]],
          'practice', now.toISOString(), state.profile.level);
        Object.assign(session, {
          title: `Review of the last ${period} days`, mode: 'review', limit: cards.length, question: cards[0].question,
          review: { from, through: day, cards }, chatScope: scope
        });
        await change(current => {
          if (current.activeMock) throw new Error('A mock already started. Resume it before starting a review.');
          current.activeMock = session;
        });
        return opening(session);
      }
      case 'hint': {
        const session = state.activeMock;
        if (!session) throw new Error('Start or resume a mock with /mock.');
        if (session.lastHint?.question === session.question) return session.lastHint.text;
        const provided = await ask('hint', {
          topic: session.review?.cards[session.turns.length].title || session.title,
          question: session.question,
          previous: session.review ? '' : session.turns.at(-1)?.answer.slice(0, 1200) || ''
        });
        const hint = provided && !/https?:\/\/|\n/.test(provided.hint) ? provided.hint :
          'Identify the constraint your answer depends on, then walk through a small example where that constraint fails.';
        await change(current => {
          if (current.activeMock?.id !== session.id || current.activeMock.revision !== session.revision) throw new Error('The mock changed. Use /mock to see the current question.');
          current.activeMock.hints += 1;
          current.activeMock.lastHint = { question: session.question, text: hint };
          current.activeMock.revision += 1;
        });
        return hint;
      }
      case 'answer':
      case 'finish':
      case 'feedback': {
        const receipt = command === 'feedback' ? state.sessions.find(item => item.id === input) : null;
        const session = receipt ? { ...await readJson(sessionFile(receipt.id)), ...receipt } : state.activeMock;
        if (!session) throw new Error('No matching mock session. Use /mock to start or resume.');
        if (command === 'feedback' && !receipt) throw new Error('Use a finished mock ID to review feedback.');
        if (session.assessment) return report(session, state.progress[session.key], day);
        const revision = session.revision;
        if (command === 'answer') {
          const answer = clean(input, 10000, 'Answer');
          const previous = session.turns.at(-1);
          if (previous?.answer === answer) return `That answer was already recorded. Current question: ${session.question}`;
          session.turns.push({ question: session.question, answer, at: now.toISOString() });
        }
        const finished = command !== 'answer' || session.turns.length >= session.limit;
        if (finished) {
          session.finished ??= now.toISOString();
          session.assessment = await assess(ask, session);
        } else if (session.review) {
          session.question = session.review.cards[session.turns.length].question;
        } else {
          session.question = await nextQuestion(ask, { ...session, turns: session.turns.slice(0, -1) }, session.turns.at(-1).answer);
        }
        session.revision += 1;
        const saved = await change(async current => {
          const original = command === 'feedback' ? current.sessions.find(item => item.id === session.id) : current.activeMock;
          if (original?.id !== session.id || original.revision !== revision) throw new Error('The mock changed during evaluation. Use /mock or /feedback to reload it.');
          if (!finished) current.activeMock = session;
          else {
            const receipt = {
              id: session.id, key: session.key, company: session.company, finished: session.finished,
              turnCount: session.turns.length, revision: session.revision, assessment: session.assessment,
              ...(session.review ? { reviewKeys: session.review.cards.slice(0, session.turns.length).map(card => card.key) } : {})
            };
            if (command === 'feedback') current.sessions[current.sessions.indexOf(original)] = receipt;
            else {
              const { assessment, ...transcript } = session;
              await writeJson(sessionFile(session.id), transcript);
              current.sessions.push(receipt);
              current.activeMock = null;
            }
            updateMockProgress(current, session);
          }
        });
        return finished ? report(session, saved.progress[session.key], day) : session.review ? reviewQuestion(session) : session.question;
      }
      case 'review': {
        const period = input ? Number(input) : 30;
        if (!Number.isInteger(period) || period < 1 || period > 365) throw new Error('Use /review or /review NUMBER (1–365 days).');
        const scope = new Set([
          ...Object.values(state.tracks).filter(item => item.status === 'active').flatMap(item => item.topics),
          ...state.companies.filter(item => item.status === 'active').flatMap(item => item.topics)
        ]);
        const stale = Object.entries(topics).filter(([key, topic]) => {
          const source = state.sources[key]?.[0];
          return (scope.size ? scope.has(key) : true) &&
            (source ? source.status !== 'verified' || age(day, source.day) > 120 : topic.source && age(day, topic.source.reviewed) > 120);
        });
        const recent = Object.entries(state.progress).sort((a, b) => (b[1].day || '').localeCompare(a[1].day || '')).slice(0, 10);
        const from = dateOffset(day, 1 - period);
        const scheduledStudy = Object.values(state.progress).reduce((count, value) =>
          count + value.notes.filter(note => note.day >= from && note.day <= day).length, 0);
        const practiced = state.sessions.filter(item => item.turnCount && item.finished.slice(0, 10) >= from && item.finished.slice(0, 10) <= day).length;
        const summary = recent.map(([key, value]) => {
          const notes = value.notes.at(-1)?.insights.at(-1);
          const gaps = Object.values(value.weaknesses).filter(item => item.count && age(day, item.day) <= 120)
            .map(item => `${item.dimension} (${item.count})`).join(', ');
          return `- ${topics[key]?.title || key} · ${readiness(value, day)} · ${value.day || 'no attempt yet'} · ${value.study} study / ${value.observations.length} observed${gaps ? ` · gaps ${gaps}` : ''}${notes ? `\n  Recent insight: ${notes}` : ''}`;
        });
        return [
          '**Preparation review**',
          state.lastActivity ? `Last activity ${state.lastActivity} · ${Math.max(0, age(day, state.lastActivity))} day(s) ago.` : 'No preparation has been logged.',
          `Last ${period} days · ${scheduledStudy} recorded study sessions and ${practiced} answered mocks.`,
          ...summary,
          ...(stale.length ? [`Readings due for verification: ${stale.slice(0, 6).map(([, topic]) => topic.title).join(', ')}.`] : []),
          'Use /research PUBLIC TOPIC to recheck materials or compare current guidance on an emerging topic. Review results before changing your plan.'
        ].join('\n');
      }
      default: return HELP;
    }
  };
}
