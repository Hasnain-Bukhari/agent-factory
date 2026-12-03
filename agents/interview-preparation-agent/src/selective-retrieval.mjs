import { getCampaignView, readCampaignRegistry } from './campaigns.mjs';
import { PREPARATION_MODULES } from './competencies.mjs';
import { readPracticeRegistry } from './practice.mjs';
import { readMockRegistry } from './mocks.mjs';
import { readInterviewFeedbackRegistry } from './interview-feedback.mjs';
import { readResourceRegistry } from './resources.mjs';

const DEFAULTS = Object.freeze({ files: 7, records: 40, excerpt_chars: 500, age_days: 180 });
const MAXIMUMS = Object.freeze({ files: 7, records: 100, excerpt_chars: 1000, age_days: 3650 });

function optionsFor(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Retrieval options must be an object.');
  const allowed = ['campaign_id', 'modules', 'stages', 'query', 'limits', 'at'];
  if (Object.keys(input).some(key => !allowed.includes(key))) throw new Error('Unsupported retrieval option.');
  const list = (value, label) => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > 20 || value.some(item => typeof item !== 'string' || !item.trim() || item.length > 300 || /\p{C}/u.test(item))) throw new Error(`Invalid retrieval ${label}.`);
    return [...new Set(value.map(item => item.trim()))];
  };
  const modules = list(input.modules, 'modules');
  if (modules.some(item => !PREPARATION_MODULES.includes(item))) throw new Error('Invalid retrieval module.');
  const stages = list(input.stages, 'stages');
  const query = input.query === undefined ? '' : input.query;
  if (typeof query !== 'string' || query.length > 500 || /\p{C}/u.test(query)) throw new Error('Invalid retrieval query.');
  const given = input.limits === undefined ? {} : input.limits;
  if (!given || typeof given !== 'object' || Array.isArray(given) || Object.keys(given).some(key => !(key in DEFAULTS))) throw new Error('Invalid retrieval limits.');
  const limits = { ...DEFAULTS, ...given };
  for (const [key, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value < (key === 'files' ? 3 : 1) || value > MAXIMUMS[key]) throw new Error(`Invalid retrieval ${key} limit.`);
  }
  const at = input.at === undefined ? new Date().toISOString() : input.at;
  if (typeof at !== 'string' || !/^\d{4}-\d\d-\d\dT/.test(at) || !Number.isFinite(Date.parse(at))) throw new Error('Invalid retrieval time.');
  return { campaignId: input.campaign_id, modules, stages, query: query.trim().toLowerCase(), limits, at };
}

// The three core registries are fixed inputs. Optional registries are read in the
// documented order, so the limit also bounds which logical files are accessed.
export async function retrieveSelectiveContext(files, input = {}) {
  const { campaignId, modules, stages, query, limits, at } = optionsFor(input);
  const campaigns = await readCampaignRegistry(files.campaignFile, files.competencyFile, files.requirementFile);
  let selectedId = campaignId;
  if (selectedId === undefined) {
    const active = campaigns.campaigns.filter(item => item.status === 'active');
    if (active.length !== 1) throw new Error('Select a campaign explicitly unless exactly one campaign is active.');
    selectedId = active[0].id;
  }
  const view = await getCampaignView(files.campaignFile, files.competencyFile, files.requirementFile, selectedId);
  const selectedCompetencies = view.competencies.filter(item => !modules.length || modules.includes(item.module));
  const moduleCompetencyIds = new Set(selectedCompetencies.map(item => item.id));
  const requirements = view.requirements.filter(item => (!stages.length || stages.includes(item.scope.stage)) && item.competency_ids.some(id => moduleCompetencyIds.has(id)));
  const requirementIds = new Set(requirements.map(item => item.id));
  const competencyIds = new Set(requirements.flatMap(item => item.competency_ids).filter(id => moduleCompetencyIds.has(id)));
  const recent = value => Number.isFinite(Date.parse(value)) && Date.parse(value) <= Date.parse(at) && Date.parse(value) >= Date.parse(at) - limits.age_days * 86_400_000;
  const excerpt = value => value.slice(0, limits.excerpt_chars);
  const result = { campaign: { id: view.campaign.id, name: excerpt(view.campaign.name), status: view.campaign.status }, limits, as_of: at, files_read: 3, requirements: [], competencies: [], sessions: [], notes: [], resources: [] };
  let remaining = limits.records;
  const add = (category, values) => { const chosen = values.slice(0, remaining); result[category].push(...chosen); remaining -= chosen.length; };
  const ordered = values => values.sort((a, b) => a.id.localeCompare(b.id));
  add('requirements', ordered(requirements.map(item => ({ id: item.id, text: excerpt(item.original_text), stage: item.scope.stage, competency_ids: item.competency_ids.filter(id => competencyIds.has(id)), source: { kind: item.source.kind, title: excerpt(item.source.title) }, observed_at: item.freshness.observed_at, expires_at: item.freshness.expires_at, confidence: item.confidence, uncertainty: item.uncertainty === null ? null : excerpt(item.uncertainty) }))));
  add('competencies', ordered(selectedCompetencies.filter(item => competencyIds.has(item.id)).map(item => ({ id: item.id, module: item.module, name: excerpt(item.name), proficiency: item.proficiency.level, assessed_at: item.proficiency.assessed_at, expires_at: item.proficiency.expires_at, uncertainty: item.proficiency.uncertainty === null ? null : excerpt(item.proficiency.uncertainty) }))));
  const intersects = (items, selected) => items.some(id => selected.has(id));
  if (limits.files >= 4) {
    const practice = await readPracticeRegistry(files.practiceFile); result.files_read++;
    const exercises = new Map(practice.exercises.map(item => [item.id, item]));
    const sessions = practice.sessions.filter(item => item.proposal.campaign_ids.includes(selectedId) && recent(item.started_at) && item.proposal.exercise_ids.some(id => {
      const exercise = exercises.get(id); return exercise && intersects(exercise.requirement_ids, requirementIds) && intersects(exercise.competency_ids, competencyIds);
    })).map(item => ({ id: item.id, kind: 'diagnostic', status: item.status, started_at: item.started_at }));
    add('sessions', sessions.sort((a, b) => b.started_at.localeCompare(a.started_at) || a.id.localeCompare(b.id)));
  }
  if (limits.files >= 5) {
    const mock = await readMockRegistry(files.mockFile); result.files_read++;
    const sessions = mock.sessions.filter(item => item.proposal.campaign_ids.includes(selectedId) && recent(item.started_at) && intersects(item.proposal.competency_ids, competencyIds) && (!stages.length || stages.includes(item.proposal.stage)))
      .map(item => ({ id: item.id, kind: 'mock', status: item.status, started_at: item.started_at }));
    add('sessions', sessions.sort((a, b) => b.started_at.localeCompare(a.started_at) || a.id.localeCompare(b.id)));
  }
  if (limits.files >= 6) {
    const feedback = await readInterviewFeedbackRegistry(files.feedbackFile); result.files_read++;
    const terms = query.match(/[\p{L}\p{N}]+/gu) || [];
    const notes = terms.length && !modules.length ? feedback.records.filter(item => item.proposal.campaign_id === selectedId).flatMap(item => item.proposal.entries.filter(entry => recent(entry.observed_at) && (!stages.length || stages.includes(entry.from_stage) || stages.includes(entry.to_stage)) && terms.every(term => entry.raw_text.toLowerCase().includes(term))).map(entry => ({ id: entry.id, feedback_id: item.proposal.feedback_id, observed_at: entry.observed_at, text: excerpt(entry.raw_text) }))) : [];
    add('notes', notes.sort((a, b) => b.observed_at.localeCompare(a.observed_at) || a.id.localeCompare(b.id)));
  }
  if (limits.files >= 7) {
    const resources = await readResourceRegistry(files.resourceFile); result.files_read++;
    add('resources', ordered(resources.resources.filter(item => item.relevance.campaign_ids.includes(selectedId) && intersects(item.relevance.requirement_ids, requirementIds) && intersects(item.relevance.competency_ids, competencyIds) && recent(item.citation.retrieved_at)).map(item => ({ id: item.id, title: excerpt(item.citation.title), locator: item.citation.locator, retrieved_at: item.citation.retrieved_at, access: item.access.status, summary: excerpt(item.relevance.summary) }))));
  }
  return result;
}
