import path from 'node:path';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { readJson, readJsonl, writeMarkdown } from './storage.mjs';
import { renderMentoredRoadmapMarkdown } from './mentor.mjs';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_QUERY_LENGTH = 1_000;
const MAX_SESSION_EVENTS = 80;
const MAX_NOTE_BYTES = 256_000;
const MAX_FILES_SCANNED = 200;
const MAX_RESULTS = 5;
const MAX_EXCERPT = 1_200;
const MAX_PRIOR_RESULTS = 3;
const STOP_WORDS = new Set(['a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'how', 'in', 'is', 'it', 'of', 'on', 'or', 'that', 'the', 'this', 'to', 'what', 'when', 'where', 'which', 'with']);

function requiredText(value, name, max = 4_000) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} is required.`);
  if (value.length > max) throw new Error(`${name} exceeds ${max} characters.`);
  return value.trim();
}

function oneLine(value) {
  return String(value).replace(/\s+/g, ' ').trim();
}

function validDate(value) {
  if (!DATE.test(value)) throw new Error('date must use YYYY-MM-DD.');
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== value) throw new Error('date must use YYYY-MM-DD.');
  return value;
}

function dateInTimezone(value, timezone) {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(value);
    const item = Object.fromEntries(parts.map(part => [part.type, part.value]));
    return `${item.year}-${item.month}-${item.day}`;
  } catch {
    throw new Error(`Invalid learner timezone: ${timezone}`);
  }
}

function tokens(value) {
  return [...new Set(String(value).toLowerCase().normalize('NFKC').match(/[\p{L}\p{N}]{2,}/gu) || [])]
    .filter(token => !STOP_WORDS.has(token));
}

function noteDirectory(files, programId) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(programId)) throw new Error('Invalid program ID.');
  return path.join(files.programsDir, programId, 'notes');
}

function sessionFile(files, programId, date) {
  return path.join(files.programsDir, programId, 'sessions', `${date}.jsonl`);
}

function dayMatches(timestamp, date, timezone) {
  if (!timestamp) return false;
  const value = new Date(timestamp);
  return !Number.isNaN(value.valueOf()) && dateInTimezone(value, timezone) === date;
}

async function eventsForDay(files, programId, date, timezone) {
  const center = Date.parse(`${date}T00:00:00Z`);
  const candidates = [-1, 0, 1].map(offset => new Date(center + offset * 86_400_000).toISOString().slice(0, 10));
  const events = [];
  for (const candidate of candidates) events.push(...await readJsonl(sessionFile(files, programId, candidate)));
  return events.filter(event => dayMatches(event.at, date, timezone)).slice(-MAX_SESSION_EVENTS);
}

function resourcesFile(files, programId) {
  return path.join(files.programsDir, programId, 'resources.json');
}

function cleanStrings(value, name, maxItems = 12) {
  if (!Array.isArray(value)) throw new Error(`${name} must be an array.`);
  return value.slice(0, maxItems).map((item, index) => requiredText(item, `${name}[${index}]`));
}

function cleanConsolidation(value, sources) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Knowledge consolidation returned an invalid result.');
  const byId = new Map(sources.map(source => [source.id, source]));
  const meaningfulQa = (Array.isArray(value.meaningful_qa) ? value.meaningful_qa : []).slice(0, 12).map((item, index) => ({
    question: requiredText(item?.question, `meaningful_qa[${index}].question`),
    answer: requiredText(item?.answer, `meaningful_qa[${index}].answer`)
  }));
  const sourceReferences = (Array.isArray(value.source_references) ? value.source_references : []).slice(0, 12).map((item, index) => {
    const source = byId.get(item?.source_id);
    if (!source || source.access_status !== 'reviewed') throw new Error(`Consolidation referenced an unavailable source: ${item?.source_id}`);
    const locator = requiredText(item?.locator, `source_references[${index}].locator`);
    const locations = new Set((source.sections || []).flatMap(section => [section.label.toLowerCase(), section.locator.toLowerCase()]));
    if (!locations.has(locator.toLowerCase())) throw new Error(`Consolidation referenced an unreviewed location: ${locator}`);
    return { source, locator, note: requiredText(item?.note, `source_references[${index}].note`) };
  });
  const gaps = (Array.isArray(value.knowledge_gaps) ? value.knowledge_gaps : []).slice(0, 12).map((item, index) => ({
    concept: requiredText(item?.concept, `knowledge_gaps[${index}].concept`),
    evidence: requiredText(item?.evidence, `knowledge_gaps[${index}].evidence`),
    next_step: requiredText(item?.next_step, `knowledge_gaps[${index}].next_step`)
  }));
  return {
    key_learnings: cleanStrings(value.key_learnings, 'key_learnings'),
    meaningful_qa: meaningfulQa,
    examples: cleanStrings(value.examples, 'examples', 8),
    source_references: sourceReferences,
    knowledge_gaps: gaps
  };
}

function cleanFinalSummary(value, sources) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Final summary returned an invalid result.');
  const ids = new Set(sources.filter(source => source.access_status === 'reviewed').map(source => source.id));
  const sourceIds = cleanStrings(value.source_ids, 'source_ids', 12);
  if (sourceIds.some(id => !ids.has(id))) throw new Error('Final summary referenced a source outside the completed program.');
  return {
    overview: requiredText(value.overview, 'overview'),
    achievements: cleanStrings(value.achievements, 'achievements'),
    key_learnings: cleanStrings(value.key_learnings, 'key_learnings'),
    next_steps: cleanStrings(value.next_steps, 'next_steps'),
    source_ids: sourceIds
  };
}

function renderDailyNote(program, date, result, events, activityTasks, questions, consolidatedAt) {
  const taskIds = new Set(events.map(event => event.task_id).filter(Boolean));
  const activityTaskIds = new Set(activityTasks.map(task => task.id));
  const tasks = program.daily_tasks.filter(task => taskIds.has(task.id) || activityTaskIds.has(task.id));
  const lines = [
    `# ${oneLine(program.title)} — ${date}`,
    '',
    `- Consolidated: ${consolidatedAt}`,
    `- Program: ${program.id}`,
    '',
    '## Tasks',
    '',
    ...(tasks.length ? tasks.map(task => `- ${oneLine(task.title)} (${task.id}): ${task.status}`) : ['- No task status changed in this session.']),
    '',
    '## Key learnings',
    '',
    ...(result.key_learnings.length ? result.key_learnings.map(item => `- ${oneLine(item)}`) : ['- No durable learning was identified.']),
    '',
    '## Meaningful Q&A',
    ''
  ];
  if (result.meaningful_qa.length) {
    for (const item of result.meaningful_qa) lines.push(`### ${oneLine(item.question)}`, '', oneLine(item.answer), '');
  } else lines.push('No meaningful Q&A was recorded.', '');
  lines.push('## Examples and exercises', '', ...(result.examples.length ? result.examples.map(item => `- ${oneLine(item)}`) : ['- None recorded.']), '', '## Reviewed sources', '');
  if (result.source_references.length) {
    for (const item of result.source_references) lines.push(`- [${oneLine(item.source.title)}](${item.source.final_url || item.source.canonical_url}) — ${oneLine(item.locator)}: ${oneLine(item.note)} (${item.source.id})`);
  } else lines.push('- No reviewed source was cited in this note.');
  lines.push('', '## Knowledge gaps', '', ...(result.knowledge_gaps.length ? result.knowledge_gaps.map(item => `- **${oneLine(item.concept)}:** ${oneLine(item.evidence)} Next: ${oneLine(item.next_step)}`) : ['- No evidence-based gap was identified.']), '', '## Open questions', '', ...(questions.length ? questions.map(item => `- ${oneLine(item.text)} (${item.id})`) : ['- None.']), '');
  return lines.join('\n');
}

function renderRoadmap(program) {
  if (program.learning) return renderMentoredRoadmapMarkdown(program);
  const completed = new Set(program.progress?.completed_task_ids || []);
  const lines = [`# ${oneLine(program.title)} — Roadmap`, '', `Status: ${program.status}`, '', '## Milestones', ''];
  for (const milestone of program.milestones) lines.push(`- ${oneLine(milestone.title)} — ${oneLine(milestone.outcome)}`);
  lines.push('', '## Tasks', '');
  for (const task of program.daily_tasks) lines.push(`- [${completed.has(task.id) ? 'x' : ' '}] ${oneLine(task.title)} (${task.id}) — ${task.estimated_minutes} minutes`);
  lines.push('', '## Knowledge gaps', '');
  const openGaps = (program.knowledge_gaps || []).filter(gap => gap.status === 'open');
  lines.push(...(openGaps.length ? openGaps.map(gap => `- ${oneLine(gap.concept)} — ${oneLine(gap.next_step)}`) : ['- None currently recorded.']), '');
  return lines.join('\n');
}

function renderFinalSummary(program, summary, sources, notes, completedAt) {
  const byId = new Map(sources.map(source => [source.id, source]));
  const completed = program.daily_tasks.filter(task => task.status === 'completed');
  const unfinished = program.daily_tasks.filter(task => task.status !== 'completed');
  const demonstrated = program.understanding.filter(item => item.level === 'demonstrated');
  const gaps = (program.knowledge_gaps || []).filter(item => item.status === 'open');
  const questions = program.open_questions.filter(item => item.status === 'open');
  const lines = [
    `# ${oneLine(program.title)} — Final Summary`, '', `- Completed: ${completedAt}`, `- Goal: ${oneLine(program.goal)}`, '',
    '## Overview', '', oneLine(summary.overview), '',
    '## Progress', '', `- Completed tasks: ${completed.length}/${program.daily_tasks.length}`, ...completed.map(task => `- Completed: ${oneLine(task.title)} (${task.id})`), ...unfinished.map(task => `- Unfinished: ${oneLine(task.title)} (${task.id})`), '',
    '## Demonstrated understanding', '', ...(demonstrated.length ? demonstrated.map(item => `- ${oneLine(item.concept)}: ${oneLine(item.evidence)}`) : ['- No demonstrated-understanding evidence was recorded.']), '',
    '## Achievements', '', ...summary.achievements.map(item => `- ${oneLine(item)}`), '',
    '## Key learnings', '', ...summary.key_learnings.map(item => `- ${oneLine(item)}`), '',
    '## Remaining knowledge gaps', '', ...(gaps.length ? gaps.map(item => `- ${oneLine(item.concept)}: ${oneLine(item.next_step)}`) : ['- None recorded.']), '',
    '## Open questions', '', ...(questions.length ? questions.map(item => `- ${oneLine(item.text)} (${item.id})`) : ['- None.']), '',
    '## Key sources', ''
  ];
  if (summary.source_ids.length) {
    for (const id of summary.source_ids) {
      const source = byId.get(id);
      lines.push(`- [${oneLine(source.title)}](${source.final_url || source.canonical_url}) (${id})`);
    }
  } else lines.push('- No reviewed source was selected for the final summary.');
  lines.push('', '## Notes', '', ...(notes.length ? notes.map(note => `- [${note.date}](${note.path.replace(/^notes\//, '')})`) : ['- No dated notes were consolidated.']), '', '## Suggested next steps', '', ...summary.next_steps.map(item => `- ${oneLine(item)}`), '');
  return lines.join('\n');
}

function excerpt(text, queryTokens) {
  const lower = text.toLowerCase();
  const indexes = queryTokens.map(token => lower.indexOf(token)).filter(index => index >= 0);
  const start = indexes.length ? Math.max(0, Math.min(...indexes) - 250) : 0;
  return oneLine(text.slice(start, start + MAX_EXCERPT));
}

export function createConsolidationService({ files, programs, provider, profile, now = () => new Date() }) {
  if (!files?.programsDir || !programs?.read) throw new Error('Program storage is required for consolidation.');

  async function resourceRecords(program) {
    const { sources } = await readJson(resourcesFile(files, program.id), { version: 1, sources: [], queries: [] });
    return [...sources, ...Object.values(program.learning?.resources || {})];
  }

  async function consolidate({ program: reference, date, instructions = '' }) {
    if (!provider?.consolidateKnowledge) throw new Error('The configured provider does not support knowledge consolidation.');
    const program = await programs.read(reference);
    const learner = await profile();
    const day = date ? validDate(date) : dateInTimezone(now(), learner.timezone);
    const events = await eventsForDay(files, program.id, day, learner.timezone);
    const understanding = program.understanding.filter(item => dayMatches(item.assessed_at, day, learner.timezone)).slice(-25);
    const questions = program.open_questions.filter(item => dayMatches(item.created_at, day, learner.timezone) || dayMatches(item.resolved_at, day, learner.timezone));
    const tasks = program.daily_tasks.filter(item => dayMatches(item.completed_at, day, learner.timezone));
    const attempts = (program.learning?.attempts || []).filter(attempt => dayMatches(attempt.completed_at, day, learner.timezone)).slice(-8);
    if (!events.length && !understanding.length && !questions.length && !tasks.length && !attempts.length) throw new Error(`No learning activity exists for ${day}.`);
    const assigned = attempts.map(attempt => program.learning.lessons[attempt.task_id]?.primary?.source_id);
    const eventSourceIds = new Set([...assigned, ...events.flatMap(event => event.source_ids || [])].filter(Boolean).slice(0, 12));
    const sources = (await resourceRecords(program)).filter(source => eventSourceIds.has(source.id) && source.access_status === 'reviewed');
    const raw = await provider.consolidateKnowledge({ instructions, context: {
      learner: { learning_preferences: learner.learning_preferences },
      program: { id: program.id, title: program.title, goal: program.goal },
      date: day,
      tasks,
      understanding,
      assessment_summaries: attempts.map(({ summary, score, outcome, next_action }) => ({ summary, score, outcome, next_action })),
      open_questions: questions,
      session_events: events,
      reviewed_sources: sources.map(source => ({ id: source.id, title: source.title, final_url: source.final_url, sections: source.sections, summary: source.summary }))
    } });
    const result = cleanConsolidation(raw, sources);
    const timestamp = now().toISOString();
    const markdown = renderDailyNote(program, day, result, events, tasks, program.open_questions.filter(item => item.status === 'open'), timestamp);
    const relativePath = `notes/${day}.md`;
    await writeMarkdown(path.join(noteDirectory(files, program.id), `${day}.md`), markdown);
    const updated = await programs.recordConsolidation(program.id, { date: day, path: relativePath, gaps: result.knowledge_gaps });
    await writeMarkdown(path.join(noteDirectory(files, program.id), 'roadmap.md'), renderRoadmap(updated));
    return { program_id: program.id, date: day, path: relativePath, markdown, knowledge_gaps: result.knowledge_gaps };
  }

  async function search({ query, program: reference, statuses, limit = MAX_RESULTS } = {}) {
    const text = requiredText(query, 'query', MAX_QUERY_LENGTH);
    const queryTokens = tokens(text);
    if (!queryTokens.length) throw new Error('query must contain a meaningful search term.');
    const summaries = reference ? [await programs.resolve(reference)] : await programs.list({ includeArchived: true });
    const allowedStatuses = statuses ? new Set(statuses) : null;
    const results = [];
    let scanned = 0;
    for (const summary of summaries) {
      if (allowedStatuses && !allowedStatuses.has(summary.status)) continue;
      const program = await programs.read(summary.id);
      const directory = noteDirectory(files, program.id);
      let entries;
      try { entries = await readdir(directory, { withFileTypes: true }); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
        if (scanned >= MAX_FILES_SCANNED) break;
        if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
        const file = path.resolve(directory, entry.name);
        if (!file.startsWith(`${path.resolve(directory)}${path.sep}`)) continue;
        const info = await lstat(file);
        if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_NOTE_BYTES) continue;
        scanned += 1;
        const markdown = await readFile(file, 'utf8');
        const haystack = `${program.title} ${program.goal} ${markdown}`.toLowerCase();
        const matched = queryTokens.filter(token => haystack.includes(token));
        if (matched.length < Math.max(1, Math.ceil(queryTokens.length / 2))) continue;
        const contentMatches = matched.filter(token => markdown.toLowerCase().includes(token)).length;
        const score = matched.length * 10 + contentMatches * 3;
        results.push({ program_id: program.id, program_title: program.title, program_status: program.status, note: entry.name, score, excerpt: excerpt(markdown, matched) });
      }
      if (scanned >= MAX_FILES_SCANNED) break;
    }
    const perProgram = new Map();
    return results.sort((left, right) => right.score - left.score || right.note.localeCompare(left.note)).filter(item => {
      const count = perProgram.get(item.program_id) || 0;
      if (count >= 2) return false;
      perProgram.set(item.program_id, count + 1);
      return true;
    }).slice(0, Math.min(Number(limit) || MAX_RESULTS, MAX_RESULTS));
  }

  async function priorKnowledge(query) {
    const results = await search({ query, statuses: ['completed'], limit: MAX_PRIOR_RESULTS });
    const seen = new Set();
    return results.filter(item => {
      if (seen.has(item.program_id)) return false;
      seen.add(item.program_id);
      return true;
    }).slice(0, MAX_PRIOR_RESULTS).map(item => ({ program_id: item.program_id, program_title: item.program_title, note: item.note, excerpt: item.excerpt.slice(0, 900) }));
  }

  async function complete(reference, instructions = '') {
    if (!provider?.summarizeProgram) throw new Error('The configured provider does not support final program summaries.');
    const program = await programs.read(reference);
    const resources = await resourceRecords(program);
    const notes = Array.isArray(program.progress?.notes) ? program.progress.notes.slice(-50) : [];
    const noteExcerpts = [];
    for (const note of notes.slice(-12)) {
      const file = path.join(noteDirectory(files, program.id), path.basename(note.path));
      try { noteExcerpts.push({ date: note.date, excerpt: oneLine((await readFile(file, 'utf8')).slice(0, 2_000)) }); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    const raw = await provider.summarizeProgram({ instructions, context: {
      program: { id: program.id, title: program.title, goal: program.goal, tasks: program.daily_tasks.map(({ id, title, status, learning_status }) => ({ id, title, status, learning_status })) },
      understanding: program.understanding.slice(-50),
      assessment_summaries: (program.learning?.attempts || []).slice(-30).map(({ summary, score, outcome }) => ({ summary, score, outcome })),
      knowledge_gaps: (program.knowledge_gaps || []).slice(-50),
      open_questions: program.open_questions.filter(item => item.status === 'open').slice(-50),
      notes: noteExcerpts,
      reviewed_sources: resources.filter(source => source.access_status === 'reviewed').slice(-20).map(source => ({ id: source.id, title: source.title, summary: source.summary }))
    } });
    const summary = cleanFinalSummary(raw, resources);
    const timestamp = now().toISOString();
    const markdown = renderFinalSummary(program, summary, resources, notes, timestamp);
    const file = path.join(noteDirectory(files, program.id), 'final-summary.md');
    await writeMarkdown(file, markdown);
    await programs.recordFinalSummary(program.id, { path: 'notes/final-summary.md', completedAt: timestamp });
    const completed = await programs.setStatus(program.id, 'completed');
    await writeMarkdown(path.join(noteDirectory(files, program.id), 'roadmap.md'), renderRoadmap(completed));
    return { program: completed, path: 'notes/final-summary.md', markdown };
  }

  async function reopen(reference) {
    const active = await programs.setStatus(reference, 'active');
    const program = await programs.select(active.id);
    await writeMarkdown(path.join(noteDirectory(files, program.id), 'roadmap.md'), renderRoadmap(program));
    return program;
  }

  return { consolidate, search, priorKnowledge, complete, reopen };
}
