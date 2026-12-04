import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { readJson, updateJson, writeJson, writeMarkdown } from './storage.mjs';
import { validateMentoredPlan } from './learning-plan.mjs';
import { renderMentoredRoadmapMarkdown } from './mentor.mjs';

const STATUSES = new Set(['active', 'paused', 'completed', 'archived']);
const MAX_TEXT_LENGTH = 2_000;

function requiredText(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} is required.`);
  if (value.length > MAX_TEXT_LENGTH) throw new Error(`${name} exceeds ${MAX_TEXT_LENGTH} characters.`);
  return value.trim();
}

function optionalText(value, name) {
  if (value === undefined || value === null || value === '') return null;
  return requiredText(value, name);
}

function timeBudget(value) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 5 || number > 1_440) {
    throw new Error('time_budget_minutes must be an integer from 5 to 1440.');
  }
  return number;
}

function durationDays(value) {
  if (value === undefined || value === null || value === '') return null;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > 365) {
    throw new Error('duration_days must be an integer from 1 to 365.');
  }
  return number;
}

function priorityValue(value = 3) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > 5) {
    throw new Error('priority must be an integer from 1 to 5.');
  }
  return number;
}

function taskResourceBased(task) {
  if (typeof task?.resource_based === 'boolean') return task.resource_based;
  return /\b(read|watch|source|article|video|paper|documentation|reviewed material)\b/i.test(`${task?.title || ''} ${task?.objective || ''}`);
}

function deadlineValue(value) {
  const deadline = optionalText(value, 'deadline');
  if (!deadline) return null;
  const parsed = new Date(`${deadline}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(deadline) || Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== deadline) {
    throw new Error('deadline must use YYYY-MM-DD.');
  }
  return deadline;
}

function slug(value) {
  return value.toLowerCase().normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48) || 'program';
}

function uniqueId(title, ids) {
  const base = slug(title);
  if (!ids.has(base)) return base;
  for (let suffix = 2; suffix < 10_000; suffix += 1) {
    const candidate = `${base}-${suffix}`;
    if (!ids.has(candidate)) return candidate;
  }
  throw new Error('Could not allocate a unique program ID.');
}

function cleanPlan(plan, budget, weekend, duration) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) throw new Error('Planner returned an invalid program plan.');
  const title = requiredText(plan.title, 'plan.title');
  if (!Array.isArray(plan.roadmap) || !plan.roadmap.length) throw new Error('Planner must return a non-empty roadmap.');
  if (!Array.isArray(plan.milestones) || !plan.milestones.length) throw new Error('Planner must return milestones.');
  if (!Array.isArray(plan.daily_tasks) || !plan.daily_tasks.length) throw new Error('Planner must return daily tasks.');

  const roadmap = plan.roadmap.map((item, index) => ({
    order: index + 1,
    title: requiredText(typeof item === 'string' ? item : item?.title, `roadmap[${index}].title`)
  }));
  const milestones = plan.milestones.map((item, index) => ({
    id: `milestone-${index + 1}`,
    title: requiredText(item?.title, `milestones[${index}].title`),
    outcome: requiredText(item?.outcome, `milestones[${index}].outcome`)
  }));
  const mentored = plan.mentoring ? validateMentoredPlan(plan, budget, weekend, duration) : null;
  const milestoneIds = new Set(milestones.map(item => item.id));
  const dailyTasks = (mentored?.tasks || plan.daily_tasks).map((item, index) => {
    const minutes = Number(item?.estimated_minutes);
    if (!mentored && (!Number.isInteger(minutes) || minutes < 1 || minutes > budget)) {
      throw new Error(`daily_tasks[${index}].estimated_minutes must fit the daily time budget.`);
    }
    const milestoneId = typeof item.milestone_id === 'string' && milestoneIds.has(item.milestone_id)
      ? item.milestone_id
      : milestones[Math.min(index, milestones.length - 1)].id;
    return {
      ...(mentored ? {
        kind: item.kind, week: item.week, competencies: item.competencies, assesses: item.assesses,
        practice: item.practice, check: item.check, learning_status: 'not_started'
      } : {}),
      id: `task-${index + 1}`,
      day_number: Number(item?.day_number),
      milestone_id: milestoneId,
      title: requiredText(item?.title, `daily_tasks[${index}].title`),
      objective: requiredText(item?.objective, `daily_tasks[${index}].objective`),
      estimated_minutes: minutes,
      resource_based: taskResourceBased(item),
      status: 'pending'
    };
  });
  if (dailyTasks.some(task => !Number.isInteger(task.day_number) || task.day_number < 1 || task.day_number > (duration || 365))) {
    throw new Error('Every daily task must have a valid day_number.');
  }
  if (duration) {
    const plannedDays = new Set(dailyTasks.map(task => task.day_number));
    for (let day = 1; day <= duration; day += 1) {
      if (!plannedDays.has(day)) throw new Error(`Planner omitted day ${day} from the requested ${duration}-day plan.`);
    }
  }
  const minutesByDay = new Map();
  for (const task of dailyTasks) minutesByDay.set(task.day_number, (minutesByDay.get(task.day_number) || 0) + task.estimated_minutes);
  for (const [day, minutes] of mentored ? [] : minutesByDay) {
    if (minutes > budget) throw new Error(`Day ${day} exceeds the daily time budget (${minutes}/${budget} minutes).`);
  }
  return { title, roadmap, milestones, daily_tasks: dailyTasks, ...(mentored ? { learning: mentored.learning } : {}) };
}

function stateFile(files, id) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) throw new Error('Invalid program ID.');
  return path.join(files.programsDir, id, 'state.json');
}

function summaryFromState(state) {
  return {
    id: state.id,
    title: state.title,
    status: state.status,
    priority: state.priority,
    created_at: state.created_at,
    updated_at: state.updated_at
  };
}

function learningState(state) {
  return {
    ...state,
    duration_days: Number.isInteger(state.duration_days) ? state.duration_days : null,
    daily_tasks: Array.isArray(state.daily_tasks) ? state.daily_tasks.map(task => ({ ...task, day_number: Number.isInteger(task.day_number) ? task.day_number : 1, resource_based: taskResourceBased(task) })) : [],
    understanding: Array.isArray(state.understanding) ? state.understanding : [],
    open_questions: Array.isArray(state.open_questions) ? state.open_questions : [],
    knowledge_gaps: Array.isArray(state.knowledge_gaps) ? state.knowledge_gaps : [],
    progress: {
      completed_task_ids: [],
      notes: [],
      ...(state.progress || {}),
      notes: Array.isArray(state.progress?.notes) ? state.progress.notes : []
    }
  };
}

function matchPrograms(programs, reference) {
  const query = requiredText(reference, 'program reference').toLowerCase();
  const exact = programs.filter(program => program.id.toLowerCase() === query || program.title.toLowerCase() === query);
  if (exact.length) return exact;
  return programs.filter(program => program.id.toLowerCase().includes(query) || program.title.toLowerCase().includes(query));
}

export function createProgramService({ files, planProgram, priorKnowledge }) {
  if (!files?.programsFile || !files?.programsDir) throw new Error('Program storage paths are required.');

  async function registry() {
    return readJson(files.programsFile);
  }

  async function resolve(reference) {
    const current = await registry();
    const matches = matchPrograms(current.programs, reference);
    if (!matches.length) throw new Error(`No program matches "${reference}".`);
    if (matches.length > 1) {
      const error = new Error(`Program reference "${reference}" is ambiguous: ${matches.map(item => `${item.title} (${item.id})`).join(', ')}.`);
      error.code = 'AMBIGUOUS_PROGRAM';
      error.candidates = matches;
      throw error;
    }
    return matches[0];
  }

  async function readProgram(reference) {
    const program = await resolve(reference);
    return learningState(await readJson(stateFile(files, program.id)));
  }

  function resolveTask(state, reference) {
    const query = requiredText(reference, 'task reference').toLowerCase();
    const exact = state.daily_tasks.filter(task => task.id.toLowerCase() === query || task.title.toLowerCase() === query);
    const matches = exact.length ? exact : state.daily_tasks.filter(task => task.id.toLowerCase().includes(query) || task.title.toLowerCase().includes(query));
    if (!matches.length) throw new Error(`No task matches "${reference}".`);
    if (matches.length > 1) {
      const error = new Error(`Task reference "${reference}" is ambiguous: ${matches.map(item => `${item.title} (${item.id})`).join(', ')}.`);
      error.code = 'AMBIGUOUS_TASK';
      error.candidates = matches;
      throw error;
    }
    return matches[0];
  }

  async function persistProgram(id, update) {
    const now = new Date().toISOString();
    const next = learningState(await updateJson(stateFile(files, id), {}, current => update(learningState(current), now)));
    await updateJson(files.programsFile, {}, current => ({
      ...current,
      programs: current.programs.map(item => item.id === id ? summaryFromState(next) : item)
    }));
    return next;
  }

  return {
    async create(input) {
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Program input must be an object.');
      const missing = [
        ['goal', input.goal],
        ['current_knowledge', input.current_knowledge],
        ['time_budget_minutes', input.time_budget_minutes]
      ].filter(([, value]) => value === undefined || value === null || value === '').map(([name]) => name);
      if (missing.length) throw new Error(`Please provide the missing essential program input${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}.`);
      const goal = requiredText(input.goal, 'goal');
      const currentKnowledge = requiredText(input.current_knowledge, 'current_knowledge');
      const budget = timeBudget(input.time_budget_minutes);
      const weekend = timeBudget(input.weekend_minutes ?? budget);
      const studyPreferences = optionalText(input.study_preferences, 'study preferences');
      const deadline = deadlineValue(input.deadline);
      const startDate = deadlineValue(input.start_date);
      const duration = durationDays(input.duration_days);
      const priority = priorityValue(input.priority);
      if (typeof planProgram !== 'function') throw new Error('A program planner is required to create a program.');
      const relevantPriorKnowledge = typeof priorKnowledge === 'function' ? await priorKnowledge(goal) : [];
      const plan = cleanPlan(await planProgram({
        goal,
        current_knowledge: currentKnowledge,
        time_budget_minutes: budget,
        weekend_minutes: weekend,
        study_preferences: studyPreferences,
        deadline,
        duration_days: duration,
        relevant_prior_knowledge: relevantPriorKnowledge
      }), budget, weekend, duration);
      const now = new Date().toISOString();
      let created;
      await updateJson(files.programsFile, { version: 1, selected_program_id: null, programs: [] }, async current => {
        const id = uniqueId(plan.title, new Set(current.programs.map(item => item.id)));
        created = {
          version: 1,
          id,
          title: plan.title,
          goal,
          current_knowledge: currentKnowledge,
          study_preferences: studyPreferences,
          time_budget_minutes: budget,
          deadline,
          duration_days: duration,
          status: 'active',
          priority,
          roadmap: plan.roadmap,
          milestones: plan.milestones,
          daily_tasks: plan.daily_tasks,
          ...(plan.learning ? { learning: plan.learning, start_date: startDate, study_preferences: studyPreferences } : {}),
          progress: { completed_task_ids: [], notes: [], last_consolidated_date: null, final_summary: null },
          understanding: [],
          open_questions: [],
          knowledge_gaps: [],
          created_at: now,
          updated_at: now
        };
        await writeJson(stateFile(files, id), created);
        if (created.learning) await writeMarkdown(path.join(files.programsDir, id, 'notes', 'roadmap.md'), renderMentoredRoadmapMarkdown(created));
        return {
          ...current,
          ...current,
          version: 1,
          selected_program_id: current.selected_program_id || id,
          programs: [...current.programs, summaryFromState(created)]
        };
      });
      return created;
    },

    async list({ includeArchived = true } = {}) {
      const current = await registry();
      return current.programs.filter(item => includeArchived || item.status !== 'archived');
    },

    resolve,
    read: readProgram,
    async getDraft() { return (await registry()).learning_draft || null; },
    saveDraft(draft) { return updateJson(files.programsFile, {}, current => ({ ...current, learning_draft: draft })); },
    async updateLearning(reference, update) {
      const program = await resolve(reference);
      return updateJson(stateFile(files, program.id), {}, current => {
        const state = learningState(current);
        if (!state.learning || state.status !== 'active') throw new Error('Choose an active mentored program first.');
        return update(state, new Date().toISOString());
      });
    },

    async selected() {
      const current = await registry();
      if (!current.selected_program_id) return null;
      const summary = current.programs.find(item => item.id === current.selected_program_id);
      if (!summary || ['completed', 'archived'].includes(summary.status)) return null;
      return learningState(await readJson(stateFile(files, summary.id)));
    },

    async select(reference) {
      const program = await resolve(reference);
      if (['completed', 'archived'].includes(program.status)) throw new Error(`${program.title} is ${program.status}. Reopen it before selecting it for ordinary learning context.`);
      await updateJson(files.programsFile, {}, current => ({ ...current, selected_program_id: program.id }));
      return readJson(stateFile(files, program.id));
    },

    async setStatus(reference, status) {
      if (!STATUSES.has(status)) throw new Error(`Unsupported program status: ${status}`);
      const program = await resolve(reference);
      const now = new Date().toISOString();
      const next = await updateJson(stateFile(files, program.id), {}, current => ({ ...current, status, updated_at: now }));
      await updateJson(files.programsFile, {}, current => {
        const selected = current.selected_program_id === program.id && ['completed', 'archived'].includes(status)
          ? current.programs.find(item => item.id !== program.id && item.status === 'active')?.id || null
          : current.selected_program_id;
        return {
          ...current,
          selected_program_id: selected,
          programs: current.programs.map(item => item.id === program.id ? summaryFromState(next) : item)
        };
      });
      return next;
    },

    async setPriority(reference, priority) {
      const program = await resolve(reference);
      const value = priorityValue(priority);
      const now = new Date().toISOString();
      const next = await updateJson(stateFile(files, program.id), {}, current => ({ ...current, priority: value, updated_at: now }));
      await updateJson(files.programsFile, {}, current => ({
        ...current,
        programs: current.programs.map(item => item.id === program.id ? summaryFromState(next) : item)
      }));
      return next;
    },

    async agenda() {
      const current = await registry();
      const active = current.programs.filter(item => item.status === 'active')
        .sort((left, right) => right.priority - left.priority || left.created_at?.localeCompare?.(right.created_at) || left.title.localeCompare(right.title));
      const result = [];
      for (const summary of active) {
        const state = await readJson(stateFile(files, summary.id));
        const pending = learningState(state).daily_tasks.filter(task => task.status === 'pending');
        const day = pending.length ? Math.min(...pending.map(task => task.day_number)) : null;
        const tasks = day == null ? [] : pending.filter(task => task.day_number === day);
        if (tasks.length) result.push({ id: state.id, title: state.title, priority: state.priority, day_number: day, tasks });
      }
      return result;
    },

    async day(reference, dayNumber) {
      const state = await readProgram(reference);
      const day = Number(dayNumber);
      if (!Number.isInteger(day) || day < 1 || (state.duration_days && day > state.duration_days)) throw new Error('Day number is outside this program.');
      const tasks = state.daily_tasks.filter(task => task.day_number === day);
      if (!tasks.length) throw new Error(`Day ${day} is not present in ${state.title}.`);
      return { program: state, day_number: day, tasks: structuredClone(tasks) };
    },

    async progress(reference) {
      const state = await readProgram(reference);
      const completed = state.daily_tasks.filter(task => task.status === 'completed');
      const pending = state.daily_tasks.filter(task => task.status === 'pending');
      const currentDay = pending.length ? Math.min(...pending.map(task => task.day_number)) : null;
      return { program: state, completed, pending, current_day: currentDay };
    },

    async task(reference, taskReference) {
      const state = await readProgram(reference);
      return structuredClone(resolveTask(state, taskReference));
    },

    async setTaskStatus(reference, taskReference, status) {
      if (!['pending', 'completed'].includes(status)) throw new Error('Task status must be pending or completed.');
      const program = await resolve(reference);
      let changed;
      const state = await persistProgram(program.id, (current, now) => {
        const task = resolveTask(current, taskReference);
        if (current.learning) throw new Error('Mentored sessions advance through assessment. Say “start assessment” or “finish rest day”.');
        changed = { ...task, status, completed_at: status === 'completed' ? now : null };
        const completed = new Set(current.progress?.completed_task_ids || []);
        if (status === 'completed') completed.add(task.id); else completed.delete(task.id);
        return {
          ...current,
          daily_tasks: current.daily_tasks.map(item => item.id === task.id ? changed : item),
          progress: { ...(current.progress || {}), completed_task_ids: [...completed] },
          updated_at: now
        };
      });
      return { program: state, task: changed };
    },

    async recordUnderstanding(reference, { task: taskReference, concept, level, learnerAnswer, evidence, feedback }) {
      if (!['insufficient', 'partial', 'demonstrated'].includes(level)) throw new Error('Understanding level is invalid.');
      const program = await resolve(reference);
      let record;
      const state = await persistProgram(program.id, (current, now) => {
        const task = taskReference ? resolveTask(current, taskReference) : null;
        record = {
          id: `understanding-${randomUUID()}`,
          task_id: task?.id || null,
          concept: requiredText(concept || task?.title, 'concept'),
          level,
          learner_answer: requiredText(learnerAnswer, 'learner answer'),
          evidence: requiredText(evidence, 'assessment evidence'),
          feedback: requiredText(feedback, 'assessment feedback'),
          assessed_at: now
        };
        return { ...current, understanding: [...current.understanding, record].slice(-100), updated_at: now };
      });
      return { program: state, record };
    },

    async addOpenQuestion(reference, { text, task: taskReference, sourceIds = [] }) {
      const program = await resolve(reference);
      let question;
      const state = await persistProgram(program.id, (current, now) => {
        const task = taskReference ? resolveTask(current, taskReference) : null;
        question = {
          id: `question-${randomUUID()}`,
          text: requiredText(text, 'question'),
          status: 'open',
          task_id: task?.id || null,
          source_ids: [...new Set(sourceIds)].slice(0, 3),
          created_at: now,
          resolved_at: null
        };
        return { ...current, open_questions: [...current.open_questions, question].slice(-100), updated_at: now };
      });
      return { program: state, question };
    },

    async listOpenQuestions(reference, { includeResolved = false } = {}) {
      const state = await readProgram(reference);
      return state.open_questions.filter(item => includeResolved || item.status === 'open');
    },

    async resolveOpenQuestion(reference, questionId) {
      const id = requiredText(questionId, 'question ID');
      const program = await resolve(reference);
      let resolved;
      const state = await persistProgram(program.id, (current, now) => {
        const found = current.open_questions.find(item => item.id === id);
        if (!found) throw new Error(`No open question matches "${id}".`);
        resolved = { ...found, status: 'resolved', resolved_at: now };
        return { ...current, open_questions: current.open_questions.map(item => item.id === id ? resolved : item), updated_at: now };
      });
      return { program: state, question: resolved };
    },

    async recordConsolidation(reference, { date, path: notePath, gaps = [] }) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Invalid consolidation date.');
      if (notePath !== `notes/${date}.md`) throw new Error('Invalid consolidation note path.');
      if (!Array.isArray(gaps) || gaps.length > 12) throw new Error('Invalid knowledge gaps.');
      const program = await resolve(reference);
      return persistProgram(program.id, (current, now) => {
        const demonstrated = new Set(current.understanding.filter(item => item.level === 'demonstrated').map(item => item.concept.toLowerCase()));
        const byConcept = new Map(current.knowledge_gaps.map(item => [item.concept.toLowerCase(), {
          ...item,
          status: demonstrated.has(item.concept.toLowerCase()) ? 'addressed' : item.status
        }]));
        for (const [index, gap] of gaps.entries()) {
          const concept = requiredText(gap?.concept, `gaps[${index}].concept`);
          const key = concept.toLowerCase();
          const prior = byConcept.get(key);
          byConcept.set(key, {
            id: prior?.id || `gap-${randomUUID()}`,
            concept,
            evidence: requiredText(gap?.evidence, `gaps[${index}].evidence`),
            next_step: requiredText(gap?.next_step, `gaps[${index}].next_step`),
            status: demonstrated.has(key) ? 'addressed' : 'open',
            first_recorded_at: prior?.first_recorded_at || now,
            updated_at: now
          });
        }
        const notes = current.progress.notes.filter(item => item.date !== date);
        notes.push({ date, path: notePath, consolidated_at: now });
        return {
          ...current,
          knowledge_gaps: [...byConcept.values()].slice(-50),
          progress: { ...current.progress, notes: notes.sort((left, right) => left.date.localeCompare(right.date)).slice(-100), last_consolidated_date: date },
          updated_at: now
        };
      });
    },

    async recordFinalSummary(reference, { path: summaryPath, completedAt }) {
      if (summaryPath !== 'notes/final-summary.md') throw new Error('Invalid final summary path.');
      const program = await resolve(reference);
      return persistProgram(program.id, (current, now) => ({
        ...current,
        progress: { ...current.progress, final_summary: { path: summaryPath, generated_at: completedAt || now } },
        updated_at: now
      }));
    }
  };
}
