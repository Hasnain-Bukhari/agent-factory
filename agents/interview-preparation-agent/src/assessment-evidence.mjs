import path from 'node:path';
import { createHash } from 'node:crypto';
import { getAssessment } from './assessments.mjs';
import { addCompetencyEvidenceBatch, readCompetencyProfile } from './competencies.mjs';
import { appendJsonl, createStableId, readJson, readJsonl, updateJson, writeJson } from './storage.mjs';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const ID = Object.freeze({
  proposal: new RegExp(`^evidence-proposal_${UUID}$`), assessment: new RegExp(`^assessment_${UUID}$`),
  evidence: new RegExp(`^evidence_${UUID}$`), finding: new RegExp(`^finding_${UUID}$`),
  competency: new RegExp(`^competency_${UUID}$`), audit: new RegExp(`^audit_${UUID}$`)
});
const CONFIDENCE = new Set(['low', 'medium', 'high']);
const EVIDENCE_TYPES = new Set(['practice_result', 'mock_performance']);
const SOURCE_KINDS = new Set(['practice', 'mock']);

function object(value, label) { if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object.`); return value; }
function exact(value, fields, label) { const actual = Object.keys(value).sort(); const expected = [...fields].sort(); if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) throw new Error(`${label} contains unsupported or missing fields.`); }
function text(value, label, maximum, nullable = false) { if (nullable && value === null) return null; if (typeof value !== 'string') throw new Error(`${label} must be text.`); const normalized = value.trim(); if (!normalized || normalized.length > maximum || /\p{C}/u.test(normalized)) throw new Error(`${label} is invalid.`); return normalized; }
function timestamp(value, label) { if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value) || !Number.isFinite(Date.parse(value))) throw new Error(`${label} must be an ISO date-time.`); return value; }
function eventTime(value = new Date()) { return timestamp(value instanceof Date ? value.toISOString() : value, 'Mutation time'); }
function stable(value, kind, label) { if (typeof value !== 'string' || !ID[kind].test(value)) throw new Error(`${label} is invalid.`); return value; }
function unique(values, label) { if (new Set(values).size !== values.length) throw new Error(`${label} must not contain duplicates.`); }
function same(left, right) { return JSON.stringify(left) === JSON.stringify(right); }
function digest(value) { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }

function validateEvidenceItem(value) {
  object(value, 'Assessment evidence item');
  exact(value, ['id', 'finding_id', 'competency_id', 'evidence_type', 'statement', 'source', 'confidence', 'uncertainty', 'observed_at', 'expires_at'], 'Assessment evidence item');
  stable(value.id, 'evidence', 'Assessment evidence item ID'); stable(value.finding_id, 'finding', 'Assessment evidence finding ID'); stable(value.competency_id, 'competency', 'Assessment evidence competency ID');
  if (!EVIDENCE_TYPES.has(value.evidence_type)) throw new Error('Assessment evidence type is invalid.');
  text(value.statement, 'Assessment evidence statement', 4000); object(value.source, 'Assessment evidence source'); exact(value.source, ['kind', 'label', 'reference_id'], 'Assessment evidence source');
  if (!SOURCE_KINDS.has(value.source.kind)) throw new Error('Assessment evidence source kind is invalid.'); text(value.source.label, 'Assessment evidence source label', 500); stable(value.source.reference_id, 'assessment', 'Assessment evidence source reference ID');
  if (!CONFIDENCE.has(value.confidence)) throw new Error('Assessment evidence confidence is invalid.'); text(value.uncertainty, 'Assessment evidence uncertainty', 2000, true);
  const observedAt = timestamp(value.observed_at, 'Assessment evidence observed_at'); const expiresAt = timestamp(value.expires_at, 'Assessment evidence expires_at');
  if (Date.parse(expiresAt) <= Date.parse(observedAt)) throw new Error('Assessment evidence expiry must follow its observation.');
  if (Date.parse(expiresAt) - Date.parse(observedAt) > 365 * 24 * 60 * 60 * 1000) throw new Error('Assessment evidence expiry must be within 365 days of observation.');
  return structuredClone(value);
}

export function validateAssessmentEvidenceProposal(value) {
  object(value, 'Assessment evidence proposal');
  exact(value, ['schema_version', 'id', 'assessment_id', 'assessment_approved_at', 'assessment_digest', 'evidence_items', 'created_at'], 'Assessment evidence proposal');
  if (value.schema_version !== 1) throw new Error('Unsupported assessment evidence proposal version.'); stable(value.id, 'proposal', 'Assessment evidence proposal ID'); stable(value.assessment_id, 'assessment', 'Assessment evidence proposal assessment ID');
  timestamp(value.assessment_approved_at, 'Assessment evidence assessment_approved_at'); if (typeof value.assessment_digest !== 'string' || !/^[0-9a-f]{64}$/.test(value.assessment_digest)) throw new Error('Assessment evidence digest is invalid.');
  if (!Array.isArray(value.evidence_items) || !value.evidence_items.length || value.evidence_items.length > 100) throw new Error('Assessment evidence items are invalid.'); const items = value.evidence_items.map(validateEvidenceItem);
  unique(items.map(item => item.id), 'Assessment evidence item IDs'); unique(items.map(item => `${item.finding_id}:${item.competency_id}`), 'Assessment evidence finding and competency mappings');
  const createdAt = timestamp(value.created_at, 'Assessment evidence proposal created_at'); if (Date.parse(createdAt) < Date.parse(value.assessment_approved_at)) throw new Error('Assessment evidence proposal cannot precede assessment approval.');
  if (items.some(item => Date.parse(item.expires_at) <= Date.parse(createdAt))) throw new Error('Assessment evidence must remain active when proposed.');
  return { ...structuredClone(value), evidence_items: items };
}

function validateRecord(value) { object(value, 'Assessment evidence record'); exact(value, ['proposal', 'status', 'approved_at'], 'Assessment evidence record'); const proposal = validateAssessmentEvidenceProposal(value.proposal); if (value.status !== 'approved') throw new Error('Assessment evidence record status is invalid.'); const approvedAt = timestamp(value.approved_at, 'Assessment evidence approved_at'); if (Date.parse(approvedAt) < Date.parse(proposal.created_at)) throw new Error('Assessment evidence approval cannot precede its proposal.'); return { proposal, status: 'approved', approved_at: approvedAt }; }
export function validateAssessmentEvidenceRegistry(value) { object(value, 'Assessment evidence registry'); exact(value, ['version', 'records', 'updated_at'], 'Assessment evidence registry'); if (value.version !== 1 || !Array.isArray(value.records)) throw new Error('Unsupported assessment evidence registry version.'); const records = value.records.map(validateRecord); unique(records.map(item => item.proposal.id), 'Assessment evidence proposal IDs'); unique(records.map(item => item.proposal.assessment_id), 'Projected assessment IDs'); timestamp(value.updated_at, 'Assessment evidence registry updated_at'); return { version: 1, records, updated_at: value.updated_at }; }
export const defaultAssessmentEvidenceRegistry = () => ({ version: 1, records: [], updated_at: new Date().toISOString() });
export const assessmentEvidenceRegistryFile = memoryDir => path.join(memoryDir, 'assessment-evidence.json');
export const assessmentEvidenceAuditFile = memoryDir => path.join(memoryDir, 'assessment-evidence-audit.jsonl');
export async function initializeAssessmentEvidenceRegistry(memoryDir) { const file = assessmentEvidenceRegistryFile(memoryDir); const current = await readJson(file, null); if (current === null) await writeJson(file, defaultAssessmentEvidenceRegistry()); else validateAssessmentEvidenceRegistry(current); return file; }
export async function readAssessmentEvidenceRegistry(file) { return validateAssessmentEvidenceRegistry(await readJson(file)); }

function verifyProposal(proposal, assessmentRecord, profile) {
  if (proposal.assessment_approved_at !== assessmentRecord.approved_at || proposal.assessment_digest !== digest(assessmentRecord.proposal)) throw new Error('Approved assessment changed after evidence review.');
  const expectedType = assessmentRecord.proposal.source.type === 'mock' ? 'mock_performance' : 'practice_result'; const expectedKind = assessmentRecord.proposal.source.type === 'mock' ? 'mock' : 'practice';
  const findings = new Map(assessmentRecord.proposal.findings.map(item => [item.id, item])); const competencies = new Set(profile.competencies.map(item => item.id));
  for (const item of proposal.evidence_items) {
    const finding = findings.get(item.finding_id); if (!finding) throw new Error('Assessment evidence references an unknown finding.');
    if (!finding.competency_ids.includes(item.competency_id) || !assessmentRecord.proposal.competency_ids.includes(item.competency_id) || !competencies.has(item.competency_id)) throw new Error('Assessment evidence competency is outside the approved finding.');
    if (item.evidence_type !== expectedType || item.source.kind !== expectedKind || item.source.reference_id !== proposal.assessment_id) throw new Error('Assessment evidence source does not match the approved assessment.');
    if (item.statement !== finding.statement || item.uncertainty !== finding.uncertainty || item.observed_at !== assessmentRecord.proposal.source.completed_at) throw new Error('Assessment evidence content does not match the approved finding.');
  }
}

export async function previewAssessmentEvidence(assessmentFile, competencyFile, input, { at } = {}) {
  object(input, 'Assessment evidence input'); exact(input, ['assessment_id', 'selections'], 'Assessment evidence input'); stable(input.assessment_id, 'assessment', 'Assessment evidence input assessment ID');
  if (!Array.isArray(input.selections) || !input.selections.length || input.selections.length > 100) throw new Error('Assessment evidence selections are invalid.');
  const assessmentRecord = await getAssessment(assessmentFile, input.assessment_id); const profile = await readCompetencyProfile(competencyFile); const findings = new Map(assessmentRecord.proposal.findings.map(item => [item.id, item]));
  const evidenceType = assessmentRecord.proposal.source.type === 'mock' ? 'mock_performance' : 'practice_result'; const sourceKind = assessmentRecord.proposal.source.type === 'mock' ? 'mock' : 'practice';
  const items = input.selections.map((selection, index) => {
    object(selection, `Assessment evidence selection ${index + 1}`); exact(selection, ['finding_id', 'competency_id', 'confidence', 'expires_at'], `Assessment evidence selection ${index + 1}`);
    stable(selection.finding_id, 'finding', 'Assessment evidence selection finding ID'); stable(selection.competency_id, 'competency', 'Assessment evidence selection competency ID'); if (!CONFIDENCE.has(selection.confidence)) throw new Error('Assessment evidence selection confidence is invalid.'); timestamp(selection.expires_at, 'Assessment evidence selection expires_at');
    const finding = findings.get(selection.finding_id); if (!finding) throw new Error('Assessment evidence selection references an unknown finding.');
    return {
      id: createStableId('evidence'), finding_id: selection.finding_id, competency_id: selection.competency_id,
      evidence_type: evidenceType, statement: finding.statement,
      source: { kind: sourceKind, label: `Approved ${assessmentRecord.proposal.source.type} assessment finding`, reference_id: input.assessment_id },
      confidence: selection.confidence, uncertainty: finding.uncertainty,
      observed_at: assessmentRecord.proposal.source.completed_at, expires_at: selection.expires_at
    };
  });
  const proposal = validateAssessmentEvidenceProposal({
    schema_version: 1, id: createStableId('evidence-proposal'), assessment_id: input.assessment_id,
    assessment_approved_at: assessmentRecord.approved_at, assessment_digest: digest(assessmentRecord.proposal),
    evidence_items: items, created_at: eventTime(at)
  });
  verifyProposal(proposal, assessmentRecord, profile); return proposal;
}

function evidenceBatch(proposal) { return proposal.evidence_items.map(({ finding_id: ignored, ...item }) => item); }

export async function saveAssessmentEvidence(file, assessmentFile, competencyFile, proposalValue, { confirmed = false, at } = {}) {
  if (confirmed !== true) throw new Error('Saving assessment evidence requires explicit owner confirmation.'); const proposal = validateAssessmentEvidenceProposal(proposalValue); const approvedAt = eventTime(at);
  if (Date.parse(approvedAt) < Date.parse(proposal.created_at)) throw new Error('Assessment evidence approval cannot precede its proposal.');
  if (proposal.evidence_items.some(item => Date.parse(item.expires_at) <= Date.parse(approvedAt))) throw new Error('Assessment evidence must remain active when approved.');
  const [assessmentRecord, profile, before] = await Promise.all([getAssessment(assessmentFile, proposal.assessment_id), readCompetencyProfile(competencyFile), readAssessmentEvidenceRegistry(file)]); verifyProposal(proposal, assessmentRecord, profile);
  const existing = before.records.find(item => item.proposal.id === proposal.id || item.proposal.assessment_id === proposal.assessment_id);
  if (existing && !same(existing.proposal, proposal)) throw new Error('The assessment already has a different evidence projection.');
  const batch = await addCompetencyEvidenceBatch(competencyFile, evidenceBatch(proposal), { at: approvedAt });
  if (existing) return { status: 'already_saved', record: existing, evidence: batch.evidence };
  let replay = false;
  const updated = await updateJson(file, defaultAssessmentEvidenceRegistry(), current => {
    const registry = validateAssessmentEvidenceRegistry(current); const concurrent = registry.records.find(item => item.proposal.id === proposal.id || item.proposal.assessment_id === proposal.assessment_id);
    if (concurrent) { if (!same(concurrent.proposal, proposal)) throw new Error('The assessment already has a different evidence projection.'); replay = true; return registry; }
    registry.records.push(validateRecord({ proposal, status: 'approved', approved_at: approvedAt })); registry.updated_at = approvedAt; return validateAssessmentEvidenceRegistry(registry);
  });
  const record = updated.records.find(item => item.proposal.id === proposal.id);
  if (!replay) await appendJsonl(assessmentEvidenceAuditFile(path.dirname(file)), { id: createStableId('audit'), action: 'assessment_evidence.approved', target_type: 'evidence_proposal', target_id: proposal.id, occurred_at: approvedAt, details: { assessment_id: proposal.assessment_id, evidence_ids: proposal.evidence_items.map(item => item.id) } });
  return { status: replay ? 'already_saved' : 'saved', record, evidence: batch.evidence };
}

export async function listAssessmentEvidence(file, { assessmentId } = {}) { if (assessmentId !== undefined) stable(assessmentId, 'assessment', 'Assessment evidence filter assessment ID'); return (await readAssessmentEvidenceRegistry(file)).records.filter(item => assessmentId === undefined || item.proposal.assessment_id === assessmentId).map(item => structuredClone(item)); }
export async function listAssessmentEvidenceAudit(file) { const events = await readJsonl(assessmentEvidenceAuditFile(path.dirname(file))); for (const event of events) { object(event, 'Assessment evidence audit event'); exact(event, ['id', 'action', 'target_type', 'target_id', 'occurred_at', 'details'], 'Assessment evidence audit event'); stable(event.id, 'audit', 'Assessment evidence audit ID'); if (event.action !== 'assessment_evidence.approved' || event.target_type !== 'evidence_proposal') throw new Error('Assessment evidence audit event is invalid.'); stable(event.target_id, 'proposal', 'Assessment evidence audit target ID'); timestamp(event.occurred_at, 'Assessment evidence audit occurred_at'); object(event.details, 'Assessment evidence audit details'); exact(event.details, ['assessment_id', 'evidence_ids'], 'Assessment evidence audit details'); stable(event.details.assessment_id, 'assessment', 'Assessment evidence audit assessment ID'); if (!Array.isArray(event.details.evidence_ids) || !event.details.evidence_ids.length) throw new Error('Assessment evidence audit evidence IDs are invalid.'); event.details.evidence_ids.forEach(id => stable(id, 'evidence', 'Assessment evidence audit evidence ID')); } unique(events.map(item => item.id), 'Assessment evidence audit IDs'); return structuredClone(events); }
