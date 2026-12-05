import { BACKEND_SEQUENCE, TOPICS, TRACKS, matchingTopics } from './coaching-topics.mjs';
import { readingLink } from './coaching-research.mjs';

export const DAY = 86_400_000;
export const dateOffset = (date, days) => new Date(Date.parse(date) + DAY * days).toISOString().slice(0, 10);
export const age = (date, prior) => (Date.parse(date) - Date.parse(prior)) / DAY;
export const topicFor = (key, plan) => Object.hasOwn(TOPICS, key) ? TOPICS[key] : plan?.custom[key];
export const focusOf = query => matchingTopics(query)[0];
const SESSION_TYPES = ['Diagnostic', 'Study and implement', 'Failure exercise', 'Timed practice', 'Revision', 'Mock interview', 'Reattempt'];
const INTERVIEW_USE = {
  dsa: 'Interviewers use these tasks to see how you select a data structure and reason about bounds.',
  coding: 'A changing spec tests how you clarify, debug and explain your work under time pressure.',
  design: 'Design rounds test whether a system still meets user requirements under load and failure.',
  backend: 'Backend interviews probe where correctness lives and what you guarantee across timeouts and retries.',
  distributed: 'Service design rounds test whether you can reason about partially successful work.',
  database: 'Database rounds test whether you can explain observed behavior under realistic concurrency and load.',
  cloud: 'Cloud rounds connect a reliability or security requirement to concrete limits, recovery and cost.',
  platform: 'Platform rounds evaluate diagnosis and the operational consequences of a fix.',
  frontend: 'Frontend and full-stack rounds test state ownership, accessibility and failure handling.',
  ai: 'AI engineering rounds assess whether you can measure and operate a workflow under changing inputs.',
  behavioral: 'Behavioral interviews use specific past decisions to assess leadership, ownership and impact.',
  communication: 'Technical interviews test whether teammates can act on your reasoning and know its limits.'
};

export function readiness(progress, day) {
  const observed = progress?.observations.filter(item => age(day, item.day) >= 0 && age(day, item.day) <= 120)
    .sort((a, b) => a.day.localeCompare(b.day)) || [];
  if (!observed.length) return progress?.observations.length ? 'Not assessed recently' : 'Not assessed';
  const last = observed.at(-1);
  if (last.scores.some(score => score === 1)) return 'Beginner';
  if (!last.independent || last.scores.length < 3 || last.scores.some(score => score < 3)) return 'Developing';
  const complete = observed.filter(item => item.independent && item.scores.length >= 3 && item.scores.every(score => score >= 3));
  const distinct = new Map(complete.map(item => [item.sample, item]));
  const advanced = [...distinct.values()].filter(item => item.scores.filter(score => score === 4).length >= 3);
  if (advanced.length >= 3 && advanced.some(item => item.scenario === 'company') && advanced.some(item => item.scenario === 'strict')) return 'Expert';
  return advanced.length >= 2 ? 'Advanced' : 'Interview ready';
}

export function planInput(input, defaultMinutes) {
  const match = /^(\d+)\s*\s*(days?|weeks?|months?)\s*(?:\|\s*|(?:for\s+|of\s+))?([^|]+?)(?:\s*\|\s*(\d+))?$/i.exec(input.trim());
  if (!match) throw new Error('Use /plan 12 weeks | senior backend | 60. The last field is optional minutes per day.');
  const duration = Number(match[1]) * (/^m/i.test(match[2]) ? 30 : /^w/i.test(match[2]) ? 7 : 1);
  const goal = match[3].trim().replace(/\s+interview preparation(?: plan)?$/i, '');
  const minutes = Number(match[4] || defaultMinutes);
  if (!Number.isSafeInteger(duration) || duration < 1 || duration > 365 || !goal || goal.length > 180 ||
      !Number.isInteger(minutes) || minutes < 15 || minutes > 240) {
    throw new Error('Use 1–365 days, a goal of up to 180 characters, and 15–240 minutes per day.');
  }
  return { duration, goal, minutes };
}

export async function makePlan(input, state, day, ask, id) {
  const spec = planInput(input, state.profile.minutes);
  const matches = matchingTopics(spec.goal);
  const requestedDsa = /\b(?:dsa|data structures and algorithms)\b/i.test(spec.goal);
  const codingUnits = requestedDsa
    ? [...new Set([...matches, ...matchingTopics('dsa'), ...(/\bcoding\b/i.test(spec.goal) ? matchingTopics('coding') : [])])]
    : matches;
  const lead = matches[0];
  const suggestedTrack = lead && TOPICS[lead].track;
  const roleTrack = /\b(?:backend|\.net backend)\b/i.test(spec.goal) ? 'backend' : suggestedTrack;
  const company = state.companies.find(item => item.id === spec.goal || item.name.toLowerCase() === spec.goal.toLowerCase());
  const broadBackend = roleTrack === 'backend' && /\bbackend\b/i.test(spec.goal) && matches.every(key => TOPICS[key].track === 'backend');
  const focused = (matches.length === 1 || requestedDsa) && !broadBackend && !Object.hasOwn(TRACKS, spec.goal);
  const custom = {};
  const units = company?.topics || (broadBackend ? BACKEND_SEQUENCE : codingUnits);
  const broadTrack = Object.hasOwn(TRACKS, spec.goal);
  const draft = { id, track: company ? TOPICS[units[0]]?.track || 'backend' : roleTrack || 'backend', ...spec,
    company: company?.id || null, start: day, units, custom, assumption: '' };
  if (!company && !broadBackend && !broadTrack && !Object.hasOwn(TOPICS, spec.goal) && (focused || !matches.length)) {
    const { level, years, skills, roles, markets, preferences } = state.profile;
    const output = await ask('plan', {
      goal: spec.goal, seniority: level, years, skills, roles, markets, preferences, minutes: spec.minutes
    });
    if (output && !output.units.some(unit => /https?:\/\/|www\./i.test(Object.values(unit).join('\n')))) {
      if (!roleTrack) draft.track = output.track;
      const keys = output.units.map((unit, index) => {
        const key = `${id}-${index + 1}`;
        custom[key] = { ...unit, track: draft.track, questions: [unit.question] };
        return key;
      });
      draft.units = lead ? [...codingUnits, ...keys] : keys;
    } else if (lead) {
      draft.assumption = 'The planning model is unavailable. This preview uses the closest curated topic.';
    } else {
      throw new Error('The planning model is unavailable and this goal has no curated topic. Try /tracks for available starting points.');
    }
  }
  if (!draft.units.length) throw new Error('This company has no mapped preparation topics. Add concrete requirements first.');
  if (company?.date && company.date >= day) {
    const beforeInterview = Math.max(1, age(company.date, day));
    if (draft.duration > beforeInterview) {
      draft.duration = beforeInterview;
      draft.assumption = `The roadmap ends before the recorded interview on ${company.date}. Use /today after a date change.`;
    }
  }
  return draft;
}

export function planDay(plan, dayNumber) {
  const week = Math.floor((dayNumber - 1) / 7);
  const weekday = (dayNumber - 1) % 7;
  const lead = week % plan.units.length;
  const finalDay = dayNumber === plan.duration;
  const next = (lead + (weekday === 4 ? Math.max(0, week - 1) - week : 1) + plan.units.length) % plan.units.length;
  const index = weekday === 4 || weekday === 6 ? next : lead;
  const kind = finalDay && dayNumber > 1 ? 'Mock interview' :
    dayNumber === 1 ? SESSION_TYPES[0] :
    weekday === 0 ? (week >= plan.units.length ? 'Reattempt' : 'Diagnostic') : SESSION_TYPES[weekday];
  return { key: plan.units[index], kind };
}

export function sourceNote(topic, day, verified = []) {
  if (verified.length) {
    const item = verified[0];
    if (age(day, item.day) <= 120 && item.status === 'verified') return `${readingLink(item)} · opened ${item.day}`;
    if (item.status === 'recheck') return `The last check could not verify ${item.section}. Last successful check ${item.day}. Use /research ${topic.title} to retry.`;
  }
  if (!topic.source) return `No verified reading yet. Use /research ${topic.reading || topic.title}.`;
  const { url, section, reviewed } = topic.source;
  if (age(day, reviewed) > 120) return `${section} was last reviewed ${reviewed}. Use /research ${topic.title} to recheck access and applicability.`;
  return `[${section}](${url}) · catalog reviewed ${reviewed}`;
}

function variantFor(kind, exercise) {
  if (kind === 'Diagnostic') return `Attempt cold before reading. ${exercise}`;
  if (kind === 'Failure exercise') return `${exercise} Change one constraint after your first pass and show the first failure, the smallest fix and its cost.`;
  if (kind === 'Timed practice') return `${exercise} Think aloud, reserve the final five minutes for tests or a failure trace, and explain a rejected alternative.`;
  if (kind === 'Revision') return `Recreate your previous solution from memory and correct one weak spot. If you have no prior artifact, start here. ${exercise}`;
  if (kind === 'Mock interview') return `Run this as a timed interview. ${exercise} Defend your design against a follow-up before reading.`;
  if (kind === 'Reattempt') return `${exercise} Change the workload or input shape, and compare the result against your last attempt.`;
  return exercise;
}

export function renderTask(key, topic, kind, minutes, date, state, note = '', conversational = false) {
  const reading = minutes >= 30 ? 10 : 4;
  const checks = minutes >= 30 ? 5 : 3;
  const coding = ['coding', 'dsa', 'backend', 'frontend'].includes(topic.track);
  const practiceStack = coding ? state.profile.skills.filter(skill => /c#|\.net|javascript|typescript|node|python|java|rust|golang|kotlin|swift/i.test(skill)).slice(0, 3) : [];
  return [
    `**${topic.title}** · ${kind} · ${minutes} min${note ? ` · ${note}` : ''}`,
    `**Learning objective** ${topic.objective}`,
    INTERVIEW_USE[topic.track],
    `**Reading (${reading} min)** ${sourceNote(topic, date, state.sources[key])} ${kind === 'Diagnostic' || kind === 'Mock interview' ? 'Read after the cold attempt.' : ''}`.trim(),
    `Do (${minutes - reading - checks} min) ${variantFor(kind, topic.exercise)}`,
    practiceStack.length ? `Practice with a familiar stack from your profile where the exercise calls for code · ${practiceStack.join(', ')}.` : '',
    `Interview checks (${checks} min) ${topic.questions.join(' ')}`,
    `**Completion check** ${topic.checkpoint}`,
    state.profile.level === 'staff' || state.profile.level === 'principal' || state.profile.level === 'architect'
      ? 'Add an adoption decision with owner, rollout, rollback criteria, and cost. Explain the trade-off to a second team.' : '',
    conversational ? '' : `Record study with /done ${key}. For observed performance use /mock quick ${key}.`
  ].filter(Boolean).join('\n');
}

export function renderRoadmap(plan, state, day, start = 1, conversational = false) {
  const weekly = [];
  const milestones = [];
  const maxWeek = Math.ceil(plan.duration / 7);
  for (let week = 0; week < maxWeek; week += 1) {
    const topic = topicFor(plan.units[week % plan.units.length], plan);
    weekly.push(`Week ${week + 1} · ${topic.title} — ${topic.checkpoint}`);
    if (week % 4 === 3 || week === maxWeek - 1) {
      const end = dateOffset(plan.start, Math.min((week + 1) * 7, plan.duration) - 1);
      milestones.push(`By ${end}, compare a fresh ${topic.title.toLowerCase()} exercise with its prior attempt. Keep the completion criteria, then defend one changed constraint in a mock.`);
    }
  }
  const first = planDay(plan, start);
  const last = Math.min(plan.duration, start + 6);
  const menu = [];
  for (let n = start + 1; n <= last; n += 1) {
    const entry = planDay(plan, n);
    menu.push(`Day ${n} · ${entry.kind} · ${topicFor(entry.key, plan).title} · ${plan.minutes} min`);
  }
  return [
    `**${plan.goal}** · ${plan.duration} days · ${plan.minutes} min/day`,
    plan.assumption,
    start === 1 ? `Monthly milestones\n${milestones.join('\n')}\n\nWeekly objectives\n${weekly.join('\n')}` : '',
    `Day ${start} · ${dateOffset(plan.start, start - 1)}\n${renderTask(first.key, topicFor(first.key, plan), first.kind, plan.minutes, day, state, '', conversational)}`,
    menu.join('\n'),
    conversational ? 'Ask “What should I prepare today?” to get the next task.' :
      `Use /plan day ${plan.company || plan.track} NUMBER for any full daily brief after accepting.`
  ].filter(Boolean).join('\n\n');
}

export function todayCandidates(state, day) {
  const candidates = new Map();
  const add = (key, topic, candidate) => {
    if (state.tracks[topic.track]?.status === 'paused') return;
    const existing = candidates.get(key);
    if (!existing) candidates.set(key, { key, topic, ...candidate });
    else {
      const companies = [...new Set([...existing.companies, ...candidate.companies])];
      if (candidate.score > existing.score) Object.assign(existing, candidate);
      existing.companies = companies;
    }
  };
  for (const [track, entry] of Object.entries(state.tracks)) {
    if (entry.status !== 'active') continue;
    const elapsed = entry.plan && age(day, entry.plan.start);
    const planned = entry.plan && elapsed >= 0 && elapsed < entry.plan.duration ? planDay(entry.plan, elapsed + 1) : null;
    const keys = [...new Set([...(planned ? [planned.key] : []), ...entry.topics])];
    for (const key of keys) {
      const topic = topicFor(key, entry.plan);
      const progress = state.progress[key];
      const recent = progress?.day && age(day, progress.day) < 3 ? 13 : 0;
      const weakness = Object.values(progress?.weaknesses || {})
        .filter(item => age(day, item.day) <= 120 && item.count > 0).sort((a, b) => b.count - a.count)[0];
      add(key, topic, {
        track, score: entry.priority * 5 + (planned?.key === key ? 5 : 0) + (weakness ? 20 + Math.min(weakness.count, 3) * 4 : 0) - recent,
        kind: weakness ? 'Reattempt' : planned?.key === key ? planned.kind : progress ? 'Revision' : 'Diagnostic',
        why: weakness ? `Observed gap in ${weakness.dimension}. ${weakness.next}` : TRACKS[track],
        companies: []
      });
    }
  }
  for (const company of state.companies) {
    if (company.status !== 'active') continue;
    const days = company.date ? age(company.date, day) : 30;
    if (days < 0) continue;
    for (const key of company.topics) {
      const progress = state.progress[key];
      if (progress?.day === day && progress.last_action === 'study') continue;
      const level = readiness(progress, day);
      add(key, TOPICS[key], {
        track: TOPICS[key].track,
        score: 24 + Math.max(0, 16 - days) * 2 - (/ready|Advanced|Expert/.test(level) ? 20 : 0),
        kind: progress?.observations.length ? 'Timed practice' : 'Diagnostic',
        why: company.date ? `${company.name} on ${company.date}` : `${company.name} · date open`,
        companies: [company.name]
      });
    }
  }
  const sorted = [...candidates.values()].filter(item => state.progress[item.key]?.day !== day || state.progress[item.key]?.last_action !== 'study');
  sorted.forEach(item => { item.score += Math.max(0, Math.min(4, item.companies.length - 1)) * 3; });
  return sorted.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
}
