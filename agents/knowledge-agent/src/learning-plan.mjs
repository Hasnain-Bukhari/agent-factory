import { ckad } from '../references/ckad.mjs';

const kinds = new Set(['study', 'revision', 'assessment', 'catch-up', 'review', 'mock', 'rest']);
const presets = [ckad];
const dayMs = 86_400_000;
const idPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function text(value, max = 500) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('The learning plan contains an empty objective or description.');
  const clean = value.trim().replace(/https?:\/\/[^\s`<>)]+/gi, '[address omitted]');
  return clean.length > max ? clean.slice(0, max - 1).trimEnd() + '…' : clean;
}

function publicLink(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Invalid reviewed source URL.');
  return url.href;
}

function ids(values, allowed) {
  if (!Array.isArray(values) || values.some(id => !allowed.has(id))) throw new Error('The plan referenced an unknown competency.');
  return [...new Set(values)];
}

function localDatePlus(date, days) {
  return new Date(Date.parse(date + 'T00:00:00Z') + days * dayMs).toISOString().slice(0, 10);
}

export function normalizeRequest(request, today) {
  const deadline = request.deadline ?? null;
  let duration = request.duration_days;
  if (typeof duration === 'string' && /^\d+$/.test(duration)) duration = Number(duration);
  const weekday = new Date(today + 'T00:00:00Z').getUTCDay();
  const alignWeek = !deadline && (duration == null || duration >= 7) && Number(request.weekend_minutes) > Number(request.time_budget_minutes);
  const start = alignWeek ? localDatePlus(today, (8 - weekday) % 7) : today;
  if (duration == null && /^\d{4}-\d{2}-\d{2}$/.test(deadline ?? '')) {
    duration = Math.round((Date.parse(deadline) - Date.parse(start)) / dayMs) + 1;
  }
  if (duration == null) duration = 28;
  return { ...request, duration_days: duration, start_date: start, deadline: deadline ?? (Number.isInteger(duration) && duration >= 1 && duration <= 365 ? localDatePlus(start, duration - 1) : null) };
}

function curatedPlan(input, now) {
  const preset = presets.find(item => item.matches(input)
    && now().valueOf() - Date.parse(item.plan.mentoring.curriculum.checked_at) < 28 * dayMs);
  return preset?.plan ?? null;
}

export function validateMentoredPlan(plan, weekday, weekend, duration) {
  const spec = plan.mentoring;
  if (!spec || !Array.isArray(spec.weeks) || !Array.isArray(spec.curriculum?.competencies) || !duration) throw new Error('The mentored plan requires a curriculum, numbered weeks and a duration.');
  const allowed = new Set();
  const competencies = spec.curriculum.competencies.map(item => {
    if (!idPattern.test(item.id) || allowed.has(item.id)) throw new Error('Invalid or duplicate curriculum competency ID.');
    allowed.add(item.id);
    return { id: item.id, domain: text(item.domain), title: text(item.title) };
  });
  if (!competencies.length || competencies.length > 75) throw new Error('The curriculum requires between 1 and 75 competencies.');
  const curriculum = {
    version: text(spec.curriculum.version, 150),
    status: spec.curriculum.status === 'reviewed' ? 'reviewed' : 'provisional',
    checked_at: spec.curriculum.checked_at ?? null,
    references: (spec.curriculum.references || []).map(item => ({ title: text(item.title), url: publicLink(item.url) })),
    competencies,
    exam: spec.curriculum.exam ? text(spec.curriculum.exam, 1200) : null
  };
  if (curriculum.status === 'reviewed' && (!curriculum.references.length || !Number.isFinite(Date.parse(curriculum.checked_at)))) throw new Error('A reviewed curriculum requires inspected sources and a review date.');
  if (spec.weeks.length !== Math.ceil(duration / 7) || plan.milestones.length !== Math.ceil(spec.weeks.length / 4)) throw new Error('The roadmap has missing weeks or milestones.');
  const weeks = spec.weeks.map((item, index) => ({
    week: index + 1, milestone_id: `milestone-${Math.floor(index / 4) + 1}`,
    title: text(item.title, 120).replace(/^Week\s+\d+\s*[—·:-]\s*/i, ''),
    objective: text(item.objective, 320)
  }));
  if (plan.daily_tasks.length !== duration) throw new Error('A mentored plan requires exactly one session for each scheduled day.');

  const taught = new Set();
  const assessed = new Set();
  const tasks = plan.daily_tasks.map((item, index) => {
    const day = index + 1;
    const week = Math.ceil(day / 7);
    if (item.day_number !== day || !kinds.has(item.kind)) throw new Error(`Invalid session on day ${day}.`);
    const budget = (day - 1) % 7 >= 5 ? weekend : weekday;
    if (!Number.isInteger(item.estimated_minutes) || item.estimated_minutes > budget || item.estimated_minutes < (item.kind === 'rest' ? 0 : 5) || (item.kind === 'rest' && item.estimated_minutes !== 0)) throw new Error(`Day ${day} exceeds its study budget or has no usable time.`);
    const covers = ids(item.competencies, allowed);
    const tests = ids(item.assesses, allowed);
    if (item.kind !== 'rest' && (!covers.length || !tests.length)) throw new Error(`Day ${day} is missing teaching or assessment coverage.`);
    if (item.kind === 'rest' && (covers.length || tests.length)) throw new Error(`Rest day ${day} cannot introduce or assess competencies.`);
    covers.forEach(id => taught.add(id));
    tests.forEach(id => assessed.add(id));
    return {
      ...item, title: text(item.title, 120), objective: text(item.objective), week,
      milestone_id: weeks[week - 1].milestone_id, competencies: covers, assesses: tests,
      resource_based: item.kind === 'study' || item.kind === 'revision',
      practice: text(item.practice), check: text(item.check)
    };
  });
  const missing = [...allowed].filter(id => !taught.has(id) || !assessed.has(id));
  if (missing.length) throw new Error(`Curriculum coverage is incomplete for ${missing.join(', ')}.`);
  return {
    tasks,
    learning: {
      roadmap_version: 1, curriculum, weeks, weekend_minutes: weekend,
      resources: {}, lessons: {}, attempts: [], revisions: [], current_assessment: null,
      thresholds: { pass: 70, mastery: 85 }, minutes_logged: 0, slip_days: 0,
      // Only bundled, directly reviewed content may seed verified assets. Model plans never receive these fields.
      ...bundledAssets(spec.assets, duration)
    }
  };
}

function bundledAssets(assets, duration) {
  if (!assets) return {};
  const resources = {};
  const lessons = {};
  for (const [id, item] of Object.entries(assets.resources)) {
    if (!idPattern.test(id) || !Number.isFinite(Date.parse(item.last_verified_at))) throw new Error('Invalid reviewed asset.');
    const sections = item.sections.map(value => ({ label: text(value), locator: text(value) }));
    resources[id] = { ...item, id, final_url: publicLink(item.final_url), sections, access_status: 'reviewed' };
  }
  for (const [day, lesson] of Object.entries(assets.lessons)) {
    if (!Number.isInteger(Number(day)) || Number(day) < 1 || Number(day) > duration || !resources[lesson.primary?.source_id]) throw new Error('Invalid lesson asset.');
    lessons[`task-${day}`] = { ...lesson, preset: true, resource_status: 'verified' };
  }
  return { resources, lessons };
}

export async function generateMentoredPlan({ input, provider, instructions, research, now = () => new Date() }) {
  const preset = curatedPlan(input, now);
  if (preset) return preset;
  const verified = await research.curriculumEvidence(input).catch(() => []);
  const weeks = Math.ceil(input.duration_days / 7);
  const outline = await provider.outlineLearning({ instructions, input, weeks, evidence: verified });
  const references = Array.isArray(outline.source_ids) ? [...new Set(outline.source_ids)].map(id => {
    const source = verified.find(item => item.id === id);
    if (!source) throw new Error('The curriculum cited an unreviewed source.');
    return { title: source.title, url: source.url };
  }) : [];
  if (!Array.isArray(outline.weeks) || outline.weeks.length !== weeks || !Array.isArray(outline.milestones) || outline.milestones.length !== Math.ceil(weeks / 4)) throw new Error('The planner did not return the requested weeks and milestones.');
  const curriculum = {
    competencies: outline.competencies,
    version: references.length ? outline.version || 'Source-reviewed learning outline' : 'Provisional learning outline',
    exam: references.length ? outline.exam : null,
    checked_at: references.length ? now().toISOString() : null,
    status: references.length ? 'reviewed' : 'provisional',
    references
  };
  const dailyTasks = [];
  for (let index = 0; index < weeks; index += 4) {
    const batches = outline.weeks.slice(index, index + 4).map(async (target, offset) => {
      const week = index + offset + 1;
      const first = (week - 1) * 7 + 1;
      const last = Math.min(input.duration_days, first + 6);
      const { days } = await provider.planLearningWeek({ instructions, input, week, first, last, target, competencies: outline.competencies, prior: outline.weeks[week - 2]?.objective, next: outline.weeks[week]?.objective });
      if (!Array.isArray(days) || days.length !== last - first + 1) throw new Error(`The planner omitted part of week ${week}.`);
      for (const id of target.teaches) if (!days.some(day => day.competencies.includes(id))) throw new Error(`Week ${week} omitted teaching for ${id}.`);
      for (const id of target.assesses) if (!days.some(day => day.assesses.includes(id))) throw new Error(`Week ${week} omitted assessment for ${id}.`);
      return days;
    });
    dailyTasks.push(...(await Promise.all(batches)).flat());
  }
  return { title: outline.title, roadmap: outline.milestones.map(item => ({ title: item.title })), milestones: outline.milestones, daily_tasks: dailyTasks, mentoring: { curriculum, weeks: outline.weeks } };
}
