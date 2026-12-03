import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createCompetency,
  initializeCompetencyProfile
} from '../src/competencies.mjs';
import {
  addRequirement,
  importRequirementPacket,
  initializeRequirementRegistry,
  listRequirementAudit,
  listRequirementImports,
  readRequirementRegistry,
  requirementRegistryFile
} from '../src/requirements.mjs';
import {
  requirementPacketDigest,
  validateRequirementBindings,
  validateRequirementPacket
} from '../src/requirement-packets.mjs';
import { writeJson } from '../src/storage.mjs';

const packetId = 'packet_123e4567-e89b-42d3-a456-426614174100';
const jobId = 'job_123e4567-e89b-42d3-a456-426614174101';
const firstPacketRequirementId = 'packet_requirement_123e4567-e89b-42d3-a456-426614174102';
const secondPacketRequirementId = 'packet_requirement_123e4567-e89b-42d3-a456-426614174103';

async function fixture(t) {
  const memoryDir = await mkdtemp(path.join(os.tmpdir(), 'interview-preparation-packets-'));
  t.after(() => rm(memoryDir, { recursive: true, force: true }));
  const competencyFile = await initializeCompetencyProfile(memoryDir);
  const api = await createCompetency(competencyFile, {
    module: 'backend-engineering', name: 'API design', aliases: []
  }, { at: '2026-12-01T05:00:00.000Z' });
  const scale = await createCompetency(competencyFile, {
    module: 'system-design', name: 'Capacity estimation', aliases: []
  }, { at: '2026-12-01T05:05:00.000Z' });
  const registryFile = await initializeRequirementRegistry(memoryDir, competencyFile);
  return { memoryDir, competencyFile, api, scale, registryFile };
}

function packet(overrides = {}) {
  return {
    schema_version: 1,
    packet_id: packetId,
    exported_at: '2026-12-01T10:00:00.000Z',
    source_job_id: jobId,
    company: 'Synthetic Packet Company',
    role: 'Backend Engineer',
    level: 'Senior',
    locations: ['Remote'],
    interview_stages: ['System design', 'API design'],
    requirements: [
      {
        id: firstPacketRequirementId,
        original_text: 'Design a versioned public API with compatibility guarantees.',
        normalized_key: 'api-compatibility',
        stage: 'API design',
        confidence: 'high',
        freshness: { observed_at: '2026-11-30T10:00:00.000Z', expires_at: '2027-02-28T10:00:00.000Z' },
        citations: [{
          title: 'Synthetic role description',
          publisher: 'Synthetic Packet Company',
          locator: 'https://example.invalid/synthetic-role',
          retrieved_at: '2026-11-30T10:00:00.000Z'
        }],
        uncertainty: null
      },
      {
        id: secondPacketRequirementId,
        original_text: 'Estimate peak traffic and storage before selecting components.',
        normalized_key: 'capacity-estimation',
        stage: 'System design',
        confidence: 'medium',
        freshness: { observed_at: '2026-11-30T10:00:00.000Z', expires_at: null },
        citations: [{
          title: 'Synthetic recruiter brief',
          publisher: 'Synthetic Packet Company',
          locator: 'https://example.invalid/synthetic-brief',
          retrieved_at: '2026-11-30T11:00:00.000Z'
        }],
        uncertainty: 'The expected estimation depth is unclear.'
      }
    ],
    notes: 'Synthetic packet used only for automated verification.',
    ...overrides
  };
}

function bindings(apiId, scaleId, overrides = {}) {
  return {
    schema_version: 1,
    packet_id: packetId,
    bindings: [
      { packet_requirement_id: firstPacketRequirementId, competency_ids: [apiId] },
      { packet_requirement_id: secondPacketRequirementId, competency_ids: [scaleId] }
    ],
    ...overrides
  };
}

test('validates the versioned packet and owner-supplied binding contracts', async t => {
  const { api, scale } = await fixture(t);
  const validPacket = validateRequirementPacket(packet());
  const validBindings = validateRequirementBindings(bindings(api.id, scale.id));
  assert.equal(validPacket.packet_id, packetId);
  assert.equal(validBindings.bindings.length, 2);
  assert.match(requirementPacketDigest(validPacket, validBindings), /^[0-9a-f]{64}$/);
});

test('rejects forbidden fields, unknown fields, malformed citations, and incomplete bindings', async t => {
  const { competencyFile, api, scale, registryFile } = await fixture(t);
  assert.throws(() => validateRequirementPacket(packet({ contacts: ['synthetic@example.invalid'] })), /Forbidden packet field/);
  assert.throws(() => validateRequirementPacket(packet({ unexpected: true })), /unsupported or missing fields/);
  const malformed = packet();
  malformed.requirements[0].citations[0].locator = 'http://example.invalid/not-https';
  assert.throws(() => validateRequirementPacket(malformed), /valid HTTPS URL/);
  const incomplete = bindings(api.id, scale.id, { bindings: [
    { packet_requirement_id: firstPacketRequirementId, competency_ids: [api.id] }
  ] });
  await assert.rejects(importRequirementPacket(registryFile, competencyFile, packet(), incomplete, {
    at: '2026-12-02T10:00:00.000Z'
  }), /cover every packet requirement/);
  const registry = await readRequirementRegistry(registryFile, competencyFile);
  assert.deepEqual(registry.requirements, []);
  assert.deepEqual(registry.imports, []);
});

test('imports a packet atomically and preserves citations, notes, bindings, and local mappings', async t => {
  const { competencyFile, api, scale, registryFile } = await fixture(t);
  const result = await importRequirementPacket(
    registryFile,
    competencyFile,
    packet(),
    bindings(api.id, scale.id),
    { at: '2026-12-02T10:00:00.000Z' }
  );
  assert.equal(result.status, 'imported');
  assert.equal(result.requirements.length, 2);
  assert.equal(result.requirements[0].source.kind, 'import_packet');
  assert.equal(result.requirements[0].normalization.method, 'packet_supplied');
  assert.equal(result.import.packet.notes, 'Synthetic packet used only for automated verification.');
  assert.equal(result.import.packet.requirements[0].citations[0].locator, 'https://example.invalid/synthetic-role');
  assert.deepEqual(result.import.mapping.map(item => item.competency_ids), [[api.id], [scale.id]]);
  const restarted = await readRequirementRegistry(registryFile, competencyFile);
  assert.equal(restarted.version, 2);
  assert.equal(restarted.requirements.length, 2);
  assert.equal((await listRequirementImports(registryFile, competencyFile)).length, 1);
  assert.deepEqual((await listRequirementAudit(registryFile)).map(event => event.action), [
    'requirements.packet_imported'
  ]);
});

test('treats exact replay as a no-op and rejects reused packet IDs with changed content or bindings', async t => {
  const { competencyFile, api, scale, registryFile } = await fixture(t);
  const originalPacket = packet();
  const originalBindings = bindings(api.id, scale.id);
  const first = await importRequirementPacket(registryFile, competencyFile, originalPacket, originalBindings, {
    at: '2026-12-02T10:00:00.000Z'
  });
  const replay = await importRequirementPacket(registryFile, competencyFile, structuredClone(originalPacket), structuredClone(originalBindings), {
    at: '2026-12-02T11:00:00.000Z'
  });
  assert.equal(replay.status, 'already_imported');
  assert.deepEqual(replay.import.local_requirement_ids, first.import.local_requirement_ids);
  let registry = await readRequirementRegistry(registryFile, competencyFile);
  assert.equal(registry.requirements.length, 2);
  assert.equal(registry.imports.length, 1);
  assert.equal((await listRequirementAudit(registryFile)).length, 1);

  const changedPacket = packet();
  changedPacket.requirements[0].original_text = 'Changed synthetic content under the same packet ID.';
  await assert.rejects(importRequirementPacket(registryFile, competencyFile, changedPacket, originalBindings, {
    at: '2026-12-02T12:00:00.000Z'
  }), /already imported with different content or bindings/);
  const changedBindings = bindings(api.id, scale.id);
  changedBindings.bindings[0].competency_ids = [scale.id];
  await assert.rejects(importRequirementPacket(registryFile, competencyFile, originalPacket, changedBindings, {
    at: '2026-12-02T12:00:00.000Z'
  }), /already imported with different content or bindings/);
  registry = await readRequirementRegistry(registryFile, competencyFile);
  assert.equal(registry.requirements.length, 2);
  assert.equal(registry.imports.length, 1);
});

test('rejects unknown competency bindings without partially importing requirements', async t => {
  const { competencyFile, api, scale, registryFile } = await fixture(t);
  const invalid = bindings(api.id, scale.id);
  invalid.bindings[1].competency_ids = ['competency_123e4567-e89b-42d3-a456-426614174999'];
  await assert.rejects(importRequirementPacket(registryFile, competencyFile, packet(), invalid, {
    at: '2026-12-02T10:00:00.000Z'
  }), /unknown competency/);
  const registry = await readRequirementRegistry(registryFile, competencyFile);
  assert.deepEqual(registry.requirements, []);
  assert.deepEqual(registry.imports, []);
});

test('migrates a valid version-1 requirement registry to version 2 without losing records', async t => {
  const { memoryDir, competencyFile, api, registryFile } = await fixture(t);
  const created = await addRequirement(registryFile, competencyFile, {
    original_text: 'Synthetic legacy API requirement.',
    normalization: { key: 'legacy-api', method: 'owner_supplied', rationale: 'Synthetic migration fixture.' },
    scope: { company: 'Synthetic Legacy Company', role: 'Backend Engineer', level: 'Senior', stage: null },
    source: {
      kind: 'owner', title: 'Synthetic legacy note', publisher: null, locator: null,
      retrieved_at: '2026-12-01T00:00:00.000Z'
    },
    confidence: 'medium',
    freshness: { observed_at: '2026-12-01T00:00:00.000Z', expires_at: null },
    competency_ids: [api.id],
    uncertainty: null
  }, { at: '2026-12-01T01:00:00.000Z' });
  const current = await readRequirementRegistry(registryFile, competencyFile);
  const legacy = {
    version: 1,
    requirements: current.requirements,
    conflicts: current.conflicts,
    updated_at: current.updated_at
  };
  await writeJson(requirementRegistryFile(memoryDir), legacy);
  await initializeRequirementRegistry(memoryDir, competencyFile);
  const migrated = await readRequirementRegistry(registryFile, competencyFile);
  assert.equal(migrated.version, 2);
  assert.equal(migrated.requirements.length, 1);
  assert.equal(migrated.requirements[0].id, created.id);
  assert.deepEqual(migrated.conflicts, []);
  assert.deepEqual(migrated.imports, []);
});
