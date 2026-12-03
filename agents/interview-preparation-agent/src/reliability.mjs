import { readCampaignRegistry } from './campaigns.mjs';
import { isEvidenceStale, readCompetencyProfile } from './competencies.mjs';
import { previewDiagnostic, readPracticeRegistry, validateDiagnosticProposal } from './practice.mjs';
import { isRequirementStale, readRequirementRegistry } from './requirements.mjs';
import { readResourceRegistry } from './resources.mjs';
import { createStableId } from './storage.mjs';

const DAY_MS = 86_400_000;
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const ID = Object.freeze({
  campaign: new RegExp(`^campaign_${UUID}$`),
  competency: new RegExp(`^competency_${UUID}$`),
  evidence: new RegExp(`^evidence_${UUID}$`),
  requirement: new RegExp(`^requirement_${UUID}$`),
  resource: new RegExp(`^resource_${UUID}$`),
  reassessment: new RegExp(`^reassessment_${UUID}$`),
  'knowledge-refresh': new RegExp(`^knowledge-refresh_${UUID}$`)
});

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object.`);
  return value;
}

function exact(value, keys, label) {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new Error(`${label} contains unsupported or missing fields.`);
  }
}

function stable(value, kind, label) {
  if (typeof value !== 'string' || !ID[kind].test(value)) throw new Error(`${label} is invalid.`);
  return value;
}

function timestamp(value, label) {
  const normalized = value instanceof Date ? value.toISOString() : value;
  if (typeof normalized !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(normalized) || !Number.isFinite(Date.parse(normalized))) {
    throw new Error(`${label} must be an ISO date-time.`);
  }
  return normalized;
}

function positive(value, label, maximum) {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new Error(`${label} is invalid.`);
  return value;
}

function text(value, label, maximum) {
  if (typeof value !== 'string') throw new Error(`${label} must be text.`);
  const normalized = value.trim();
  if (!normalized || normalized.length > maximum || /\p{C}/u.test(normalized)) throw new Error(`${label} is invalid.`);
  return normalized;
}

function stringList(value, label, maximum = 30) {
  if (!Array.isArray(value) || value.length > maximum) throw new Error(`${label} are invalid.`);
  const normalized = value.map((item, index) => text(item, `${label} item ${index + 1}`, 2000));
  if (new Set(normalized).size !== normalized.length) throw new Error(`${label} must not contain duplicates.`);
  return normalized;
}

function elapsedDays(from, to) {
  return Math.max(0, Math.floor((Date.parse(to) - Date.parse(from)) / DAY_MS));
}

function latest(values) {
  const usable = values.filter(Boolean);
  if (!usable.length) return null;
  return usable.sort((left, right) => Date.parse(right) - Date.parse(left))[0];
}

async function state(campaignFile, competencyFile, requirementFile, resourceFile, practiceFile) {
  const [campaigns, profile, requirements, resources, practice] = await Promise.all([
    readCampaignRegistry(campaignFile, competencyFile, requirementFile),
    readCompetencyProfile(competencyFile),
    readRequirementRegistry(requirementFile, competencyFile),
    readResourceRegistry(resourceFile),
    readPracticeRegistry(practiceFile)
  ]);
  return { campaigns, profile, requirements, resources, practice };
}

function selectedCampaign(registry, campaignId) {
  stable(campaignId, 'campaign', 'Reliability campaign ID');
  const campaign = registry.campaigns.find(item => item.id === campaignId);
  if (!campaign) throw new Error(`Unknown campaign: ${campaignId}`);
  if (!['active', 'paused'].includes(campaign.status)) {
    throw new Error('Reliability review requires an active or paused campaign.');
  }
  return campaign;
}

function practiceActivity(practice, campaignId, competencyId) {
  const times = [];
  for (const session of practice.sessions) {
    if (!session.proposal.campaign_ids.includes(campaignId) || !session.proposal.competency_ids.includes(competencyId)) continue;
    times.push(session.started_at, session.completed_at, ...session.responses.map(item => item.submitted_at));
  }
  return times;
}

function reliabilityView(current, campaign, inactivityDays, asOf) {
  if (Date.parse(asOf) < Date.parse(campaign.created_at)) throw new Error('Reliability review cannot precede campaign creation.');
  const evidenceByCompetency = new Map(campaign.competency_ids.map(id => [id, []]));
  for (const evidence of current.profile.evidence) {
    if (evidence.status === 'active' && evidenceByCompetency.has(evidence.competency_id)) {
      evidenceByCompetency.get(evidence.competency_id).push(evidence);
    }
  }
  const competenciesById = new Map(current.profile.competencies.map(item => [item.id, item]));
  const competencies = campaign.competency_ids.map(competencyId => {
    const competency = competenciesById.get(competencyId);
    const evidence = evidenceByCompetency.get(competencyId);
    const staleEvidence = evidence.filter(item => isEvidenceStale(item, new Date(asOf)));
    const lastActivityAt = latest([
      campaign.created_at,
      competency.last_assessed_at,
      ...evidence.map(item => item.observed_at),
      ...practiceActivity(current.practice, campaign.id, competencyId)
    ]);
    const inactiveForDays = elapsedDays(lastActivityAt, asOf);
    return {
      competency_id: competency.id,
      module: competency.module,
      last_activity_at: lastActivityAt,
      inactive_for_days: inactiveForDays,
      prolonged_inactivity: inactiveForDays >= inactivityDays,
      active_evidence_ids: evidence.map(item => item.id),
      stale_evidence_ids: staleEvidence.map(item => item.id),
      proficiency_stale: competency.proficiency.expires_at !== null
        && Date.parse(competency.proficiency.expires_at) <= Date.parse(asOf)
    };
  });
  const requirementById = new Map(current.requirements.requirements.map(item => [item.id, item]));
  const staleRequirementIds = campaign.requirement_ids.filter(id => {
    const requirement = requirementById.get(id);
    return requirement?.status === 'active' && isRequirementStale(requirement, new Date(asOf));
  });
  const campaignResources = current.resources.resources.filter(item => item.relevance.campaign_ids.includes(campaign.id));
  const refreshDueResourceIds = campaignResources.filter(item => (
    item.access.status === 'refresh_failed'
    || (item.freshness.refresh_after !== null && Date.parse(item.freshness.refresh_after) <= Date.parse(asOf))
  )).map(item => item.id);
  return {
    schema_version: 1,
    campaign: { id: campaign.id, status: campaign.status, updated_at: campaign.updated_at },
    as_of: asOf,
    inactivity_days: inactivityDays,
    competencies,
    stale_requirement_ids: staleRequirementIds,
    refresh_due_resource_ids: refreshDueResourceIds
  };
}

export async function reviewCampaignReliability(
  campaignFile, competencyFile, requirementFile, resourceFile, practiceFile,
  { campaignId, inactivityDays = 30, at } = {}
) {
  positive(inactivityDays, 'Reliability inactivity days', 3650);
  const asOf = timestamp(at || new Date(), 'Reliability review time');
  const current = await state(campaignFile, competencyFile, requirementFile, resourceFile, practiceFile);
  return reliabilityView(current, selectedCampaign(current.campaigns, campaignId), inactivityDays, asOf);
}

function candidateOrder(left, right) {
  const leftRisk = Number(left.proficiency_stale) * 2 + Number(left.stale_evidence_ids.length > 0);
  const rightRisk = Number(right.proficiency_stale) * 2 + Number(right.stale_evidence_ids.length > 0);
  return rightRisk - leftRisk || right.inactive_for_days - left.inactive_for_days
    || left.competency_id.localeCompare(right.competency_id);
}

export function validateReassessmentProposal(value) {
  object(value, 'Reassessment proposal');
  exact(value, [
    'schema_version', 'id', 'campaign_id', 'reason', 'inactivity_days', 'selected_competencies',
    'omitted_competencies', 'diagnostic_proposal', 'created_at'
  ], 'Reassessment proposal');
  if (value.schema_version !== 1) throw new Error('Unsupported reassessment proposal version.');
  stable(value.id, 'reassessment', 'Reassessment proposal ID');
  stable(value.campaign_id, 'campaign', 'Reassessment campaign ID');
  text(value.reason, 'Reassessment reason', 2000);
  positive(value.inactivity_days, 'Reassessment inactivity days', 3650);
  if (!Array.isArray(value.selected_competencies) || !value.selected_competencies.length || value.selected_competencies.length > 20) {
    throw new Error('Reassessment selected competencies are invalid.');
  }
  for (const item of value.selected_competencies) {
    object(item, 'Reassessment selected competency');
    exact(item, ['competency_id', 'reasons'], 'Reassessment selected competency');
    stable(item.competency_id, 'competency', 'Reassessment selected competency ID');
    stringList(item.reasons, 'Reassessment selected competency reasons', 4);
  }
  if (!Array.isArray(value.omitted_competencies) || value.omitted_competencies.length > 100) throw new Error('Reassessment omitted competencies are invalid.');
  for (const item of value.omitted_competencies) {
    object(item, 'Reassessment omitted competency');
    exact(item, ['competency_id', 'reason'], 'Reassessment omitted competency');
    stable(item.competency_id, 'competency', 'Reassessment omitted competency ID');
    text(item.reason, 'Reassessment omitted competency reason', 500);
  }
  const diagnostic = validateDiagnosticProposal(value.diagnostic_proposal);
  if (!diagnostic.campaign_ids.includes(value.campaign_id)) throw new Error('Reassessment diagnostic must include its campaign.');
  const selectedIds = value.selected_competencies.map(item => item.competency_id).sort();
  if (JSON.stringify(selectedIds) !== JSON.stringify([...diagnostic.competency_ids].sort())) {
    throw new Error('Reassessment diagnostic must cover exactly the selected competencies.');
  }
  timestamp(value.created_at, 'Reassessment created_at');
  return structuredClone(value);
}

export async function previewInactivityReassessment(
  campaignFile, competencyFile, requirementFile, resourceFile, practiceFile, input, { at } = {}
) {
  object(input, 'Reassessment input');
  exact(input, ['campaign_id', 'inactivity_days', 'max_competencies', 'available_minutes', 'title', 'instructions'], 'Reassessment input');
  stable(input.campaign_id, 'campaign', 'Reassessment campaign ID');
  positive(input.inactivity_days, 'Reassessment inactivity days', 3650);
  positive(input.max_competencies, 'Reassessment maximum competencies', 20);
  positive(input.available_minutes, 'Reassessment available minutes', 480);
  const title = text(input.title, 'Reassessment title', 300);
  const instructions = stringList(input.instructions, 'Reassessment instructions');
  const createdAt = timestamp(at || new Date(), 'Reassessment preview time');
  const current = await state(campaignFile, competencyFile, requirementFile, resourceFile, practiceFile);
  const campaign = selectedCampaign(current.campaigns, input.campaign_id);
  if (campaign.status !== 'active') throw new Error('A reassessment diagnostic can be previewed only after the campaign is active.');
  const review = reliabilityView(current, campaign, input.inactivity_days, createdAt);
  const candidates = review.competencies.filter(item => (
    item.prolonged_inactivity || item.proficiency_stale || item.stale_evidence_ids.length > 0
  )).sort(candidateOrder);
  if (!candidates.length) throw new Error('No campaign competency currently requires inactivity reassessment.');

  const availableExercises = current.practice.exercises.filter(item => item.campaign_ids.includes(campaign.id));
  const selectedCompetencies = [];
  const selectedExercises = [];
  const omittedCompetencies = [];
  let usedMinutes = 0;
  for (const candidate of candidates) {
    if (selectedCompetencies.length >= input.max_competencies) {
      omittedCompetencies.push({ competency_id: candidate.competency_id, reason: 'Excluded by the competency limit.' });
      continue;
    }
    const alreadyCovered = selectedExercises.find(item => item.competency_ids.includes(candidate.competency_id));
    const exercise = alreadyCovered || availableExercises
      .filter(item => item.competency_ids.includes(candidate.competency_id))
      .sort((left, right) => left.expected_minutes - right.expected_minutes || left.id.localeCompare(right.id))[0];
    if (!exercise) {
      omittedCompetencies.push({ competency_id: candidate.competency_id, reason: 'No campaign exercise covers this competency.' });
      continue;
    }
    if (!alreadyCovered && usedMinutes + exercise.expected_minutes > input.available_minutes) {
      omittedCompetencies.push({ competency_id: candidate.competency_id, reason: 'Excluded by the time limit.' });
      continue;
    }
    if (!alreadyCovered) {
      selectedExercises.push(exercise);
      usedMinutes += exercise.expected_minutes;
    }
    const reasons = [];
    if (candidate.prolonged_inactivity) reasons.push(`No relevant activity for ${candidate.inactive_for_days} days.`);
    if (candidate.proficiency_stale) reasons.push('Recorded proficiency has expired.');
    if (candidate.stale_evidence_ids.length) reasons.push('Active evidence is stale and remains retained for review.');
    selectedCompetencies.push({ competency_id: candidate.competency_id, reasons });
  }
  if (!selectedCompetencies.length) throw new Error('No bounded reassessment can be built from the available campaign exercises and time.');
  const diagnostic = await previewDiagnostic(practiceFile, campaignFile, competencyFile, requirementFile, {
    title,
    purpose: 'reassessment',
    campaign_ids: [campaign.id],
    exercise_ids: selectedExercises.map(item => item.id),
    competency_ids: selectedCompetencies.map(item => item.competency_id),
    available_minutes: input.available_minutes,
    instructions
  }, { at: createdAt });
  return validateReassessmentProposal({
    schema_version: 1,
    id: createStableId('reassessment'),
    campaign_id: campaign.id,
    reason: 'Prolonged inactivity or stale competency evidence requires a bounded check before prior readiness is trusted.',
    inactivity_days: input.inactivity_days,
    selected_competencies: selectedCompetencies,
    omitted_competencies: omittedCompetencies,
    diagnostic_proposal: diagnostic,
    created_at: createdAt
  });
}

export function validateKnowledgeRefreshProposal(value) {
  object(value, 'Knowledge refresh proposal');
  exact(value, ['schema_version', 'id', 'campaign_id', 'as_of', 'requirement_targets', 'resource_targets', 'automatic_actions'], 'Knowledge refresh proposal');
  if (value.schema_version !== 1) throw new Error('Unsupported knowledge refresh proposal version.');
  stable(value.id, 'knowledge-refresh', 'Knowledge refresh proposal ID');
  stable(value.campaign_id, 'campaign', 'Knowledge refresh campaign ID');
  timestamp(value.as_of, 'Knowledge refresh as_of');
  if (!Array.isArray(value.requirement_targets) || value.requirement_targets.length > 100) throw new Error('Knowledge refresh requirement targets are invalid.');
  for (const item of value.requirement_targets) {
    object(item, 'Knowledge refresh requirement target');
    exact(item, ['requirement_id', 'reason', 'next_action'], 'Knowledge refresh requirement target');
    stable(item.requirement_id, 'requirement', 'Knowledge refresh requirement ID');
    text(item.reason, 'Knowledge refresh requirement reason', 500);
    if (item.next_action !== 'owner_should_reverify_source') throw new Error('Knowledge refresh requirement action is invalid.');
  }
  if (!Array.isArray(value.resource_targets) || value.resource_targets.length > 100) throw new Error('Knowledge refresh resource targets are invalid.');
  for (const item of value.resource_targets) {
    object(item, 'Knowledge refresh resource target');
    exact(item, ['resource_id', 'reason', 'next_action'], 'Knowledge refresh resource target');
    stable(item.resource_id, 'resource', 'Knowledge refresh resource ID');
    text(item.reason, 'Knowledge refresh resource reason', 500);
    if (item.next_action !== 'owner_may_run_confirmed_resource_refresh') throw new Error('Knowledge refresh resource action is invalid.');
  }
  if (!Array.isArray(value.automatic_actions) || value.automatic_actions.length !== 0) throw new Error('Knowledge refresh cannot contain automatic actions.');
  return structuredClone(value);
}

export async function previewKnowledgeRefresh(
  campaignFile, competencyFile, requirementFile, resourceFile, input, { at } = {}
) {
  object(input, 'Knowledge refresh input');
  exact(input, ['campaign_id', 'max_requirements', 'max_resources', 'include_manual_resources'], 'Knowledge refresh input');
  stable(input.campaign_id, 'campaign', 'Knowledge refresh campaign ID');
  positive(input.max_requirements, 'Knowledge refresh maximum requirements', 100);
  positive(input.max_resources, 'Knowledge refresh maximum resources', 100);
  if (typeof input.include_manual_resources !== 'boolean') throw new Error('Knowledge refresh manual-resource flag must be boolean.');
  const asOf = timestamp(at || new Date(), 'Knowledge refresh preview time');
  const [campaigns, requirements, resources] = await Promise.all([
    readCampaignRegistry(campaignFile, competencyFile, requirementFile),
    readRequirementRegistry(requirementFile, competencyFile),
    readResourceRegistry(resourceFile)
  ]);
  const campaign = selectedCampaign(campaigns, input.campaign_id);
  const requirementById = new Map(requirements.requirements.map(item => [item.id, item]));
  const requirementTargets = campaign.requirement_ids.map(id => requirementById.get(id)).filter(item => (
    item?.status === 'active' && isRequirementStale(item, new Date(asOf))
  )).sort((left, right) => Date.parse(left.freshness.expires_at) - Date.parse(right.freshness.expires_at))
    .slice(0, input.max_requirements).map(item => ({
      requirement_id: item.id,
      reason: `Requirement source freshness expired at ${item.freshness.expires_at}.`,
      next_action: 'owner_should_reverify_source'
    }));
  const resourceTargets = resources.resources.filter(item => (
    item.relevance.campaign_ids.includes(campaign.id)
    && (item.access.status === 'refresh_failed'
      || (item.freshness.refresh_after !== null && Date.parse(item.freshness.refresh_after) <= Date.parse(asOf))
      || (input.include_manual_resources && item.freshness.policy === 'manual'))
  )).sort((left, right) => {
    const leftTime = left.freshness.refresh_after ? Date.parse(left.freshness.refresh_after) : Number.MAX_SAFE_INTEGER;
    const rightTime = right.freshness.refresh_after ? Date.parse(right.freshness.refresh_after) : Number.MAX_SAFE_INTEGER;
    return leftTime - rightTime || left.id.localeCompare(right.id);
  }).slice(0, input.max_resources).map(item => ({
    resource_id: item.id,
    reason: item.access.status === 'refresh_failed'
      ? 'The last explicit refresh failed; the last successful inspection remains retained.'
      : item.freshness.policy === 'manual'
        ? 'The owner explicitly included manual-refresh resources.'
        : `The configured refresh date was ${item.freshness.refresh_after}.`,
    next_action: 'owner_may_run_confirmed_resource_refresh'
  }));
  return validateKnowledgeRefreshProposal({
    schema_version: 1,
    id: createStableId('knowledge-refresh'),
    campaign_id: campaign.id,
    as_of: asOf,
    requirement_targets: requirementTargets,
    resource_targets: resourceTargets,
    automatic_actions: []
  });
}
