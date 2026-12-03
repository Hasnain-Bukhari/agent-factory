import path from 'node:path';
import {
  appendJsonl,
  createStableId,
  readJson,
  readJsonl,
  updateJson,
  writeJson
} from './storage.mjs';
import { readCompetencyProfile } from './competencies.mjs';
import {
  requirementPacketDigest,
  validateRequirementBindings,
  validateRequirementPacket
} from './requirement-packets.mjs';

const REQUIREMENT_ID = /^requirement_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const CONFLICT_ID = /^conflict_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const AUDIT_ID = /^audit_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const COMPETENCY_ID = /^competency_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const PACKET_ID = /^packet_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const PACKET_REQUIREMENT_ID = /^packet_requirement_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const NORMALIZED_KEY = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SOURCE_KINDS = new Set(['owner', 'job_posting', 'recruiter', 'interviewer', 'public_reference', 'import_packet']);
const NORMALIZATION_METHODS = new Set(['owner_supplied', 'deterministic_exact', 'packet_supplied']);
const CONFIDENCE = new Set(['low', 'medium', 'high']);
const REQUIREMENT_STATUS = new Set(['active', 'corrected', 'removed']);
const CONFLICT_KINDS = new Set(['scope_mismatch', 'wording_tension', 'priority_tension', 'source_disagreement']);
const CONFLICT_STATUS = new Set(['open', 'resolved']);
const AUDIT_ACTIONS = new Set([
  'requirement.added', 'requirement.corrected', 'requirement.removed',
  'conflict.created', 'conflict.resolved', 'requirements.packet_imported'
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

function timestamp(value, label, nullable = false) {
  if (nullable && value === null) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new Error(`${label} must be an ISO date-time.`);
  }
  return value;
}

function eventTime(value = new Date()) {
  const normalized = value instanceof Date ? value.toISOString() : value;
  return timestamp(normalized, 'Mutation time');
}

function stableId(value, pattern, label) {
  if (typeof value !== 'string' || !pattern.test(value)) throw new Error(`${label} is invalid.`);
  return value;
}

function unique(values, label) {
  if (new Set(values).size !== values.length) throw new Error(`${label} must not contain duplicates.`);
}

function validateNormalization(value) {
  object(value, 'Requirement normalization');
  exactKeys(value, ['key', 'method', 'rationale', 'normalized_at'], 'Requirement normalization');
  if (typeof value.key !== 'string' || value.key.length > 160 || !NORMALIZED_KEY.test(value.key)) {
    throw new Error('Requirement normalization key is invalid.');
  }
  if (!NORMALIZATION_METHODS.has(value.method)) throw new Error('Requirement normalization method is invalid.');
  nullableText(value.rationale, 'Requirement normalization rationale', 2000);
  timestamp(value.normalized_at, 'Requirement normalization normalized_at');
}

function validateScope(value) {
  object(value, 'Requirement scope');
  exactKeys(value, ['company', 'role', 'level', 'stage'], 'Requirement scope');
  nullableText(value.company, 'Requirement company', 300);
  text(value.role, 'Requirement role', 300);
  nullableText(value.level, 'Requirement level', 200);
  nullableText(value.stage, 'Requirement stage', 300);
}

function validateSource(value) {
  object(value, 'Requirement source');
  exactKeys(value, ['kind', 'title', 'publisher', 'locator', 'retrieved_at'], 'Requirement source');
  if (!SOURCE_KINDS.has(value.kind)) throw new Error('Requirement source kind is invalid.');
  text(value.title, 'Requirement source title', 500);
  nullableText(value.publisher, 'Requirement source publisher', 300);
  nullableText(value.locator, 'Requirement source locator', 2000);
  timestamp(value.retrieved_at, 'Requirement source retrieved_at', true);
}

function validateFreshness(value) {
  object(value, 'Requirement freshness');
  exactKeys(value, ['observed_at', 'expires_at'], 'Requirement freshness');
  const observed = timestamp(value.observed_at, 'Requirement freshness observed_at');
  const expires = timestamp(value.expires_at, 'Requirement freshness expires_at', true);
  if (expires && Date.parse(expires) < Date.parse(observed)) throw new Error('Requirement freshness expiry cannot precede observation.');
}

export function validateRequirement(value) {
  object(value, 'Requirement');
  exactKeys(value, [
    'id', 'original_text', 'normalization', 'scope', 'source', 'confidence', 'freshness',
    'competency_ids', 'uncertainty', 'status', 'correction', 'created_at', 'updated_at'
  ], 'Requirement');
  stableId(value.id, REQUIREMENT_ID, 'Requirement ID');
  text(value.original_text, 'Requirement original text', 10_000);
  validateNormalization(value.normalization);
  validateScope(value.scope);
  validateSource(value.source);
  if (!CONFIDENCE.has(value.confidence)) throw new Error('Requirement confidence is invalid.');
  validateFreshness(value.freshness);
  if (!Array.isArray(value.competency_ids) || !value.competency_ids.length || value.competency_ids.length > 100) {
    throw new Error('Requirement competency IDs are invalid.');
  }
  value.competency_ids.forEach(id => stableId(id, COMPETENCY_ID, 'Requirement competency ID'));
  unique(value.competency_ids, 'Requirement competency IDs');
  nullableText(value.uncertainty, 'Requirement uncertainty', 2000);
  if (!REQUIREMENT_STATUS.has(value.status)) throw new Error('Requirement status is invalid.');
  if (value.status === 'active' && value.correction !== null) throw new Error('Active requirement cannot contain correction metadata.');
  if (value.status !== 'active' && value.correction === null) throw new Error('Corrected or removed requirement requires correction metadata.');
  if (value.correction !== null) {
    object(value.correction, 'Requirement correction');
    exactKeys(value.correction, ['reason', 'replaced_by_requirement_id', 'changed_at'], 'Requirement correction');
    text(value.correction.reason, 'Requirement correction reason', 2000);
    if (value.correction.replaced_by_requirement_id !== null) {
      stableId(value.correction.replaced_by_requirement_id, REQUIREMENT_ID, 'Replacement requirement ID');
    }
    if (value.status === 'corrected' && value.correction.replaced_by_requirement_id === null) {
      throw new Error('Corrected requirement requires a replacement requirement ID.');
    }
    timestamp(value.correction.changed_at, 'Requirement correction changed_at');
  }
  const created = timestamp(value.created_at, 'Requirement created_at');
  const updated = timestamp(value.updated_at, 'Requirement updated_at');
  if (Date.parse(value.freshness.observed_at) > Date.parse(created)) throw new Error('Requirement cannot be created before its source was observed.');
  if (value.source.retrieved_at && Date.parse(value.source.retrieved_at) > Date.parse(created)) {
    throw new Error('Requirement cannot be created before its source was retrieved.');
  }
  if (Date.parse(value.normalization.normalized_at) > Date.parse(updated)) {
    throw new Error('Requirement normalization cannot postdate the record update.');
  }
  if (Date.parse(updated) < Date.parse(created)) throw new Error('Requirement update cannot precede creation.');
  return structuredClone(value);
}

function validateConflict(value) {
  object(value, 'Requirement conflict');
  exactKeys(value, [
    'id', 'requirement_ids', 'kind', 'summary', 'uncertainty', 'status', 'resolution', 'created_at', 'updated_at'
  ], 'Requirement conflict');
  stableId(value.id, CONFLICT_ID, 'Requirement conflict ID');
  if (!Array.isArray(value.requirement_ids) || value.requirement_ids.length < 2 || value.requirement_ids.length > 100) {
    throw new Error('Requirement conflict IDs are invalid.');
  }
  value.requirement_ids.forEach(id => stableId(id, REQUIREMENT_ID, 'Conflicting requirement ID'));
  unique(value.requirement_ids, 'Conflicting requirement IDs');
  if (!CONFLICT_KINDS.has(value.kind)) throw new Error('Requirement conflict kind is invalid.');
  text(value.summary, 'Requirement conflict summary', 4000);
  nullableText(value.uncertainty, 'Requirement conflict uncertainty', 2000);
  if (!CONFLICT_STATUS.has(value.status)) throw new Error('Requirement conflict status is invalid.');
  if (value.status === 'open' && value.resolution !== null) throw new Error('Open requirement conflict cannot contain a resolution.');
  if (value.status === 'resolved') text(value.resolution, 'Requirement conflict resolution', 4000);
  timestamp(value.created_at, 'Requirement conflict created_at');
  timestamp(value.updated_at, 'Requirement conflict updated_at');
  return structuredClone(value);
}

function validateImportRecord(value) {
  object(value, 'Requirement import record');
  exactKeys(value, [
    'packet', 'bindings', 'digest', 'imported_at', 'local_requirement_ids', 'mapping'
  ], 'Requirement import record');
  const packet = validateRequirementPacket(value.packet);
  const bindings = validateRequirementBindings(value.bindings);
  if (bindings.packet_id !== packet.packet_id) throw new Error('Requirement import binding packet ID does not match.');
  if (typeof value.digest !== 'string' || !/^[0-9a-f]{64}$/.test(value.digest)) throw new Error('Requirement import digest is invalid.');
  if (requirementPacketDigest(packet, bindings) !== value.digest) throw new Error('Requirement import digest does not match its payload.');
  const importedAt = timestamp(value.imported_at, 'Requirement import imported_at');
  if (Date.parse(importedAt) < Date.parse(packet.exported_at)) throw new Error('Requirement import cannot precede packet export.');
  if (!Array.isArray(value.local_requirement_ids) || value.local_requirement_ids.length !== packet.requirements.length) {
    throw new Error('Requirement import local IDs are invalid.');
  }
  value.local_requirement_ids.forEach(id => stableId(id, REQUIREMENT_ID, 'Imported local requirement ID'));
  unique(value.local_requirement_ids, 'Imported local requirement IDs');
  if (!Array.isArray(value.mapping) || value.mapping.length !== packet.requirements.length) {
    throw new Error('Requirement import mapping is invalid.');
  }
  for (const item of value.mapping) {
    object(item, 'Requirement import mapping item');
    exactKeys(item, ['packet_requirement_id', 'local_requirement_id', 'competency_ids'], 'Requirement import mapping item');
    stableId(item.packet_requirement_id, PACKET_REQUIREMENT_ID, 'Mapped packet requirement ID');
    stableId(item.local_requirement_id, REQUIREMENT_ID, 'Mapped local requirement ID');
    if (!Array.isArray(item.competency_ids) || !item.competency_ids.length || item.competency_ids.length > 100) {
      throw new Error('Mapped competency IDs are invalid.');
    }
    item.competency_ids.forEach(id => stableId(id, COMPETENCY_ID, 'Mapped competency ID'));
    unique(item.competency_ids, 'Mapped competency IDs');
  }
  unique(value.mapping.map(item => item.packet_requirement_id), 'Mapped packet requirement IDs');
  unique(value.mapping.map(item => item.local_requirement_id), 'Mapped local requirement IDs');
  const packetIds = new Set(packet.requirements.map(item => item.id));
  const localIds = new Set(value.local_requirement_ids);
  const bindingById = new Map(bindings.bindings.map(item => [item.packet_requirement_id, item.competency_ids]));
  if (bindings.bindings.length !== packet.requirements.length
    || bindings.bindings.some(item => !packetIds.has(item.packet_requirement_id))) {
    throw new Error('Stored requirement bindings do not cover the packet exactly.');
  }
  for (const item of value.mapping) {
    if (!packetIds.has(item.packet_requirement_id)) throw new Error('Requirement import mapping references an unknown packet requirement.');
    if (!localIds.has(item.local_requirement_id)) throw new Error('Requirement import mapping references an unknown local requirement.');
    if (JSON.stringify(item.competency_ids) !== JSON.stringify(bindingById.get(item.packet_requirement_id))) {
      throw new Error('Requirement import mapping does not match its competency binding.');
    }
  }
  return structuredClone(value);
}

export function validateRequirementRegistry(value, knownCompetencyIds) {
  object(value, 'Requirement registry');
  if (value.version === 1) exactKeys(value, ['version', 'requirements', 'conflicts', 'updated_at'], 'Requirement registry');
  else if (value.version === 2) exactKeys(value, ['version', 'requirements', 'conflicts', 'imports', 'updated_at'], 'Requirement registry');
  else throw new Error('Unsupported requirement registry version.');
  if (!Array.isArray(value.requirements) || !Array.isArray(value.conflicts)) throw new Error('Requirement registry collections are invalid.');
  const requirements = value.requirements.map(validateRequirement);
  const conflicts = value.conflicts.map(validateConflict);
  const imports = value.version === 2
    ? (Array.isArray(value.imports) ? value.imports.map(validateImportRecord) : (() => { throw new Error('Requirement imports are invalid.'); })())
    : [];
  unique(requirements.map(item => item.id), 'Requirement IDs');
  unique(conflicts.map(item => item.id), 'Requirement conflict IDs');
  const requirementIds = new Set(requirements.map(item => item.id));
  for (const requirement of requirements) {
    if (requirement.correction?.replaced_by_requirement_id
      && !requirementIds.has(requirement.correction.replaced_by_requirement_id)) {
      throw new Error(`Requirement ${requirement.id} references an unknown replacement.`);
    }
    if (knownCompetencyIds) {
      for (const id of requirement.competency_ids) {
        if (!knownCompetencyIds.has(id)) throw new Error(`Requirement ${requirement.id} references unknown competency ${id}.`);
      }
    }
  }
  for (const conflict of conflicts) {
    for (const id of conflict.requirement_ids) {
      if (!requirementIds.has(id)) throw new Error(`Conflict ${conflict.id} references unknown requirement ${id}.`);
    }
  }
  unique(imports.map(item => item.packet.packet_id), 'Imported packet IDs');
  for (const imported of imports) {
    for (const id of imported.local_requirement_ids) {
      if (!requirementIds.has(id)) throw new Error(`Import ${imported.packet.packet_id} references unknown local requirement ${id}.`);
    }
  }
  timestamp(value.updated_at, 'Requirement registry updated_at');
  return value.version === 1
    ? { version: 1, requirements, conflicts, updated_at: value.updated_at }
    : { version: 2, requirements, conflicts, imports, updated_at: value.updated_at };
}

export function defaultRequirementRegistry() {
  return { version: 2, requirements: [], conflicts: [], imports: [], updated_at: new Date().toISOString() };
}

function migrateRequirementRegistry(value, knownCompetencyIds) {
  const validated = validateRequirementRegistry(value, knownCompetencyIds);
  return validated.version === 1
    ? { version: 2, requirements: validated.requirements, conflicts: validated.conflicts, imports: [], updated_at: validated.updated_at }
    : validated;
}

export function requirementRegistryFile(memoryDir) {
  return path.join(memoryDir, 'requirements.json');
}

export function requirementAuditFile(memoryDir) {
  return path.join(memoryDir, 'requirement-audit.jsonl');
}

function auditFileFor(registryFile) {
  return requirementAuditFile(path.dirname(registryFile));
}

async function knownCompetencies(competencyFile) {
  const profile = await readCompetencyProfile(competencyFile);
  return new Set(profile.competencies.map(item => item.id));
}

export async function initializeRequirementRegistry(memoryDir, competencyFile) {
  const file = requirementRegistryFile(memoryDir);
  const existing = await readJson(file, null);
  if (existing === null) await writeJson(file, defaultRequirementRegistry());
  else {
    const migrated = migrateRequirementRegistry(existing, await knownCompetencies(competencyFile));
    if (existing.version === 1) await writeJson(file, migrated);
  }
  return file;
}

export async function readRequirementRegistry(file, competencyFile) {
  return migrateRequirementRegistry(await readJson(file), await knownCompetencies(competencyFile));
}

function validateRequirementInput(input, normalizedAt) {
  object(input, 'Requirement input');
  exactKeys(input, [
    'original_text', 'normalization', 'scope', 'source', 'confidence', 'freshness', 'competency_ids', 'uncertainty'
  ], 'Requirement input');
  object(input.normalization, 'Requirement input normalization');
  exactKeys(input.normalization, ['key', 'method', 'rationale'], 'Requirement input normalization');
  if (input.source?.kind === 'import_packet' || input.normalization.method === 'packet_supplied') {
    throw new Error('Packet provenance is reserved for validated requirement-packet imports.');
  }
  return {
    ...structuredClone(input),
    normalization: { ...structuredClone(input.normalization), normalized_at: normalizedAt }
  };
}

async function auditMutation(file, action, targetType, targetId, occurredAt, details) {
  await appendJsonl(auditFileFor(file), {
    id: createStableId('audit'),
    action,
    target_type: targetType,
    target_id: targetId,
    occurred_at: occurredAt,
    details: structuredClone(details)
  });
}

async function updateValidatedRegistry(file, competencyFile, update) {
  await readJsonl(auditFileFor(file));
  const ids = await knownCompetencies(competencyFile);
  return updateJson(file, defaultRequirementRegistry(), current => {
    const registry = migrateRequirementRegistry(current, ids);
    return validateRequirementRegistry(update(registry, ids), ids);
  });
}

export async function addRequirement(file, competencyFile, input, { at } = {}) {
  const occurredAt = eventTime(at);
  const requirementId = createStableId('requirement');
  const candidate = validateRequirement({
    id: requirementId,
    ...validateRequirementInput(input, occurredAt),
    status: 'active',
    correction: null,
    created_at: occurredAt,
    updated_at: occurredAt
  });
  const updated = await updateValidatedRegistry(file, competencyFile, registry => {
    registry.requirements.push(candidate);
    registry.updated_at = occurredAt;
    return registry;
  });
  await auditMutation(file, 'requirement.added', 'requirement', requirementId, occurredAt, {
    normalization_key: candidate.normalization.key,
    competency_ids: candidate.competency_ids
  });
  return updated.requirements.find(item => item.id === requirementId);
}

export async function correctRequirement(file, competencyFile, requirementId, replacement, reason, { at } = {}) {
  stableId(requirementId, REQUIREMENT_ID, 'Requirement ID');
  const correctionReason = text(reason, 'Requirement correction reason', 2000);
  const occurredAt = eventTime(at);
  const replacementId = createStableId('requirement');
  let replacementRecord;
  const updated = await updateValidatedRegistry(file, competencyFile, registry => {
    const original = registry.requirements.find(item => item.id === requirementId);
    if (!original) throw new Error(`Unknown requirement: ${requirementId}`);
    if (original.status !== 'active') throw new Error('Only active requirements can be corrected.');
    replacementRecord = validateRequirement({
      id: replacementId,
      ...validateRequirementInput(replacement, occurredAt),
      status: 'active',
      correction: null,
      created_at: occurredAt,
      updated_at: occurredAt
    });
    original.status = 'corrected';
    original.correction = { reason: correctionReason, replaced_by_requirement_id: replacementId, changed_at: occurredAt };
    original.updated_at = occurredAt;
    registry.requirements.push(replacementRecord);
    registry.updated_at = occurredAt;
    return registry;
  });
  await auditMutation(file, 'requirement.corrected', 'requirement', requirementId, occurredAt, {
    replacement_requirement_id: replacementId,
    reason: correctionReason
  });
  return {
    corrected: updated.requirements.find(item => item.id === requirementId),
    replacement: updated.requirements.find(item => item.id === replacementId)
  };
}

export async function removeRequirement(file, competencyFile, requirementId, { reason, confirmed = false, at } = {}) {
  stableId(requirementId, REQUIREMENT_ID, 'Requirement ID');
  if (confirmed !== true) throw new Error('Requirement removal requires explicit confirmation.');
  const removalReason = text(reason, 'Requirement removal reason', 2000);
  const occurredAt = eventTime(at);
  const updated = await updateValidatedRegistry(file, competencyFile, registry => {
    const requirement = registry.requirements.find(item => item.id === requirementId);
    if (!requirement) throw new Error(`Unknown requirement: ${requirementId}`);
    if (requirement.status !== 'active') throw new Error('Only active requirements can be removed.');
    requirement.status = 'removed';
    requirement.correction = { reason: removalReason, replaced_by_requirement_id: null, changed_at: occurredAt };
    requirement.updated_at = occurredAt;
    registry.updated_at = occurredAt;
    return registry;
  });
  await auditMutation(file, 'requirement.removed', 'requirement', requirementId, occurredAt, { reason: removalReason });
  return updated.requirements.find(item => item.id === requirementId);
}

export async function importRequirementPacket(file, competencyFile, packetValue, bindingValue, { at } = {}) {
  const packet = validateRequirementPacket(packetValue);
  const bindings = validateRequirementBindings(bindingValue);
  if (bindings.packet_id !== packet.packet_id) throw new Error('Requirement binding packet ID does not match the selected packet.');
  const packetIds = new Set(packet.requirements.map(item => item.id));
  if (bindings.bindings.length !== packet.requirements.length
    || bindings.bindings.some(item => !packetIds.has(item.packet_requirement_id))) {
    throw new Error('Requirement bindings must cover every packet requirement exactly once.');
  }
  const occurredAt = eventTime(at);
  if (Date.parse(occurredAt) < Date.parse(packet.exported_at)) throw new Error('Requirement import cannot precede packet export.');
  const digest = requirementPacketDigest(packet, bindings);
  const bindingById = new Map(bindings.bindings.map(item => [item.packet_requirement_id, item.competency_ids]));
  const mapping = packet.requirements.map(item => ({
    packet_requirement_id: item.id,
    local_requirement_id: createStableId('requirement'),
    competency_ids: [...bindingById.get(item.id)]
  }));
  let replay = false;
  const updated = await updateValidatedRegistry(file, competencyFile, (registry, knownCompetencyIds) => {
    const existing = registry.imports.find(item => item.packet.packet_id === packet.packet_id);
    if (existing) {
      if (existing.digest !== digest) throw new Error('Packet ID was already imported with different content or bindings.');
      replay = true;
      return registry;
    }
    for (const binding of bindings.bindings) {
      for (const id of binding.competency_ids) {
        if (!knownCompetencyIds.has(id)) throw new Error(`Requirement binding references unknown competency ${id}.`);
      }
    }
    const localByPacketId = new Map(mapping.map(item => [item.packet_requirement_id, item.local_requirement_id]));
    for (const item of packet.requirements) {
      registry.requirements.push(validateRequirement({
        id: localByPacketId.get(item.id),
        original_text: item.original_text,
        normalization: {
          key: item.normalized_key,
          method: 'packet_supplied',
          rationale: `Imported from packet requirement ${item.id}.`,
          normalized_at: occurredAt
        },
        scope: {
          company: packet.company,
          role: packet.role,
          level: packet.level,
          stage: item.stage
        },
        source: {
          kind: 'import_packet',
          title: `Interview requirement packet ${packet.packet_id}`,
          publisher: packet.company,
          locator: `packet:${packet.packet_id}#${item.id}`,
          retrieved_at: occurredAt
        },
        confidence: item.confidence,
        freshness: structuredClone(item.freshness),
        competency_ids: [...bindingById.get(item.id)],
        uncertainty: item.uncertainty,
        status: 'active',
        correction: null,
        created_at: occurredAt,
        updated_at: occurredAt
      }));
    }
    registry.imports.push(validateImportRecord({
      packet,
      bindings,
      digest,
      imported_at: occurredAt,
      local_requirement_ids: mapping.map(item => item.local_requirement_id),
      mapping
    }));
    registry.updated_at = occurredAt;
    return registry;
  });
  const imported = updated.imports.find(item => item.packet.packet_id === packet.packet_id);
  if (!replay) {
    await auditMutation(file, 'requirements.packet_imported', 'packet', packet.packet_id, occurredAt, {
      digest,
      local_requirement_ids: imported.local_requirement_ids
    });
  }
  return {
    status: replay ? 'already_imported' : 'imported',
    import: imported,
    requirements: imported.local_requirement_ids.map(id => updated.requirements.find(item => item.id === id))
  };
}

export async function listRequirementImports(file, competencyFile) {
  const registry = await readRequirementRegistry(file, competencyFile);
  return registry.imports.map(item => structuredClone(item));
}

export async function listRequirements(file, competencyFile, { company, normalizedKey, includeInactive = false } = {}) {
  if (company !== undefined) text(company, 'Requirement company filter', 300);
  if (normalizedKey !== undefined && (typeof normalizedKey !== 'string' || !NORMALIZED_KEY.test(normalizedKey))) {
    throw new Error('Requirement normalization-key filter is invalid.');
  }
  if (typeof includeInactive !== 'boolean') throw new Error('includeInactive must be boolean.');
  const registry = await readRequirementRegistry(file, competencyFile);
  return registry.requirements.filter(item => (
    (includeInactive || item.status === 'active')
    && (company === undefined || item.scope.company === company)
    && (normalizedKey === undefined || item.normalization.key === normalizedKey)
  ));
}

export async function consolidateRequirements(file, competencyFile) {
  const requirements = await listRequirements(file, competencyFile);
  const grouped = new Map();
  for (const requirement of requirements) {
    const competencyIds = [...requirement.competency_ids].sort();
    const groupKey = `${requirement.normalization.key}\u0000${competencyIds.join(':')}`;
    if (!grouped.has(groupKey)) {
      grouped.set(groupKey, { normalizationKey: requirement.normalization.key, competencyIds, items: [] });
    }
    grouped.get(groupKey).items.push(requirement);
  }
  return [...grouped.values()].sort((left, right) => {
    const byKey = left.normalizationKey.localeCompare(right.normalizationKey);
    return byKey || left.competencyIds.join(':').localeCompare(right.competencyIds.join(':'));
  }).map(({ normalizationKey, competencyIds, items }) => {
    items.sort((left, right) => left.id.localeCompare(right.id));
    const companies = [...new Set(items.map(item => item.scope.company).filter(Boolean))].sort();
    return {
      normalization_key: normalizationKey,
      requirement_ids: items.map(item => item.id),
      competency_ids: competencyIds,
      companies,
      includes_general_scope: items.some(item => item.scope.company === null),
      has_overlap: items.length > 1,
      variants: items.map(item => ({
        requirement_id: item.id,
        original_text: item.original_text,
        scope: structuredClone(item.scope),
        source: structuredClone(item.source),
        confidence: item.confidence,
        uncertainty: item.uncertainty
      }))
    };
  });
}

export function isRequirementStale(requirement, at = new Date()) {
  validateRequirement(requirement);
  if (!(at instanceof Date) || !Number.isFinite(at.getTime())) throw new Error('Requirement staleness comparison time is invalid.');
  return requirement.freshness.expires_at !== null
    && Date.parse(requirement.freshness.expires_at) <= at.getTime();
}

export async function createRequirementConflict(file, competencyFile, input, { at } = {}) {
  object(input, 'Requirement conflict input');
  exactKeys(input, ['requirement_ids', 'kind', 'summary', 'uncertainty'], 'Requirement conflict input');
  const occurredAt = eventTime(at);
  const conflictId = createStableId('conflict');
  const conflict = validateConflict({
    id: conflictId,
    ...structuredClone(input),
    status: 'open',
    resolution: null,
    created_at: occurredAt,
    updated_at: occurredAt
  });
  const updated = await updateValidatedRegistry(file, competencyFile, registry => {
    for (const id of conflict.requirement_ids) {
      const requirement = registry.requirements.find(item => item.id === id);
      if (!requirement || requirement.status !== 'active') {
        throw new Error(`Conflict requires active requirement ${id}.`);
      }
    }
    const signature = [...conflict.requirement_ids].sort().join(':');
    const duplicate = registry.conflicts.find(item => item.status === 'open'
      && item.kind === conflict.kind
      && [...item.requirement_ids].sort().join(':') === signature);
    if (duplicate) throw new Error(`Open requirement conflict already exists: ${duplicate.id}`);
    registry.conflicts.push(conflict);
    registry.updated_at = occurredAt;
    return registry;
  });
  await auditMutation(file, 'conflict.created', 'conflict', conflictId, occurredAt, {
    requirement_ids: conflict.requirement_ids,
    kind: conflict.kind
  });
  return updated.conflicts.find(item => item.id === conflictId);
}

export async function resolveRequirementConflict(file, competencyFile, conflictId, resolution, { at } = {}) {
  stableId(conflictId, CONFLICT_ID, 'Requirement conflict ID');
  const resolvedAs = text(resolution, 'Requirement conflict resolution', 4000);
  const occurredAt = eventTime(at);
  const updated = await updateValidatedRegistry(file, competencyFile, registry => {
    const conflict = registry.conflicts.find(item => item.id === conflictId);
    if (!conflict) throw new Error(`Unknown requirement conflict: ${conflictId}`);
    if (conflict.status !== 'open') throw new Error('Only open requirement conflicts can be resolved.');
    conflict.status = 'resolved';
    conflict.resolution = resolvedAs;
    conflict.updated_at = occurredAt;
    registry.updated_at = occurredAt;
    return registry;
  });
  await auditMutation(file, 'conflict.resolved', 'conflict', conflictId, occurredAt, { resolution: resolvedAs });
  return updated.conflicts.find(item => item.id === conflictId);
}

function validateAuditEvent(value) {
  object(value, 'Requirement audit event');
  exactKeys(value, ['id', 'action', 'target_type', 'target_id', 'occurred_at', 'details'], 'Requirement audit event');
  stableId(value.id, AUDIT_ID, 'Requirement audit event ID');
  if (!AUDIT_ACTIONS.has(value.action)) throw new Error('Requirement audit action is invalid.');
  const patterns = { requirement: REQUIREMENT_ID, conflict: CONFLICT_ID, packet: PACKET_ID };
  if (!patterns[value.target_type]) throw new Error('Requirement audit target type is invalid.');
  stableId(value.target_id, patterns[value.target_type], 'Requirement audit target ID');
  timestamp(value.occurred_at, 'Requirement audit occurred_at');
  object(value.details, 'Requirement audit details');
  return structuredClone(value);
}

export async function listRequirementAudit(file) {
  const events = (await readJsonl(auditFileFor(file))).map(validateAuditEvent);
  unique(events.map(event => event.id), 'Requirement audit event IDs');
  return events;
}
