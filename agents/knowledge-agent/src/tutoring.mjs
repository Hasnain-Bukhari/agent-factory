import path from 'node:path';
import { readdir } from 'node:fs/promises';
import { appendJsonl, readJsonl } from './storage.mjs';

const MAX_SESSION_EVENTS = 24;
const MAX_SOURCES = 3;
const MAX_TEXT = 10_000;

function requiredText(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} is required.`);
  if (value.length > MAX_TEXT) throw new Error(`${name} exceeds ${MAX_TEXT} characters.`);
  return value.trim();
}

function sessionDirectory(files, programId) {
  return path.join(files.programsDir, programId, 'sessions');
}

function sessionFile(files, programId, now) {
  return path.join(sessionDirectory(files, programId), `${now.toISOString().slice(0, 10)}.jsonl`);
}

async function recentEvents(files, programId) {
  let names = [];
  try {
    names = (await readdir(sessionDirectory(files, programId))).filter(name => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)).sort().slice(-3);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const events = [];
  for (const name of names) events.push(...await readJsonl(path.join(sessionDirectory(files, programId), name)));
  return events.slice(-MAX_SESSION_EVENTS);
}

function sourceIdsFromText(text) {
  return [...new Set(text.match(/src-[a-f0-9]{16}/gi) || [])].slice(0, MAX_SOURCES);
}

function lastSourceIds(events) {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (Array.isArray(events[index].source_ids) && events[index].source_ids.length) return events[index].source_ids.slice(0, MAX_SOURCES);
  }
  return [];
}

function cleanTutorResult(result, evidence) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('Tutor returned an invalid result.');
  const sources = new Map(evidence.map(item => [item.source.id, item.source]));
  const sourceClaims = (Array.isArray(result.source_claims) ? result.source_claims : []).map((item, index) => {
    const source = sources.get(item?.source_id);
    if (!source) throw new Error(`Tutor cited a source that was not supplied: ${item?.source_id}`);
    const locator = requiredText(item.locator, `source_claims[${index}].locator`);
    const reviewedLocations = new Set((source.sections || []).flatMap(section => [section.label.toLowerCase(), section.locator.toLowerCase()]));
    if (!reviewedLocations.has(locator.toLowerCase())) throw new Error(`Tutor cited an unreviewed location: ${locator}`);
    return { claim: requiredText(item.claim, `source_claims[${index}].claim`), source_id: source.id, locator };
  });
  const explanation = requiredText(result.explanation, 'explanation');
  const examples = (Array.isArray(result.examples) ? result.examples : []).slice(0, 4).map((item, index) => requiredText(item, `examples[${index}]`));
  const exercise = result.exercise == null ? null : requiredText(result.exercise, 'exercise');
  const unresolvedQuestion = result.unresolved_question == null ? null : requiredText(result.unresolved_question, 'unresolved question');
  return { source_claims: sourceClaims, explanation, examples, exercise, unresolved_question: unresolvedQuestion };
}

function cleanAssessment(result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('Assessment returned an invalid result.');
  if (!['insufficient', 'partial', 'demonstrated'].includes(result.level)) throw new Error('Assessment returned an invalid understanding level.');
  return {
    feedback: requiredText(result.feedback, 'assessment feedback'),
    level: result.level,
    evidence: requiredText(result.evidence, 'assessment evidence'),
    next_step: requiredText(result.next_step, 'assessment next step'),
    unresolved_question: result.unresolved_question == null ? null : requiredText(result.unresolved_question, 'unresolved question')
  };
}

function cleanDailyLesson(result, evidence) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('Daily lesson provider returned an invalid result.');
  const sources = new Map(evidence.map(item => [item.source.id, item.source]));
  const sourceClaims = (Array.isArray(result.source_claims) ? result.source_claims : []).map((item, index) => {
    const source = sources.get(item?.source_id);
    if (!source) throw new Error(`Daily lesson cited a source that was not supplied: ${item?.source_id}`);
    const locator = requiredText(item.locator, `source_claims[${index}].locator`);
    const reviewedLocations = new Set((source.sections || []).flatMap(section => [section.label.toLowerCase(), section.locator.toLowerCase()]));
    if (!reviewedLocations.has(locator.toLowerCase())) throw new Error(`Daily lesson cited an unreviewed location: ${locator}`);
    return { claim: requiredText(item.claim, `source_claims[${index}].claim`), source_id: source.id, locator };
  });
  const strings = (value, name, max) => {
    if (!Array.isArray(value) || !value.length) throw new Error(`Daily lesson must include ${name}.`);
    return value.slice(0, max).map((item, index) => requiredText(item, `${name}[${index}]`));
  };
  if (!Array.isArray(result.concepts) || !result.concepts.length) throw new Error('Daily lesson must include concepts.');
  return {
    overview: requiredText(result.overview, 'overview'),
    concepts: result.concepts.slice(0, 12).map((item, index) => ({ title: requiredText(item?.title, `concepts[${index}].title`), explanation: requiredText(item?.explanation, `concepts[${index}].explanation`) })),
    examples: strings(result.examples, 'examples', 8),
    exercises: strings(result.exercises, 'exercises', 8),
    understanding_check: strings(result.understanding_check, 'understanding_check', 8),
    source_claims: sourceClaims
  };
}

function formatTutor(result) {
  const lines = [];
  if (result.source_claims.length) {
    lines.push('From the reviewed source:');
    for (const item of result.source_claims) lines.push(`- ${item.claim} [${item.source_id} — ${item.locator}]`);
  }
  lines.push('Explanation:', result.explanation);
  if (result.examples.length) lines.push('Examples:', ...result.examples.map(item => `- ${item}`));
  if (result.exercise) lines.push('Try this:', result.exercise);
  if (result.unresolved_question) lines.push('Still open:', result.unresolved_question);
  return lines.join('\n');
}

function formatDailyLesson(day, result, evidence) {
  const lines = [`Day ${day.day_number}: ${day.program.title}`, '', 'Today’s objectives:'];
  for (const task of day.tasks) lines.push(`- ${task.title}: ${task.objective} (${task.estimated_minutes} minutes)`);
  lines.push('', 'Lesson:', result.overview);
  for (const concept of result.concepts) lines.push('', concept.title, concept.explanation);
  lines.push('', 'Examples:', ...result.examples.map(item => `- ${item}`), '', 'Practice:', ...result.exercises.map(item => `- ${item}`), '', 'Check your understanding:', ...result.understanding_check.map(item => `- ${item}`));
  if (result.source_claims.length) lines.push('', 'From reviewed material:', ...result.source_claims.map(item => `- ${item.claim} [${item.source_id} — ${item.locator}]`));
  if (evidence.length) lines.push('', 'Reviewed resources:', ...evidence.map(item => `- ${item.source.title}: ${item.source.final_url || item.source.canonical_url}`));
  lines.push('', 'When you finish, tell me what you completed, what you understood, and where you struggled. I will not mark anything complete without your input.');
  return lines.join('\n');
}

export function createTutoringService({ files, programs, research, provider, profile, lessonEvidence, now = () => new Date() }) {
  if (!provider?.tutor || !provider?.assessUnderstanding) throw new Error('The configured provider does not support tutoring and assessment.');

  async function ask({ program: reference, question, task: taskReference, sourceReferences = [], instructions }) {
    const text = requiredText(question, 'question');
    const program = await programs.read(reference);
    const task = taskReference ? await programs.task(program.id, taskReference) : program.daily_tasks.find(item => item.status === 'pending') || null;
    const events = (await recentEvents(files, program.id)).filter(item => !program.learning || !task || item.task_id === task.id);
    const explicit = [...new Set([...sourceReferences, ...sourceIdsFromText(text)])].slice(0, MAX_SOURCES);
    const references = explicit.length ? explicit : program.learning ? [] : lastSourceIds(events);
    const evidence = references.length ? await research.evidence(program.id, references, { question: text }) : program.learning ? lessonEvidence?.(program, task) || [] : [];
    const quiz = program.learning?.current_assessment;
    const relatedUnderstanding = program.understanding.filter(item => !task || item.task_id === task.id).slice(-8);
    const relatedQuestions = program.open_questions.filter(item => item.status === 'open' && (!task || !item.task_id || item.task_id === task.id)).slice(-8);
    const result = cleanTutorResult(await provider.tutor({
      instructions,
      question: text,
      context: {
        learner: await profile(),
        program: { id: program.id, title: program.title, goal: program.goal, current_knowledge: program.current_knowledge },
        task,
        understanding: relatedUnderstanding,
        open_questions: relatedQuestions,
        recent_discussion: events,
        ...(quiz?.task_id === task?.id && quiz ? { current_assessment_prompt: quiz.questions[quiz.answers.length]?.prompt } : {}),
        evidence
      }
    }), evidence);
    const timestamp = now();
    const sourceIds = evidence.map(item => item.source.id);
    await appendJsonl(sessionFile(files, program.id, timestamp), { type: 'question', role: 'user', content: text, task_id: task?.id || null, source_ids: sourceIds, at: timestamp.toISOString() });
    const response = formatTutor(result);
    await appendJsonl(sessionFile(files, program.id, timestamp), { type: 'answer', role: 'assistant', content: response, task_id: task?.id || null, source_ids: sourceIds, unresolved_question: result.unresolved_question, at: timestamp.toISOString() });
    if (result.unresolved_question && !program.learning) await programs.addOpenQuestion(program.id, { text: result.unresolved_question, task: task?.id, sourceIds });
    return { response, result, source_ids: sourceIds, task_id: task?.id || null };
  }

  async function assess({ program: reference, task: taskReference, answer, instructions }) {
    const text = requiredText(answer, 'learner answer');
    const program = await programs.read(reference);
    const task = await programs.task(program.id, taskReference);
    const events = await recentEvents(files, program.id);
    const result = cleanAssessment(await provider.assessUnderstanding({
      instructions,
      answer: text,
      context: {
        learner: await profile(),
        program: { id: program.id, title: program.title, goal: program.goal, current_knowledge: program.current_knowledge },
        task,
        recent_discussion: events
      }
    }));
    const saved = await programs.recordUnderstanding(program.id, { task: task.id, concept: task.title, level: result.level, learnerAnswer: text, evidence: result.evidence, feedback: result.feedback });
    if (result.unresolved_question) await programs.addOpenQuestion(program.id, { text: result.unresolved_question, task: task.id });
    const timestamp = now();
    await appendJsonl(sessionFile(files, program.id, timestamp), { type: 'assessment', role: 'assistant', task_id: task.id, learner_answer: text, level: result.level, evidence: result.evidence, feedback: result.feedback, next_step: result.next_step, at: timestamp.toISOString() });
    return { ...result, record: saved.record, task };
  }

  async function startDay({ program: reference, day: dayNumber, instructions }) {
    if (!provider?.buildDailyLesson) throw new Error('The configured provider does not support daily lessons.');
    const day = await programs.day(reference, dayNumber);
    const evidence = await research.reviewedEvidence(day.program.id, { question: day.tasks.map(task => `${task.title}: ${task.objective}`).join('\n') });
    const result = cleanDailyLesson(await provider.buildDailyLesson({
      instructions,
      context: {
        learner: await profile(),
        program: { id: day.program.id, title: day.program.title, goal: day.program.goal, current_knowledge: day.program.current_knowledge },
        day_number: day.day_number,
        tasks: day.tasks,
        evidence
      }
    }), evidence);
    const response = formatDailyLesson(day, result, evidence);
    const timestamp = now();
    await appendJsonl(sessionFile(files, day.program.id, timestamp), { type: 'daily_lesson', role: 'assistant', content: response, day_number: day.day_number, task_ids: day.tasks.map(task => task.id), source_ids: evidence.map(item => item.source.id), at: timestamp.toISOString() });
    return { response, result, day_number: day.day_number, task_ids: day.tasks.map(task => task.id), source_ids: evidence.map(item => item.source.id) };
  }

  return { ask, assess, startDay, recentEvents: reference => programs.read(reference).then(program => recentEvents(files, program.id)) };
}
