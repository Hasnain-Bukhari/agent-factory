import path from 'node:path';
import {
  appendJsonl,
  createStableId,
  readJson,
  readJsonl,
  updateJson,
  writeJson
} from './storage.mjs';

export const PREPARATION_MODULES = Object.freeze([
  'coding-and-dsa',
  'system-design',
  'backend-engineering',
  'distributed-systems',
  'cloud-and-platform',
  'ai-and-agentic-engineering',
  'behavioral-and-leadership',
  'languages-and-frameworks'
]);

export const EVIDENCE_TYPES = Object.freeze([
  'prior_experience',
  'self_assessment',
  'completed_study',
  'practice_result',
  'mock_performance',
  'actual_interview_feedback'
]);

const MODULES = new Set(PREPARATION_MODULES);
const TYPES = new Set(EVIDENCE_TYPES);
const LEVELS = new Set(['unassessed', 'evidence_limited', 'developing', 'consistent', 'strong']);
const LEVEL_ORDER = Object.freeze(['unassessed', 'evidence_limited', 'developing', 'consistent', 'strong']);
const IMPROVEMENT_EVIDENCE = new Set(['practice_result', 'mock_performance', 'actual_interview_feedback']);
const CONFIDENCE = new Set(['low', 'medium', 'high']);
const EVIDENCE_STATUS = new Set(['active', 'corrected', 'removed']);
const INSIGHT_STATUS = new Set(['active', 'resolved', 'removed']);
const SOURCE_KINDS = new Set(['owner', 'practice', 'mock', 'interview', 'import']);
const OBSERVED_SOURCE_KIND = Object.freeze({
  practice_result: 'practice',
  mock_performance: 'mock',
  actual_interview_feedback: 'interview'
});
const STABLE_ID = /^(competency|evidence|insight)_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const AUDIT_ID = /^audit_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const AUDIT_ACTIONS = new Set([
  'competency.created', 'competency.updated', 'competency.proficiency_updated',
  'evidence.added', 'evidence.corrected', 'evidence.removed'
]);

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object.`);
  return value;
}

function exactKeys(value, expected, label) {
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) {
    throw new Error(`${label} contains unsupported or missing fields.`);
  }
}

function text(value, label, maximum) {
  if (typeof value !== 'string') throw new Error(`${label} must be text.`);
  const normalized = value.trim();
  if (!normalized || normalized.length > maximum || /\p{C}/u.test(normalized)) throw new Error(`${label} is invalid.`);
  return normalized;
}

function nullableText(value, label, maximum) {
  return value === null ? null : text(value, label, maximum);
}

function canonicalName(value) {
  return value.normalize('NFKC').toLocaleLowerCase('en-US');
}

function timestamp(value, label, nullable = false) {
  if (nullable && value === null) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new Error(`${label} must be an ISO date-time.`);
  }
  return value;
}

function stableId(value, prefix, label) {
  if (typeof value !== 'string' || !STABLE_ID.test(value) || !value.startsWith(`${prefix}_`)) {
    throw new Error(`${label} must be a stable ${prefix} ID.`);
  }
  return value;
}

function unique(values, label) {
  if (new Set(values).size !== values.length) throw new Error(`${label} must not contain duplicates.`);
}

function same(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function optionalAliases(value) {
  if (!Array.isArray(value) || value.length > 20) throw new Error('Competency aliases are invalid.');
  const aliases = value.map((alias, index) => text(alias, `Competency alias ${index + 1}`, 200));
  unique(aliases, 'Competency aliases');
  return aliases;
}

function eventTime(value = new Date()) {
  const normalized = value instanceof Date ? value.toISOString() : value;
  timestamp(normalized, 'Mutation time');
  return normalized;
}

function auditFileFor(profileFile) {
  return path.join(path.dirname(profileFile), 'competency-audit.jsonl');
}

async function auditMutation(profileFile, action, targetType, targetId, occurredAt, details) {
  const event = {
    id: createStableId('audit'),
    action,
    target_type: targetType,
    target_id: targetId,
    occurred_at: occurredAt,
    details: structuredClone(details)
  };
  await appendJsonl(auditFileFor(profileFile), event);
  return event;
}

function findCompetency(profile, competencyId) {
  stableId(competencyId, 'competency', 'Competency ID');
  const competency = profile.competencies.find(item => item.id === competencyId);
  if (!competency) throw new Error(`Unknown competency: ${competencyId}`);
  return competency;
}

function findEvidence(profile, evidenceId) {
  stableId(evidenceId, 'evidence', 'Evidence ID');
  const evidence = profile.evidence.find(item => item.id === evidenceId);
  if (!evidence) throw new Error(`Unknown evidence: ${evidenceId}`);
  return evidence;
}

function validateAuditEvent(value) {
  object(value, 'Competency audit event');
  exactKeys(value, ['id', 'action', 'target_type', 'target_id', 'occurred_at', 'details'], 'Competency audit event');
  if (typeof value.id !== 'string' || !AUDIT_ID.test(value.id)) throw new Error('Competency audit event ID is invalid.');
  if (!AUDIT_ACTIONS.has(value.action)) throw new Error('Competency audit action is invalid.');
  if (!['competency', 'evidence'].includes(value.target_type)) throw new Error('Competency audit target type is invalid.');
  stableId(value.target_id, value.target_type, 'Competency audit target ID');
  timestamp(value.occurred_at, 'Competency audit occurred_at');
  object(value.details, 'Competency audit details');
  return structuredClone(value);
}

function replaceLinkedEvidence(competency, oldId, newId = null) {
  const replace = ids => ids.flatMap(id => id === oldId ? (newId ? [newId] : []) : [id]);
  competency.proficiency.basis_evidence_ids = replace(competency.proficiency.basis_evidence_ids);
  for (const field of ['strengths', 'gaps', 'recurring_mistakes']) {
    for (const insight of competency[field]) insight.evidence_ids = replace(insight.evidence_ids);
    competency[field] = competency[field].filter(insight => insight.evidence_ids.length > 0);
  }
}

function resetUnsupportedProficiency(competency, at) {
  if (competency.proficiency.basis_evidence_ids.length) return;
  competency.proficiency = {
    level: 'unassessed',
    basis_evidence_ids: [],
    uncertainty: 'Supporting evidence was removed; reassessment is required.',
    assessed_at: null,
    expires_at: null
  };
  competency.last_assessed_at = null;
  competency.updated_at = at;
}

function reconcileProficiencyAfterEvidenceChange(profile, competency, at) {
  if (competency.proficiency.level === 'unassessed') return;
  const evidenceById = new Map(profile.evidence.map(item => [item.id, item]));
  const stillSupported = competency.proficiency.basis_evidence_ids.some(id => {
    const evidence = evidenceById.get(id);
    return evidence
      && evidence.status === 'active'
      && IMPROVEMENT_EVIDENCE.has(evidence.evidence_type)
      && Date.parse(evidence.observed_at) <= Date.parse(at)
      && !isEvidenceStale(evidence, new Date(at));
  });
  if (!stillSupported) {
    competency.proficiency.basis_evidence_ids = [];
    resetUnsupportedProficiency(competency, at);
  }
}

function validateInsight(value, label) {
  object(value, label);
  exactKeys(value, ['id', 'statement', 'evidence_ids', 'status', 'updated_at'], label);
  stableId(value.id, 'insight', `${label} ID`);
  text(value.statement, `${label} statement`, 2000);
  if (!Array.isArray(value.evidence_ids) || !value.evidence_ids.length || value.evidence_ids.length > 100) throw new Error(`${label} evidence IDs are invalid.`);
  value.evidence_ids.forEach((id, index) => stableId(id, 'evidence', `${label} evidence ID ${index + 1}`));
  unique(value.evidence_ids, `${label} evidence IDs`);
  if (!INSIGHT_STATUS.has(value.status)) throw new Error(`${label} status is invalid.`);
  timestamp(value.updated_at, `${label} updated_at`);
}

export function validateCompetencyEvidence(value) {
  object(value, 'Evidence');
  exactKeys(value, [
    'id', 'competency_id', 'evidence_type', 'statement', 'source', 'confidence', 'uncertainty',
    'observed_at', 'expires_at', 'recorded_at', 'status', 'correction'
  ], 'Evidence');
  stableId(value.id, 'evidence', 'Evidence ID');
  stableId(value.competency_id, 'competency', 'Evidence competency ID');
  if (!TYPES.has(value.evidence_type)) throw new Error('Evidence type is invalid.');
  text(value.statement, 'Evidence statement', 4000);
  object(value.source, 'Evidence source');
  exactKeys(value.source, ['kind', 'label', 'reference_id'], 'Evidence source');
  if (!SOURCE_KINDS.has(value.source.kind)) throw new Error('Evidence source kind is invalid.');
  text(value.source.label, 'Evidence source label', 500);
  if (value.source.reference_id !== null) text(value.source.reference_id, 'Evidence source reference ID', 256);
  const observedSourceKind = OBSERVED_SOURCE_KIND[value.evidence_type];
  if (observedSourceKind && value.source.kind !== observedSourceKind) throw new Error(`${value.evidence_type} evidence requires a ${observedSourceKind} source.`);
  if (observedSourceKind && value.source.reference_id === null) throw new Error('Observed performance evidence requires a source reference ID.');
  if (!CONFIDENCE.has(value.confidence)) throw new Error('Evidence confidence is invalid.');
  nullableText(value.uncertainty, 'Evidence uncertainty', 2000);
  const observed = timestamp(value.observed_at, 'Evidence observed_at');
  const expires = timestamp(value.expires_at, 'Evidence expires_at', true);
  const recorded = timestamp(value.recorded_at, 'Evidence recorded_at');
  if (expires && Date.parse(expires) < Date.parse(observed)) throw new Error('Evidence expiry cannot precede observation.');
  if (Date.parse(recorded) < Date.parse(observed)) throw new Error('Evidence cannot be recorded before it is observed.');
  if (!EVIDENCE_STATUS.has(value.status)) throw new Error('Evidence status is invalid.');
  if (value.status === 'active' && value.correction !== null) throw new Error('Active evidence cannot contain correction metadata.');
  if (value.status !== 'active' && value.correction === null) throw new Error('Corrected or removed evidence requires correction metadata.');
  if (value.correction !== null) {
    object(value.correction, 'Evidence correction');
    exactKeys(value.correction, ['reason', 'replaced_by_evidence_id', 'changed_at'], 'Evidence correction');
    text(value.correction.reason, 'Evidence correction reason', 2000);
    if (value.correction.replaced_by_evidence_id !== null) stableId(value.correction.replaced_by_evidence_id, 'evidence', 'Replacement evidence ID');
    if (value.status === 'corrected' && value.correction.replaced_by_evidence_id === null) throw new Error('Corrected evidence requires a replacement evidence ID.');
    timestamp(value.correction.changed_at, 'Evidence correction changed_at');
  }
  return structuredClone(value);
}

function validateCompetency(value) {
  object(value, 'Competency');
  exactKeys(value, [
    'id', 'module', 'name', 'aliases', 'proficiency', 'strengths', 'gaps', 'recurring_mistakes',
    'last_assessed_at', 'created_at', 'updated_at'
  ], 'Competency');
  stableId(value.id, 'competency', 'Competency ID');
  if (!MODULES.has(value.module)) throw new Error('Competency module is invalid.');
  text(value.name, 'Competency name', 200);
  if (!Array.isArray(value.aliases) || value.aliases.length > 20) throw new Error('Competency aliases are invalid.');
  value.aliases.forEach((alias, index) => text(alias, `Competency alias ${index + 1}`, 200));
  unique(value.aliases, 'Competency aliases');
  object(value.proficiency, 'Competency proficiency');
  exactKeys(value.proficiency, ['level', 'basis_evidence_ids', 'uncertainty', 'assessed_at', 'expires_at'], 'Competency proficiency');
  if (!LEVELS.has(value.proficiency.level)) throw new Error('Competency proficiency level is invalid.');
  if (!Array.isArray(value.proficiency.basis_evidence_ids) || value.proficiency.basis_evidence_ids.length > 100) throw new Error('Competency proficiency evidence IDs are invalid.');
  value.proficiency.basis_evidence_ids.forEach((id, index) => stableId(id, 'evidence', `Proficiency evidence ID ${index + 1}`));
  unique(value.proficiency.basis_evidence_ids, 'Proficiency evidence IDs');
  nullableText(value.proficiency.uncertainty, 'Competency proficiency uncertainty', 2000);
  timestamp(value.proficiency.assessed_at, 'Competency proficiency assessed_at', true);
  timestamp(value.proficiency.expires_at, 'Competency proficiency expires_at', true);
  if (value.proficiency.level === 'unassessed' && value.proficiency.basis_evidence_ids.length) throw new Error('Unassessed proficiency cannot cite evidence.');
  if (value.proficiency.level !== 'unassessed' && !value.proficiency.basis_evidence_ids.length) throw new Error('Assessed proficiency requires supporting evidence.');
  if (value.proficiency.level === 'unassessed' && value.proficiency.expires_at !== null) throw new Error('Unassessed proficiency cannot have an expiry.');
  if (value.proficiency.level !== 'unassessed' && value.proficiency.expires_at === null) throw new Error('Assessed proficiency requires an expiry.');
  for (const field of ['strengths', 'gaps', 'recurring_mistakes']) {
    if (!Array.isArray(value[field]) || value[field].length > 100) throw new Error(`Competency ${field} are invalid.`);
    value[field].forEach((insight, index) => validateInsight(insight, `Competency ${field} item ${index + 1}`));
  }
  timestamp(value.last_assessed_at, 'Competency last_assessed_at', true);
  timestamp(value.created_at, 'Competency created_at');
  timestamp(value.updated_at, 'Competency updated_at');
  return structuredClone(value);
}

export function validateCompetencyProfile(value) {
  object(value, 'Competency profile');
  exactKeys(value, ['version', 'competencies', 'evidence', 'updated_at'], 'Competency profile');
  if (value.version !== 1) throw new Error('Unsupported competency profile version.');
  if (!Array.isArray(value.competencies) || !Array.isArray(value.evidence)) throw new Error('Competency profile collections are invalid.');
  const competencies = value.competencies.map(validateCompetency);
  const evidence = value.evidence.map(validateCompetencyEvidence);
  unique(competencies.map(item => item.id), 'Competency IDs');
  unique(evidence.map(item => item.id), 'Evidence IDs');
  const competencyIds = new Set(competencies.map(item => item.id));
  const evidenceById = new Map(evidence.map(item => [item.id, item]));
  for (const item of evidence) {
    if (!competencyIds.has(item.competency_id)) throw new Error(`Evidence ${item.id} references an unknown competency.`);
    if (item.correction?.replaced_by_evidence_id && !evidenceById.has(item.correction.replaced_by_evidence_id)) {
      throw new Error(`Evidence ${item.id} references an unknown replacement.`);
    }
  }
  for (const competency of competencies) {
    const linked = [
      ...competency.proficiency.basis_evidence_ids,
      ...competency.strengths.flatMap(item => item.evidence_ids),
      ...competency.gaps.flatMap(item => item.evidence_ids),
      ...competency.recurring_mistakes.flatMap(item => item.evidence_ids)
    ];
    for (const id of linked) {
      const item = evidenceById.get(id);
      if (!item || item.competency_id !== competency.id) throw new Error(`Competency ${competency.id} references unrelated or missing evidence ${id}.`);
    }
    for (const id of competency.proficiency.basis_evidence_ids) {
      if (evidenceById.get(id).status !== 'active') throw new Error(`Competency ${competency.id} cites inactive proficiency evidence ${id}.`);
      if (competency.proficiency.expires_at && evidenceById.get(id).expires_at && Date.parse(competency.proficiency.expires_at) > Date.parse(evidenceById.get(id).expires_at)) throw new Error(`Competency ${competency.id} proficiency outlives supporting evidence ${id}.`);
    }
    if (competency.proficiency.assessed_at && competency.proficiency.expires_at && Date.parse(competency.proficiency.expires_at) <= Date.parse(competency.proficiency.assessed_at)) throw new Error(`Competency ${competency.id} proficiency expiry must follow assessment.`);
  }
  timestamp(value.updated_at, 'Competency profile updated_at');
  return { version: 1, competencies, evidence, updated_at: value.updated_at };
}

export function defaultCompetencyProfile() {
  return {
    version: 1,
    competencies: [],
    evidence: [],
    updated_at: new Date().toISOString()
  };
}

export function competencyProfileFile(memoryDir) {
  return path.join(memoryDir, 'competency-profile.json');
}

export function competencyAuditFile(memoryDir) {
  return path.join(memoryDir, 'competency-audit.jsonl');
}

export async function initializeCompetencyProfile(memoryDir) {
  const file = competencyProfileFile(memoryDir);
  const existing = await readJson(file, null);
  if (existing === null) await writeJson(file, defaultCompetencyProfile());
  else validateCompetencyProfile(existing);
  return file;
}

export async function readCompetencyProfile(file) {
  return validateCompetencyProfile(await readJson(file));
}

export async function listCompetencies(file, { module } = {}) {
  if (module !== undefined && !MODULES.has(module)) throw new Error('Competency module filter is invalid.');
  const profile = await readCompetencyProfile(file);
  return profile.competencies.filter(item => module === undefined || item.module === module);
}

export async function listCompetencyEvidence(file, { competencyId, evidenceType, includeInactive = false } = {}) {
  if (competencyId !== undefined) stableId(competencyId, 'competency', 'Competency filter ID');
  if (evidenceType !== undefined && !TYPES.has(evidenceType)) throw new Error('Evidence type filter is invalid.');
  if (typeof includeInactive !== 'boolean') throw new Error('includeInactive must be boolean.');
  const profile = await readCompetencyProfile(file);
  return profile.evidence.filter(item => (
    (competencyId === undefined || item.competency_id === competencyId)
    && (evidenceType === undefined || item.evidence_type === evidenceType)
    && (includeInactive || item.status === 'active')
  ));
}

export async function listCompetencyAudit(file) {
  const events = await readJsonl(auditFileFor(file));
  const validated = events.map(validateAuditEvent);
  unique(validated.map(event => event.id), 'Competency audit event IDs');
  return validated;
}

export async function createCompetency(file, input, { at } = {}) {
  object(input, 'Competency input');
  exactKeys(input, ['module', 'name', 'aliases'], 'Competency input');
  if (!MODULES.has(input.module)) throw new Error('Competency module is invalid.');
  const name = text(input.name, 'Competency name', 200);
  const aliases = optionalAliases(input.aliases);
  const occurredAt = eventTime(at);
  const competencyId = createStableId('competency');
  const updated = await updateJson(file, defaultCompetencyProfile(), current => {
    const profile = validateCompetencyProfile(current);
    const duplicate = profile.competencies.find(item => (
      item.module === input.module && canonicalName(item.name) === canonicalName(name)
    ));
    if (duplicate) throw new Error(`Competency already exists: ${duplicate.id}`);
    profile.competencies.push({
      id: competencyId,
      module: input.module,
      name,
      aliases,
      proficiency: { level: 'unassessed', basis_evidence_ids: [], uncertainty: null, assessed_at: null, expires_at: null },
      strengths: [],
      gaps: [],
      recurring_mistakes: [],
      last_assessed_at: null,
      created_at: occurredAt,
      updated_at: occurredAt
    });
    profile.updated_at = occurredAt;
    return validateCompetencyProfile(profile);
  });
  await auditMutation(file, 'competency.created', 'competency', competencyId, occurredAt, { module: input.module, name });
  return updated.competencies.find(item => item.id === competencyId);
}

export async function updateCompetency(file, competencyId, patch, { at } = {}) {
  object(patch, 'Competency update');
  const supported = ['module', 'name', 'aliases'];
  if (!Object.keys(patch).length || Object.keys(patch).some(key => !supported.includes(key))) {
    throw new Error('Competency update contains unsupported or missing fields.');
  }
  const occurredAt = eventTime(at);
  let changedFields;
  const updated = await updateJson(file, defaultCompetencyProfile(), current => {
    const profile = validateCompetencyProfile(current);
    const competency = findCompetency(profile, competencyId);
    changedFields = [];
    if (patch.module !== undefined) {
      if (!MODULES.has(patch.module)) throw new Error('Competency module is invalid.');
      competency.module = patch.module;
      changedFields.push('module');
    }
    if (patch.name !== undefined) {
      competency.name = text(patch.name, 'Competency name', 200);
      changedFields.push('name');
    }
    if (patch.aliases !== undefined) {
      competency.aliases = optionalAliases(patch.aliases);
      changedFields.push('aliases');
    }
    const duplicate = profile.competencies.find(item => item.id !== competencyId
      && item.module === competency.module
      && canonicalName(item.name) === canonicalName(competency.name));
    if (duplicate) throw new Error(`Competency already exists: ${duplicate.id}`);
    competency.updated_at = occurredAt;
    profile.updated_at = occurredAt;
    return validateCompetencyProfile(profile);
  });
  await auditMutation(file, 'competency.updated', 'competency', competencyId, occurredAt, { changed_fields: changedFields });
  return updated.competencies.find(item => item.id === competencyId);
}

export async function addCompetencyEvidence(file, input, { at } = {}) {
  object(input, 'Evidence input');
  exactKeys(input, [
    'competency_id', 'evidence_type', 'statement', 'source', 'confidence', 'uncertainty', 'observed_at', 'expires_at'
  ], 'Evidence input');
  const occurredAt = eventTime(at);
  const evidenceId = createStableId('evidence');
  const candidate = validateCompetencyEvidence({
    id: evidenceId,
    ...structuredClone(input),
    recorded_at: occurredAt,
    status: 'active',
    correction: null
  });
  const updated = await updateJson(file, defaultCompetencyProfile(), current => {
    const profile = validateCompetencyProfile(current);
    findCompetency(profile, candidate.competency_id);
    profile.evidence.push(candidate);
    profile.updated_at = occurredAt;
    return validateCompetencyProfile(profile);
  });
  await auditMutation(file, 'evidence.added', 'evidence', evidenceId, occurredAt, {
    competency_id: candidate.competency_id,
    evidence_type: candidate.evidence_type
  });
  return updated.evidence.find(item => item.id === evidenceId);
}

function evidenceInputFromRecord(value) {
  return {
    id: value.id,
    competency_id: value.competency_id,
    evidence_type: value.evidence_type,
    statement: value.statement,
    source: structuredClone(value.source),
    confidence: value.confidence,
    uncertainty: value.uncertainty,
    observed_at: value.observed_at,
    expires_at: value.expires_at
  };
}

export async function addCompetencyEvidenceBatch(file, inputs, { at } = {}) {
  if (!Array.isArray(inputs) || !inputs.length || inputs.length > 100) throw new Error('Evidence batch is invalid.');
  const occurredAt = eventTime(at);
  const descriptors = inputs.map((input, index) => {
    object(input, `Evidence batch item ${index + 1}`);
    exactKeys(input, ['id', 'competency_id', 'evidence_type', 'statement', 'source', 'confidence', 'uncertainty', 'observed_at', 'expires_at'], `Evidence batch item ${index + 1}`);
    return evidenceInputFromRecord(validateCompetencyEvidence({ ...structuredClone(input), recorded_at: occurredAt, status: 'active', correction: null }));
  });
  unique(descriptors.map(item => item.id), 'Evidence batch IDs');
  let addedIds = [];
  const updated = await updateJson(file, defaultCompetencyProfile(), current => {
    const profile = validateCompetencyProfile(current);
    addedIds = [];
    for (const descriptor of descriptors) {
      findCompetency(profile, descriptor.competency_id);
      const existing = profile.evidence.find(item => item.id === descriptor.id);
      if (existing) {
        if (!same(evidenceInputFromRecord(existing), descriptor)) throw new Error(`Evidence ID already exists with different content: ${descriptor.id}`);
        continue;
      }
      profile.evidence.push(validateCompetencyEvidence({ ...structuredClone(descriptor), recorded_at: occurredAt, status: 'active', correction: null }));
      addedIds.push(descriptor.id);
    }
    if (addedIds.length) profile.updated_at = occurredAt;
    return validateCompetencyProfile(profile);
  });
  for (const evidenceId of addedIds) {
    const evidence = updated.evidence.find(item => item.id === evidenceId);
    await auditMutation(file, 'evidence.added', 'evidence', evidenceId, occurredAt, {
      competency_id: evidence.competency_id,
      evidence_type: evidence.evidence_type
    });
  }
  return {
    status: addedIds.length ? 'added' : 'already_added',
    evidence: descriptors.map(item => updated.evidence.find(evidence => evidence.id === item.id))
  };
}

export async function correctCompetencyEvidence(file, evidenceId, replacement, reason, { at } = {}) {
  object(replacement, 'Replacement evidence');
  const correctionReason = text(reason, 'Evidence correction reason', 2000);
  const occurredAt = eventTime(at);
  const replacementId = createStableId('evidence');
  let replacementEvidence;
  const updated = await updateJson(file, defaultCompetencyProfile(), current => {
    const profile = validateCompetencyProfile(current);
    const original = findEvidence(profile, evidenceId);
    if (original.status !== 'active') throw new Error('Only active evidence can be corrected.');
    exactKeys(replacement, [
      'evidence_type', 'statement', 'source', 'confidence', 'uncertainty', 'observed_at', 'expires_at'
    ], 'Replacement evidence');
    replacementEvidence = validateCompetencyEvidence({
      id: replacementId,
      competency_id: original.competency_id,
      ...structuredClone(replacement),
      recorded_at: occurredAt,
      status: 'active',
      correction: null
    });
    original.status = 'corrected';
    original.correction = { reason: correctionReason, replaced_by_evidence_id: replacementId, changed_at: occurredAt };
    profile.evidence.push(replacementEvidence);
    const competency = findCompetency(profile, original.competency_id);
    replaceLinkedEvidence(competency, evidenceId, replacementId);
    reconcileProficiencyAfterEvidenceChange(profile, competency, occurredAt);
    competency.updated_at = occurredAt;
    profile.updated_at = occurredAt;
    return validateCompetencyProfile(profile);
  });
  await auditMutation(file, 'evidence.corrected', 'evidence', evidenceId, occurredAt, {
    replacement_evidence_id: replacementId,
    reason: correctionReason
  });
  return {
    corrected: updated.evidence.find(item => item.id === evidenceId),
    replacement: updated.evidence.find(item => item.id === replacementId)
  };
}

export async function removeCompetencyEvidence(file, evidenceId, { reason, confirmed = false, at } = {}) {
  if (confirmed !== true) throw new Error('Evidence removal requires explicit confirmation.');
  const removalReason = text(reason, 'Evidence removal reason', 2000);
  const occurredAt = eventTime(at);
  const updated = await updateJson(file, defaultCompetencyProfile(), current => {
    const profile = validateCompetencyProfile(current);
    const evidence = findEvidence(profile, evidenceId);
    if (evidence.status !== 'active') throw new Error('Only active evidence can be removed.');
    evidence.status = 'removed';
    evidence.correction = { reason: removalReason, replaced_by_evidence_id: null, changed_at: occurredAt };
    const competency = findCompetency(profile, evidence.competency_id);
    replaceLinkedEvidence(competency, evidenceId);
    reconcileProficiencyAfterEvidenceChange(profile, competency, occurredAt);
    competency.updated_at = occurredAt;
    profile.updated_at = occurredAt;
    return validateCompetencyProfile(profile);
  });
  await auditMutation(file, 'evidence.removed', 'evidence', evidenceId, occurredAt, { reason: removalReason });
  return updated.evidence.find(item => item.id === evidenceId);
}

export async function updateCompetencyProficiency(file, competencyId, input, { confirmed = false, at } = {}) {
  if (confirmed !== true) throw new Error('Proficiency updates require explicit owner confirmation.');
  object(input, 'Proficiency update');
  exactKeys(input, ['level', 'basis_evidence_ids', 'uncertainty', 'expires_at'], 'Proficiency update');
  if (!LEVELS.has(input.level)) throw new Error('Competency proficiency level is invalid.');
  if (!Array.isArray(input.basis_evidence_ids) || input.basis_evidence_ids.length > 100) {
    throw new Error('Competency proficiency evidence IDs are invalid.');
  }
  input.basis_evidence_ids.forEach((id, index) => stableId(id, 'evidence', `Proficiency evidence ID ${index + 1}`));
  unique(input.basis_evidence_ids, 'Proficiency evidence IDs');
  const uncertainty = nullableText(input.uncertainty, 'Competency proficiency uncertainty', 2000);
  const expiresAt = timestamp(input.expires_at, 'Competency proficiency expires_at', true);
  const occurredAt = eventTime(at);
  let previousLevel;
  const updated = await updateJson(file, defaultCompetencyProfile(), current => {
    const profile = validateCompetencyProfile(current);
    const competency = findCompetency(profile, competencyId);
    previousLevel = competency.proficiency.level;
    if (input.level === 'unassessed' && input.basis_evidence_ids.length) {
      throw new Error('Unassessed proficiency cannot cite evidence.');
    }
    if (input.level !== 'unassessed' && !input.basis_evidence_ids.length) {
      throw new Error('Assessed proficiency requires supporting evidence.');
    }
    if (input.level === 'unassessed' && expiresAt !== null) throw new Error('Unassessed proficiency cannot have an expiry.');
    if (input.level !== 'unassessed' && (expiresAt === null || Date.parse(expiresAt) <= Date.parse(occurredAt))) throw new Error('Assessed proficiency requires a future expiry.');
    const basis = input.basis_evidence_ids.map(id => findEvidence(profile, id));
    for (const evidence of basis) {
      if (evidence.competency_id !== competencyId) throw new Error(`Evidence ${evidence.id} belongs to another competency.`);
      if (evidence.status !== 'active') throw new Error(`Evidence ${evidence.id} is not active.`);
      if (isEvidenceStale(evidence, new Date(occurredAt))) throw new Error(`Evidence ${evidence.id} is stale.`);
      if (expiresAt && evidence.expires_at && Date.parse(expiresAt) > Date.parse(evidence.expires_at)) throw new Error('Proficiency expiry cannot exceed its supporting evidence expiry.');
    }
    const improving = LEVEL_ORDER.indexOf(input.level) > LEVEL_ORDER.indexOf(previousLevel);
    if (improving) {
      const previousAssessment = competency.last_assessed_at ? Date.parse(competency.last_assessed_at) : -Infinity;
      const qualifying = basis.some(evidence => IMPROVEMENT_EVIDENCE.has(evidence.evidence_type)
        && evidence.confidence !== 'low'
        && evidence.source.reference_id !== null
        && Date.parse(evidence.observed_at) > previousAssessment
        && Date.parse(evidence.observed_at) <= Date.parse(occurredAt));
      if (!qualifying) {
        throw new Error('Validated improvement requires new observed practice, mock, or actual-interview evidence.');
      }
    }
    competency.proficiency = {
      level: input.level,
      basis_evidence_ids: [...input.basis_evidence_ids],
      uncertainty,
      assessed_at: input.level === 'unassessed' ? null : occurredAt,
      expires_at: input.level === 'unassessed' ? null : expiresAt
    };
    competency.last_assessed_at = input.level === 'unassessed' ? null : occurredAt;
    competency.updated_at = occurredAt;
    profile.updated_at = occurredAt;
    return validateCompetencyProfile(profile);
  });
  await auditMutation(file, 'competency.proficiency_updated', 'competency', competencyId, occurredAt, {
    previous_level: previousLevel,
    level: input.level,
    basis_evidence_ids: [...input.basis_evidence_ids]
  });
  return updated.competencies.find(item => item.id === competencyId);
}

export function isEvidenceStale(evidence, at = new Date()) {
  validateCompetencyEvidence(evidence);
  if (!(at instanceof Date) || !Number.isFinite(at.getTime())) throw new Error('Staleness comparison time is invalid.');
  return evidence.expires_at !== null && Date.parse(evidence.expires_at) <= at.getTime();
}
