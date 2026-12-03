import { createHash } from 'node:crypto';

const PACKET_ID = /^packet_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const JOB_ID = /^job_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const PACKET_REQUIREMENT_ID = /^packet_requirement_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const COMPETENCY_ID = /^competency_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const NORMALIZED_KEY = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CONFIDENCE = new Set(['low', 'medium', 'high']);
const FORBIDDEN_KEYS = new Set([
  'credentials', 'credential', 'contacts', 'contact', 'cv', 'resume', 'application_history',
  'applications', 'password', 'token', 'secret', 'email', 'phone', 'address'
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

function stableId(value, pattern, label) {
  if (typeof value !== 'string' || !pattern.test(value)) throw new Error(`${label} is invalid.`);
  return value;
}

function unique(values, label) {
  if (new Set(values).size !== values.length) throw new Error(`${label} must not contain duplicates.`);
}

function rejectForbiddenKeys(value, location = 'packet') {
  if (Array.isArray(value)) {
    value.forEach((item, index) => rejectForbiddenKeys(item, `${location}[${index}]`));
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, nested] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(key.toLowerCase())) throw new Error(`Forbidden packet field at ${location}.${key}.`);
    rejectForbiddenKeys(nested, `${location}.${key}`);
  }
}

function stringArray(value, label, maximum, itemMaximum) {
  if (!Array.isArray(value) || value.length > maximum) throw new Error(`${label} are invalid.`);
  const items = value.map((item, index) => text(item, `${label} item ${index + 1}`, itemMaximum));
  unique(items, label);
  return items;
}

function validateCitation(value, exportedAt) {
  object(value, 'Packet citation');
  exactKeys(value, ['title', 'publisher', 'locator', 'retrieved_at'], 'Packet citation');
  text(value.title, 'Packet citation title', 500);
  nullableText(value.publisher, 'Packet citation publisher', 300);
  const locator = text(value.locator, 'Packet citation locator', 2000);
  let url;
  try {
    url = new URL(locator);
  } catch {
    throw new Error('Packet citation locator must be a valid HTTPS URL.');
  }
  if (url.protocol !== 'https:') throw new Error('Packet citation locator must be a valid HTTPS URL.');
  const retrievedAt = timestamp(value.retrieved_at, 'Packet citation retrieved_at');
  if (Date.parse(retrievedAt) > Date.parse(exportedAt)) throw new Error('Packet citation retrieval cannot postdate export.');
}

function validatePacketRequirement(value, stages, exportedAt) {
  object(value, 'Packet requirement');
  exactKeys(value, [
    'id', 'original_text', 'normalized_key', 'stage', 'confidence', 'freshness', 'citations', 'uncertainty'
  ], 'Packet requirement');
  stableId(value.id, PACKET_REQUIREMENT_ID, 'Packet requirement ID');
  text(value.original_text, 'Packet requirement original text', 10_000);
  if (typeof value.normalized_key !== 'string' || value.normalized_key.length > 160 || !NORMALIZED_KEY.test(value.normalized_key)) {
    throw new Error('Packet requirement normalized key is invalid.');
  }
  const stage = nullableText(value.stage, 'Packet requirement stage', 300);
  if (stage !== null && !stages.has(stage)) throw new Error(`Packet requirement stage is not declared: ${stage}`);
  if (!CONFIDENCE.has(value.confidence)) throw new Error('Packet requirement confidence is invalid.');
  object(value.freshness, 'Packet requirement freshness');
  exactKeys(value.freshness, ['observed_at', 'expires_at'], 'Packet requirement freshness');
  const observedAt = timestamp(value.freshness.observed_at, 'Packet requirement observed_at');
  const expiresAt = timestamp(value.freshness.expires_at, 'Packet requirement expires_at', true);
  if (Date.parse(observedAt) > Date.parse(exportedAt)) throw new Error('Packet requirement observation cannot postdate export.');
  if (expiresAt && Date.parse(expiresAt) < Date.parse(observedAt)) throw new Error('Packet requirement expiry cannot precede observation.');
  if (!Array.isArray(value.citations) || !value.citations.length || value.citations.length > 50) {
    throw new Error('Packet requirement citations are invalid.');
  }
  value.citations.forEach(citation => validateCitation(citation, exportedAt));
  nullableText(value.uncertainty, 'Packet requirement uncertainty', 2000);
}

export function validateRequirementPacket(value) {
  rejectForbiddenKeys(value);
  object(value, 'Requirement packet');
  exactKeys(value, [
    'schema_version', 'packet_id', 'exported_at', 'source_job_id', 'company', 'role', 'level',
    'locations', 'interview_stages', 'requirements', 'notes'
  ], 'Requirement packet');
  if (value.schema_version !== 1) throw new Error('Unsupported requirement packet schema version.');
  stableId(value.packet_id, PACKET_ID, 'Requirement packet ID');
  const exportedAt = timestamp(value.exported_at, 'Requirement packet exported_at');
  stableId(value.source_job_id, JOB_ID, 'Requirement packet source job ID');
  text(value.company, 'Requirement packet company', 300);
  text(value.role, 'Requirement packet role', 300);
  nullableText(value.level, 'Requirement packet level', 200);
  stringArray(value.locations, 'Requirement packet locations', 50, 300);
  const interviewStages = stringArray(value.interview_stages, 'Requirement packet interview stages', 50, 300);
  if (!Array.isArray(value.requirements) || !value.requirements.length || value.requirements.length > 500) {
    throw new Error('Requirement packet requirements are invalid.');
  }
  const stages = new Set(interviewStages);
  value.requirements.forEach(item => validatePacketRequirement(item, stages, exportedAt));
  unique(value.requirements.map(item => item.id), 'Packet requirement IDs');
  nullableText(value.notes, 'Requirement packet notes', 10_000);
  return structuredClone(value);
}

export function validateRequirementBindings(value) {
  rejectForbiddenKeys(value, 'bindings');
  object(value, 'Requirement packet bindings');
  exactKeys(value, ['schema_version', 'packet_id', 'bindings'], 'Requirement packet bindings');
  if (value.schema_version !== 1) throw new Error('Unsupported requirement binding schema version.');
  stableId(value.packet_id, PACKET_ID, 'Requirement binding packet ID');
  if (!Array.isArray(value.bindings) || !value.bindings.length || value.bindings.length > 500) {
    throw new Error('Requirement packet bindings are invalid.');
  }
  for (const binding of value.bindings) {
    object(binding, 'Requirement packet binding');
    exactKeys(binding, ['packet_requirement_id', 'competency_ids'], 'Requirement packet binding');
    stableId(binding.packet_requirement_id, PACKET_REQUIREMENT_ID, 'Bound packet requirement ID');
    if (!Array.isArray(binding.competency_ids) || !binding.competency_ids.length || binding.competency_ids.length > 100) {
      throw new Error('Requirement binding competency IDs are invalid.');
    }
    binding.competency_ids.forEach(id => stableId(id, COMPETENCY_ID, 'Requirement binding competency ID'));
    unique(binding.competency_ids, 'Requirement binding competency IDs');
  }
  unique(value.bindings.map(item => item.packet_requirement_id), 'Bound packet requirement IDs');
  return structuredClone(value);
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalize(value[key])]));
}

export function requirementPacketDigest(packet, bindings) {
  const validatedPacket = validateRequirementPacket(packet);
  const validatedBindings = validateRequirementBindings(bindings);
  const canonical = JSON.stringify(canonicalize({ packet: validatedPacket, bindings: validatedBindings }));
  return createHash('sha256').update(canonical).digest('hex');
}
