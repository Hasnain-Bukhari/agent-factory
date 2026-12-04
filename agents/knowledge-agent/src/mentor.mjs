import { randomUUID } from 'node:crypto';

const dayMs = 86_400_000;
const freshnessDays = 7;
const questionKinds = ['concept', 'application', 'scenario', 'troubleshooting', 'mistake'];
const completion = { mastered: 'Mastered', completed: 'Completed · revision scheduled', needs_revision: 'Needs revision', studying: 'Studying', ready_for_assessment: 'Ready for assessment', not_started: 'Not started' };
const handoff = 'Tell me when you have completed the learning resource and practical exercise. We will discuss the topic and start your assessment.';

function text(value, max = 500) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('The mentor returned invalid lesson or assessment text.');
  const clean = value.trim()
    .replace(/\[([^\]\n]+)\]\((?:https?:\/\/[^)\n]+|\[address omitted\])\)/gi, '$1')
    .replace(/https?:\/\/[^\s`<>)]+/gi, '[address omitted]');
  return clean.length > max ? clean.slice(0, max - 1).trimEnd() + '…' : clean;
}

function list(values, max, size = 500) {
  if (!Array.isArray(values) || !values.length || values.length > max) throw new Error('The mentor returned an invalid list.');
  return values.map(item => text(item, size));
}

function ongoing(program) {
  return program.daily_tasks.find(task => task.status === 'pending');
}

function datePlus(date, days) {
  return new Date(Date.parse(date.slice(0, 10) + 'T00:00:00Z') + days * dayMs).toISOString().slice(0, 10);
}

function activeAssessment(program, task) {
  const assessment = program.learning.current_assessment;
  return assessment?.task_id === task.id ? assessment : null;
}

function recentAttempts(program, task) {
  return program.learning.attempts.filter(attempt => attempt.task_id === task.id).slice(-2);
}

function dueRevisions(program, task) {
  return program.learning.revisions.filter(item => !item.reviewed_at && item.due_day <= task.day_number
    && (item.lesson_id !== task.id || task.learning_status === 'needs_revision')).slice(0, 3);
}

function updateTask(program, task, fields, at) {
  const dailyTasks = program.daily_tasks.map(item => item.id === task.id ? { ...item, ...fields } : item);
  return {
    ...program, daily_tasks: dailyTasks, updated_at: at,
    progress: { ...program.progress, completed_task_ids: dailyTasks.filter(item => item.status === 'completed').map(item => item.id) }
  };
}

function scoreSummary(attempt) {
  const status = attempt.outcome === 'completed' ? 'Passed · revision scheduled' : completion[attempt.outcome];
  const lines = [`Assessment · ${attempt.score}% · ${status}`,
    `Understood · ${attempt.strengths.join('; ') || 'No concepts reached full credit this time.'}`];
  if (attempt.weak.length) lines.push('Corrections and revision', ...attempt.weak.map(item => `- ${item.concept}. ${item.feedback}`));
  if (attempt.practice_evidence.length) lines.push(`Practical evidence · ${attempt.practice_evidence.join(', ')}.`);
  lines.push(attempt.next_action);
  return lines.join('\n');
}

function formatQuestion(assessment) {
  const index = assessment.answers.length;
  return `Question ${index + 1} of ${assessment.questions.length}\n${assessment.questions[index].prompt}`;
}

function planStatus(program, task) {
  const lesson = program.learning.lessons[task.id];
  if (task.kind === 'rest') return 'rest';
  if (task.kind === 'mock') return 'timed practice';
  if (lesson?.resource_status === 'verified') return 'verified resources';
  if (lesson?.resource_status === 'pending') return 'resources pending verification';
  return 'research pending';
}

export function formatMentoredRoadmap(program, week, coverage = false) {
  const { curriculum, weeks, roadmap_version } = program.learning;
  if (coverage) {
    return [
      `${program.title} competency coverage · ${curriculum.version}`,
      ...curriculum.competencies.map(item => {
        const taught = program.daily_tasks.filter(task => task.competencies.includes(item.id) && ['study', 'revision'].includes(task.kind));
        const assessed = program.daily_tasks.filter(task => task.assesses.includes(item.id));
        return `${item.title} · learn D${(taught[0] || assessed[0]).day_number} · assess D${assessed[0].day_number}`;
      })
    ].join('\n');
  }
  const lines = [`${program.title} · ${program.duration_days} days · roadmap v${roadmap_version}`,
    `Goal · ${program.goal}`, `Curriculum · ${curriculum.version} (${curriculum.status})`,
    `Start · ${program.start_date || 'flexible'} · Target · ${program.deadline || 'flexible'}`,
    `${program.time_budget_minutes} min weekdays, up to ${program.learning.weekend_minutes} min weekends`];
  if (curriculum.exam && !week) lines.push(curriculum.exam);
  if (curriculum.status !== 'reviewed') lines.push('Official curriculum evidence was unavailable. Coverage and exam details still need verification.');
  for (const [index, item] of weeks.entries()) {
    if (week && week !== index + 1) continue;
    const tasks = program.daily_tasks.filter(task => task.week === index + 1);
    const milestone = program.milestones.find(item => item.id === tasks[0].milestone_id);
    if (week || index === 0 || milestone.id !== program.daily_tasks.find(task => task.week === index).milestone_id) {
      lines.push('', `Milestone ${program.milestones.indexOf(milestone) + 1} · ${milestone.title}`, milestone.outcome);
    }
    lines.push('', `Week ${index + 1} · ${item.title}`, item.objective);
    for (const task of tasks) {
      lines.push(`D${task.day_number} · ${task.title} · ${task.estimated_minutes} min · ${planStatus(program, task)}`, `  ${task.objective}`);
      if (week) {
        lines.push(`  Practice · ${task.practice}`, `  Assessment · ${task.check}`);
        const asset = program.learning.lessons[task.id];
        const resource = program.learning.resources[asset?.primary?.source_id];
        if (resource) lines.push(`  Read · ${resource.title} · ${asset.primary.estimated_minutes} min · ${resource.access}`, `  ${resource.final_url}`, `  ${resource.sections.map(item => item.locator).join(', ')}`);
      }
    }
  }
  if (!week) lines.push('', 'Say “What should I study today?” for the current lesson, “roadmap week 1” for a week’s practice and assessment plan, or “roadmap coverage” for the competency map. Optional daily delivery uses /daily setup.');
  return lines.join('\n');
}

export function formatMentoredProgress(program) {
  const task = ongoing(program);
  const { curriculum, attempts, revisions, minutes_logged, slip_days, roadmap_version } = program.learning;
  const scores = attempts.filter(attempt => attempt.kind !== 'rest');
  const completed = program.daily_tasks.filter(item => item.status === 'completed' && item.kind !== 'rest').length;
  const total = program.daily_tasks.filter(item => item.kind !== 'rest').length;
  const mastered = program.daily_tasks.filter(item => item.learning_status === 'mastered').length;
  const lines = [`${program.title} · ${completed}/${total} study sessions completed · ${mastered} mastered`,
    `Roadmap v${roadmap_version} · ${curriculum.version}`, `Study time logged · ${minutes_logged} min`];
  if (task) lines.push(`Week ${task.week}, Day ${task.day_number} of ${program.duration_days} · ${task.title} · ${completion[task.learning_status]}`);
  if (scores.length) lines.push(`Latest assessment · ${scores.at(-1).score}% · ${completion[scores.at(-1).outcome]}`);
  const weak = revisions.filter(item => !item.reviewed_at).slice(0, 4);
  if (weak.length) lines.push(`Revision queue · ${weak.map(item => `${item.concept} (Day ${item.due_day})`).join(', ')}`);
  if (slip_days && program.deadline) lines.push(`Original target · ${program.deadline}. Forecast after reported missed days · ${datePlus(program.deadline, slip_days)}.`);
  if (program.learning.curriculum_check?.status === 'change_detected') lines.push('Curriculum update detected · say “check curriculum” for the evidence.');
  lines.push(task ? `Next · ${activeAssessment(program, task) ? 'resume your assessment' : task.kind === 'rest' ? 'take the rest day' : task.learning_status === 'ready_for_assessment' ? 'discuss the lesson or start assessment' : task.learning_status === 'needs_revision' ? 'review the missed concepts and retry' : 'open the current lesson'}.` : 'All scheduled days are complete.');
  return lines.join('\n');
}

export function renderMentoredRoadmapMarkdown(program) {
  const { curriculum, weeks, roadmap_version, resources, lessons } = program.learning;
  const lines = [`# ${program.title} learning roadmap`, '', program.goal, '',
    `Roadmap v${roadmap_version} · ${curriculum.version} · ${curriculum.status}`, '',
    `Planned start ${program.start_date || 'flexible'} · target ${program.deadline || 'flexible'} · ${program.duration_days} days`, '',
    `${program.time_budget_minutes} minutes on weekday slots and up to ${program.learning.weekend_minutes} minutes on weekend slots.`, ''];
  if (curriculum.exam) lines.push(curriculum.exam, '');
  if (curriculum.references.length) lines.push(...curriculum.references.map(item => `- [${item.title}](${item.url})`), '');
  let priorMilestone;
  for (const [index, week] of weeks.entries()) {
    const tasks = program.daily_tasks.filter(task => task.week === index + 1);
    const milestone = program.milestones.find(item => item.id === tasks[0].milestone_id);
    if (milestone !== priorMilestone) {
      lines.push(`## Milestone ${program.milestones.indexOf(milestone) + 1} · ${milestone.title}`, '', milestone.outcome, '');
      priorMilestone = milestone;
    }
    lines.push(`### Week ${index + 1} · ${week.title}`, '', week.objective, '');
    for (const task of tasks) {
      const lesson = lessons[task.id];
      const primary = resources[lesson?.primary?.source_id];
      const supporting = resources[lesson?.supporting];
      lines.push(`#### Day ${task.day_number} · ${task.title}`, '', `${task.estimated_minutes} min · ${planStatus(program, task)}`, '', task.objective, '',
        `- Practice. ${task.practice}`, `- Assessment. ${task.check}`);
      if (primary) lines.push(`- Primary reading. ${lesson.primary.estimated_minutes} min · ${primary.access} · verified ${primary.last_verified_at.slice(0, 10)}. ${lesson.primary.reason} Focus on ${primary.sections.map(item => item.label).join(', ')}. [${primary.title}](${primary.final_url})`);
      if (supporting) lines.push(`- Companion reading. 5 min · ${supporting.access} · verified ${supporting.last_verified_at.slice(0, 10)}. ${lesson.supporting_reason || ''} Focus on ${supporting.sections.map(item => item.label).join(', ')}. [${supporting.title}](${supporting.final_url})`);
      if (task.day_number === 1 && lesson?.practice) {
        const timing = lessonTiming(task, lesson);
        lines.push('', '**Day 1 lesson**', '', primary ? `1. Learn from the verified sections above for ${timing.read} minutes.` : '1. Reading is pending verification.',
          `2. Practice for ${timing.practice} minutes. ${lesson.practice.join(' ')} Expected result. ${lesson.expected}`,
          `3. Discuss for ${timing.discuss} minutes. ${lesson.discussion}`,
          `4. Allow ${timing.test} minutes for the interactive assessment. The agent asks one question at a time.`, '', handoff);
      }
      lines.push('');
    }
  }
  const coverage = formatMentoredRoadmap(program, null, true).split('\n').slice(1);
  lines.push('## Competency coverage', '', ...coverage.map(line => `- ${line}`), '');
  return lines.join('\n');
}

function lessonTiming(task, lesson) {
  const read = lesson.primary ? lesson.primary.estimated_minutes + (lesson.supporting ? 5 : 0) : 0;
  const discuss = task.kind === 'mock' ? 0 : Math.min(5, Math.max(1, Math.floor(task.estimated_minutes / 6)));
  const test = task.kind === 'mock' ? 0 : Math.min(10, Math.max(1, Math.floor(task.estimated_minutes / 5)));
  return { read, discuss, test, practice: task.estimated_minutes - read - discuss - test };
}

export function createMentor({ programs, research, provider, researchInstructions, tutorInstructions, assessmentInstructions, now = () => new Date() }) {
  function sourceEvidence(program, lesson) {
    if (!lesson) return [];
    const prepared = [lesson.primary?.source_id, lesson.supporting].map(id => program.learning.resources[id]).filter(Boolean);
    return prepared.map(source => ({ source, extract: source.extract || source.summary }));
  }

  function getEvidence(program, task) {
    return sourceEvidence(program, program.learning.lessons[task?.id]);
  }

  function context(program, task, lesson) {
    const revision = dueRevisions(program, task);
    const latest = recentAttempts(program, task).at(-1);
    return {
      subject: program.title, goal: program.goal, learner: program.current_knowledge, task,
      curriculum: program.learning.curriculum.competencies.filter(item => task.assesses.includes(item.id) || revision.some(entry => entry.competency === item.id)),
      revision, previous_feedback: latest?.weak || [], learner_feedback: (program.learning.feedback || []).slice(-3),
      study_preferences: program.study_preferences, stronger_challenge: program.learning.attempts.at(-1)?.score >= 95,
      lesson: lesson ? { practice: lesson.practice, expected: lesson.expected } : null,
      evidence: sourceEvidence(program, lesson)
    };
  }

  async function prepare(program, task, { refresh = false, remediation = false } = {}) {
    const existing = program.learning.lessons[task.id];
    if (task.status === 'completed') return program;
    const primary = existing?.primary && program.learning.resources[existing.primary.source_id];
    const nowMs = now().valueOf();
    const fresh = primary && nowMs - Date.parse(primary.last_verified_at) < freshnessDays * dayMs;
    if (!refresh && !remediation && (fresh || existing?.resource_status === 'practice' || existing?.resource_status === 'pending' && nowMs - Date.parse(existing.checked_at) < dayMs)) return program;

    const time = task.estimated_minutes;
    const readingBudget = task.kind === 'mock' ? 0 : Math.max(1, Math.min(25, Math.floor(time / 3)));
    const failures = recentAttempts(program, task).at(-1)?.weak || [];
    const alternate = remediation && failures.length ? ` Explain differently and address ${failures.slice(0, 2).map(item => item.concept).join(', ')}. Prefer a different source and teaching approach.` : '';
    const recommendations = [];
    let missingTranscript = false;
    if (readingBudget) {
      const target = `${program.title}. ${task.title}. ${task.objective}${alternate}`.slice(0, 730);
      const instructions = await researchInstructions();
      const requests = [
        `Find one direct, freely accessible primary guide for this exact objective. Assign at most ${readingBudget} minutes of focused sections.`,
        `Find a short official reference page or compact standards document that directly teaches this objective. Prefer a focused page over an entire specification or product tutorial, and assign at most ${readingBudget} minutes.`
      ];
      for (const request of requests) {
        let result;
        try {
          result = await research.research({ program: program.id, mode: 'quick', refresh: refresh || remediation,
            query: `${target} ${request}`, instructions });
        } catch {
          break;
        }
        missingTranscript ||= result.failures.some(item => item.access_status === 'transcript_unavailable');
        recommendations.push(...result.recommendations.filter(item => item.estimated_minutes <= readingBudget && !item.stale_warning));
        if (recommendations.some(item => !remediation || item.source.id !== primary?.id)) break;
      }
    }
    const resource = (remediation ? recommendations.find(item => item.source.id !== primary?.id) : recommendations[0]) || recommendations[0];
    const notes = resource ? (await research.evidence(program.id, [resource.source.id], { question: task.title })).at(0) : null;
    const savedSource = notes ? { ...notes.source, id: `${notes.source.id}-${task.id}`, sections: resource.sections, extract: notes.extract.slice(0, 6_000) } : null;
    const fallback = !savedSource && remediation && !refresh && fresh;
    const taskContext = context(program, task, existing);
    let material;
    try {
      const draft = await provider.mentorPractice({
        instructions: await tutorInstructions(),
        context: { ...taskContext, evidence: notes ? [notes] : fallback ? taskContext.evidence : [], remediation }
      });
      material = { practice: list(draft.practice, 4, 320), expected: text(draft.expected, 500), discussion: text(draft.discussion, 280) };
    } catch {
      material = existing || { practice: [task.practice], expected: task.check, discussion: 'Explain the decisions you made and one result you checked.' };
    }
    const lesson = {
      practice: material.practice, expected: material.expected, discussion: material.discussion,
      primary: savedSource ? { source_id: savedSource.id, estimated_minutes: resource.estimated_minutes, reason: text(resource.reason, 400) } : fallback ? existing.primary : null,
      supporting: fallback ? existing.supporting : null,
      supporting_reason: fallback ? existing.supporting_reason : null,
      resource_status: savedSource || fallback ? 'verified' : 'pending', checked_at: now().toISOString(), remediation,
      transcript_unavailable: missingTranscript
    };
    if (task.kind === 'mock') lesson.resource_status = 'practice';
    return programs.updateLearning(program.id, (current, at) => {
      if (current.daily_tasks.find(item => item.id === task.id).status === 'completed') return current;
      const newest = current.learning.lessons[task.id];
      if (newest?.checked_at && newest.checked_at !== existing?.checked_at && Date.parse(newest.checked_at) >= Date.parse(lesson.checked_at)) return current;
      return { ...current, updated_at: at, learning: {
        ...current.learning, lessons: { ...current.learning.lessons, [task.id]: lesson },
        resources: savedSource ? { ...current.learning.resources, [savedSource.id]: savedSource } : current.learning.resources
      } };
    });
  }

  function render(program, task, lesson) {
    const lines = [
      `Learning module · ${program.title}`, `Progress · Week ${task.week}, Day ${task.day_number} of ${program.duration_days}`,
      `Today’s topic · ${task.title}`, `Learning objective · ${task.objective}`, `Estimated duration · ${task.estimated_minutes} min`
    ];
    if (task.kind === 'rest') return [...lines, '', 'Take the day off, or use this slot for unfinished revision. Say “finish rest day” when you’re ready to continue.'].join('\n');
    const assessment = activeAssessment(program, task);
    if (assessment) return [...lines, '', formatQuestion(assessment), 'Reply with your answer or say “explain” to discuss a concept first.'].join('\n');
    const [primary, supporting] = sourceEvidence(program, lesson).map(item => item.source);
    const { read, discuss, test, practice } = lessonTiming(task, lesson);
    if (lesson.remediation) lines.push('Revision · Start with the correction and retry with new evidence.');
    if (primary) {
      lines.push('', `Step 1 — Learn (${read} min)`, `${primary.title} · ${primary.source_type} · ${primary.access} · verified ${primary.last_verified_at.slice(0, 10)}`,
        primary.final_url, `Focus · ${primary.sections.map(item => item.locator).join(', ')}`, text(lesson.primary.reason, 400));
      if (supporting) lines.push(`5-min companion · ${supporting.title} · ${supporting.source_type} · ${supporting.access} · verified ${supporting.last_verified_at.slice(0, 10)}`,
        supporting.final_url, `Focus · ${supporting.sections.map(item => item.locator).join(', ')}`, lesson.supporting_reason || 'Connect the reference to the lab result.');
    } else {
      lines.push('', task.kind === 'mock' ? 'Step 1 — Set up the mock before starting the timer' : 'Step 1 — Learn · Resource verification pending. You can do the local practice below.');
    }
    if (lesson.transcript_unavailable) lines.push('A candidate video could not be reviewed because its transcript was unavailable.');
    lines.push('', `Step 2 — Practice (${practice} min)`, ...lesson.practice.map(item => `- ${item}`), `Expected result · ${lesson.expected}`);
    const revisions = dueRevisions(program, task);
    if (revisions.length) lines.push(`During practice, revisit ${revisions.map(item => item.concept).join(', ')}.`);
    if (program.learning.attempts.at(-1)?.score >= 95) lines.push('Stretch · Repeat with changed inputs and explain how the verification changes.');
    lines.push('', `Step 3 — Discussion (${discuss ? `${discuss} min` : 'after the timer'})`, lesson.discussion, '',
      `Step 4 — Assessment (${test ? `${test} min` : 'after the timer'})`, 'Five questions, one at a time. Include redacted artifacts or observed results for practical answers.', '', handoff);
    return lines.join('\n');
  }

  async function start(reference, day, { scheduled = false } = {}) {
    let program = await programs.read(reference);
    const current = ongoing(program);
    const task = day == null ? current : program.daily_tasks.find(item => item.day_number === Number(day));
    if (!task) return { response: current ? 'That day is outside the roadmap.' : 'All scheduled days are complete.' };
    if (program.status !== 'active') return { response: `Resume ${program.title} before working on a lesson.` };
    if (task.kind === 'rest') return { response: render(program, task), day_number: task.day_number };
    if (current?.id !== task.id) {
      const stored = program.learning.lessons[task.id];
      return { response: stored ? render(program, task, stored) : `Day ${task.day_number} · ${task.title}\n${task.objective}\n${task.practice}\n${task.check}\n${planStatus(program, task)}.`, day_number: task.day_number };
    }
    const quiz = activeAssessment(program, task);
    if (quiz) return { response: render(program, task, program.learning.lessons[task.id]), day_number: task.day_number };
    const revision = task.learning_status === 'needs_revision' && !program.learning.lessons[task.id]?.remediation;
    program = await prepare(program, task, { remediation: revision });
    if (task.learning_status === 'not_started' && !scheduled) {
      program = await programs.updateLearning(program.id, (state, at) => {
        const fresh = ongoing(state);
        return fresh?.id === task.id && fresh.learning_status === 'not_started' ? updateTask(state, fresh, { learning_status: 'studying', started_at: at }, at) : state;
      });
    }
    const currentTask = program.daily_tasks.find(item => item.id === task.id);
    if (!scheduled && currentTask.day_number > 1 && (currentTask.day_number - 1) % 28 === 0) {
      const checked = program.learning.curriculum_check?.checked_at || program.learning.curriculum.checked_at;
      if (!checked || now().valueOf() - Date.parse(checked) >= 28 * dayMs) void checkCurriculum(program.id).catch(() => {});
    }
    return { response: render(program, currentTask, program.learning.lessons[task.id]), day_number: task.day_number, task_ids: [task.id], source_ids: getEvidence(program, task).map(item => item.source.id) };
  }

  async function ready(reference) {
    let program = await programs.read(reference);
    const task = ongoing(program);
    if (!task || task.kind === 'rest') return 'There is no study exercise to close on the current day.';
    const quiz = activeAssessment(program, task);
    if (quiz) return formatQuestion(quiz);
    program = await prepare(program, task);
    await programs.updateLearning(program.id, (state, at) => {
      const fresh = ongoing(state);
      return fresh?.id === task.id && !activeAssessment(state, fresh) ? updateTask(state, fresh, { learning_status: 'ready_for_assessment', practice_reported_at: at, started_at: fresh.started_at || at }, at) : state;
    });
    const lesson = program.learning.lessons[task.id];
    return `Practice recorded as self-reported. ${lesson.discussion}\nTell me what you observed, or say “start assessment” when you’re ready.`;
  }

  async function begin(reference, challenge = false) {
    let program = await programs.read(reference);
    const task = ongoing(program);
    if (!task || task.kind === 'rest') return 'There is no assessment on the current day.';
    const current = activeAssessment(program, task);
    if (current) return formatQuestion(current);
    program = await prepare(program, task, { remediation: task.learning_status === 'needs_revision' && !program.learning.lessons[task.id]?.remediation });
    const lesson = program.learning.lessons[task.id];
    if (!challenge && task.resource_based && lesson.resource_status !== 'verified') return 'A topic-specific resource is still pending verification. Say “refresh lesson” to retry research, or “test my proficiency” to try the assessment using the practice objective and available evidence.';
    const selected = context(program, task, lesson);
    const raw = await provider.mentorQuiz({ instructions: await assessmentInstructions(), context: { ...selected, challenge } });
    if (!Array.isArray(raw.questions) || raw.questions.length !== questionKinds.length) throw new Error('The assessment must contain five questions.');
    const allowed = new Set(selected.curriculum.map(item => item.id));
    const questions = questionKinds.map((kind, index) => {
      const question = raw.questions[index];
      if (question.kind !== kind || !allowed.has(question.competency)) throw new Error('The assessment contained an unknown question category or competency.');
      return {
        kind, competency: question.competency, prompt: text(question.prompt, 500), rubric: list(question.rubric, 4, 350),
        practical: question.practical === true || /hands-on|practical/i.test(program.study_preferences || '') && ['application', 'troubleshooting'].includes(kind)
      };
    });
    const quiz = { id: randomUUID(), task_id: task.id, challenge, questions, answers: [], started_at: now().toISOString() };
    const saved = await programs.updateLearning(program.id, (state, at) => {
      const fresh = ongoing(state);
      if (fresh?.id !== task.id || activeAssessment(state, fresh)) return state;
      const next = updateTask(state, fresh, { learning_status: 'ready_for_assessment', started_at: fresh.started_at || at }, at);
      return { ...next, learning: { ...next.learning, current_assessment: quiz } };
    });
    const pending = activeAssessment(saved, task);
    const next = saved.daily_tasks.find(item => item.day_number > task.day_number && item.kind !== 'rest' && item.status === 'pending');
    if (pending?.id === quiz.id && lesson.resource_status === 'verified' && next && !saved.learning.lessons[next.id]) void prepare(saved, next).catch(() => {});
    return pending ? formatQuestion(pending) : 'That lesson changed while preparing the assessment. Open the current lesson to continue.';
  }

  async function answer(reference, value) {
    const program = await programs.read(reference);
    const task = ongoing(program);
    const quiz = task && activeAssessment(program, task);
    if (!quiz) return 'Say “start assessment” first.';
    const answerText = value.trim();
    if (!answerText || answerText.length > 10_000) return 'Submit a shorter answer or a redacted excerpt.';
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:client-key-data|access_token|api_key|authorization)\s*[:=]\s*(?:Bearer\s+)?["']?[\w+./=-]{24,}/i.test(answerText)) return 'This looks like it may contain a credential. Remove it and submit the relevant redacted evidence.';
    const index = quiz.answers.length;
    const question = quiz.questions[index];
    const raw = await provider.mentorGrade({ instructions: await assessmentInstructions(), answer: answerText,
      context: { question, topic: task.title, evidence: getEvidence(program, task) } });
    if (!Number.isInteger(raw.points) || raw.points < 0 || raw.points > 4) throw new Error('The assessor returned an invalid score.');
    const artifact = typeof raw.artifact_excerpt === 'string' ? raw.artifact_excerpt.trim() : '';
    const validArtifact = question.practical && artifact.length >= 8 && answerText.includes(artifact);
    let syntax = null;
    const fencedJson = answerText.match(/^```json\s*\n([\s\S]+?)\n```/im);
    if (validArtifact && fencedJson?.[1].includes(artifact)) {
      try { JSON.parse(fencedJson[1]); syntax = 'submitted JSON syntax checked locally'; }
      catch { syntax = 'submitted JSON failed local syntax validation'; }
    }
    const practice_evidence = !question.practical ? null : validArtifact && syntax !== 'submitted JSON failed local syntax validation' ? 'artifact reviewed; execution unverified' : 'self-reported or insufficient';
    const entry = {
      answer: answerText, points: question.practical && practice_evidence !== 'artifact reviewed; execution unverified' ? Math.min(raw.points, 2) : raw.points,
      concept: text(raw.concept, 120), feedback: text(raw.feedback, 350), competency: question.competency, practice_evidence, syntax,
      artifact_excerpt: validArtifact ? artifact.slice(0, 500) : null, answered_at: now().toISOString()
    };
    let applied = false;
    const saved = await programs.updateLearning(program.id, (state, at) => {
      const fresh = ongoing(state);
      const active = fresh && activeAssessment(state, fresh);
      if (active?.id !== quiz.id || active.answers.length !== index) return state;
      applied = true;
      const nextQuiz = { ...active, answers: [...active.answers, entry] };
      if (nextQuiz.answers.length < nextQuiz.questions.length) {
        return { ...state, updated_at: at, learning: { ...state.learning, current_assessment: nextQuiz } };
      }
      return finish(state, fresh, nextQuiz, at);
    });
    const pending = saved.learning.current_assessment;
    if (!applied) return pending ? `That question already advanced.\n${formatQuestion(pending)}` : 'This assessment was already recorded. Check your progress.';
    if (pending) return `${entry.feedback}${entry.syntax ? ` · ${entry.syntax}` : ''}\n\n${formatQuestion(pending)}`;
    return scoreSummary(saved.learning.attempts.at(-1));
  }

  function finish(program, task, quiz, at) {
    const answers = quiz.answers;
    const score = Math.round(100 * answers.reduce((sum, item) => sum + item.points, 0) / (4 * answers.length));
    const { pass, mastery } = program.learning.thresholds;
    const evidence = [...new Set(answers.flatMap(item => [item.practice_evidence, item.syntax].filter(Boolean)))];
    const practicalGap = answers.some(item => item.practice_evidence === 'self-reported or insufficient');
    const outcome = score < pass ? 'needs_revision' : score >= mastery && !practicalGap ? 'mastered' : 'completed';
    const weak = answers.filter(item => item.points < 3 || item.practice_evidence === 'self-reported or insufficient');
    const strengths = [...new Set(answers.filter(item => item.points >= 3).map(item => item.concept))];
    const next_action = outcome === 'needs_revision' ? 'Open today’s lesson for targeted revision, then start a new assessment.'
      : outcome === 'completed' ? 'Continue with the next day. Revisit the scheduled gaps before the next cumulative check.'
        : 'Continue with the next day. A spaced retrieval check is queued.';
    const attempt = {
      id: quiz.id, task_id: task.id, day_number: task.day_number, score, kind: task.kind, challenge: quiz.challenge,
      evidence: answers, questions: quiz.questions.map(({ kind, competency, prompt }) => ({ kind, competency, prompt })),
      strengths, weak: weak.map(({ concept, competency, feedback }) => ({ concept, competency, feedback })),
      practice_evidence: evidence, outcome, thresholds: { pass, mastery }, next_action,
      summary: `${task.title} · ${strengths.join(', ') || 'revision required'} · ${score}%`,
      started_at: quiz.started_at, completed_at: at
    };
    const passed = outcome !== 'needs_revision';
    const verified = new Set(answers.filter(item => item.points >= 3).map(item => item.competency));
    const unresolved = new Set(answers.filter(item => item.points < 3).map(item => item.competency));
    const prior = program.learning.revisions.map(item => passed && !item.reviewed_at && item.due_day <= task.day_number
      && verified.has(item.competency) && !unresolved.has(item.competency) ? { ...item, reviewed_at: at } : item);
    const targets = weak.length ? weak : [{ competency: task.competencies[0], concept: task.title }];
    const later = program.daily_tasks.filter(item => item.day_number > task.day_number && item.kind !== 'rest');
    const due = passed ? [3, 7].map(delay => (later.find(item => item.day_number >= task.day_number + delay) || later.at(-1))?.day_number).filter(Boolean) : [task.day_number];
    const revisions = [...prior];
    for (const dueDay of new Set(due)) for (const item of targets) {
      if (!revisions.some(old => !old.reviewed_at && old.competency === item.competency && old.due_day === dueDay)) revisions.push({
        lesson_id: task.id, competency: item.competency, concept: item.concept, due_day: dueDay,
        due_date: datePlus(at, dueDay - task.day_number), reviewed_at: null
      });
    }
    const next = updateTask(program, task, { learning_status: outcome, status: passed ? 'completed' : 'pending', completed_at: passed ? at : null }, at);
    const lesson = program.learning.lessons[task.id];
    return { ...next, learning: { ...next.learning, current_assessment: null, attempts: [...next.learning.attempts, attempt], revisions,
      lessons: { ...next.learning.lessons, [task.id]: { ...lesson, remediation: false } } } };
  }

  async function finishRest(reference) {
    const program = await programs.updateLearning(reference, (state, at) => {
      const task = ongoing(state);
      return task?.kind === 'rest' ? updateTask(state, task, { learning_status: 'completed', status: 'completed', completed_at: at }, at) : state;
    });
    const next = ongoing(program);
    return next ? `Next · Day ${next.day_number}, ${next.title}. Ask what to study today when you’re ready.` : 'All scheduled days are complete.';
  }

  async function refresh(reference, count = 1) {
    let program = await programs.read(reference);
    const tasks = program.daily_tasks.filter(task => task.status === 'pending' && task.kind !== 'rest').slice(0, count);
    for (const task of tasks) program = await prepare(program, task, { refresh: count === 1, remediation: task.learning_status === 'needs_revision' });
    return tasks.map(task => `Day ${task.day_number} · ${task.title} · ${planStatus(program, task)}`).join('\n') || 'There are no upcoming lessons to prepare.';
  }

  async function checkCurriculum(reference) {
    const program = await programs.read(reference);
    let checked;
    try {
      const sources = await research.curriculumEvidence(program, program.learning.curriculum.references);
      checked = sources.length && await provider.compareCurriculum({ curriculum: program.learning.curriculum, sources });
      if (checked && (!Array.isArray(checked.source_ids) || !checked.source_ids.length || checked.source_ids.some(id => !sources.some(item => item.id === id)))) checked = null;
      if (checked) checked = { status: ['unchanged', 'change_detected', 'inconclusive'].includes(checked.status) ? checked.status : 'inconclusive', summary: text(checked.summary, 600),
        references: sources.filter(source => checked.source_ids.includes(source.id)).map(({ title, url }) => ({ title, url })) };
    } catch { checked = null; }
    if (!checked) checked = { status: 'inconclusive', summary: 'Current curriculum details could not be verified. Your recorded curriculum and roadmap are still available.', references: [] };
    await programs.updateLearning(reference, (state, at) => ({ ...state, updated_at: at, learning: { ...state.learning, curriculum_check: { ...checked, checked_at: at } } }));
    return [`Curriculum check · ${checked.status.replace('_', ' ')}`, checked.summary, ...checked.references.map(item => `${item.title} · ${item.url}`)].join('\n');
  }

  return { start, ready, begin, answer, finishRest, getEvidence, refresh, checkCurriculum };
}
