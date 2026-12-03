import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createCompetency,
  initializeCompetencyProfile
} from '../src/competencies.mjs';
import {
  addRequirement,
  consolidateRequirements,
  correctRequirement,
  createRequirementConflict,
  initializeRequirementRegistry,
  isRequirementStale,
  listRequirementAudit,
  listRequirements,
  readRequirementRegistry,
  removeRequirement,
  requirementRegistryFile,
  resolveRequirementConflict
} from '../src/requirements.mjs';

async function fixture(t) {
  const memoryDir = await mkdtemp(path.join(os.tmpdir(), 'interview-preparation-requirements-'));
  t.after(() => rm(memoryDir, { recursive: true, force: true }));
  const competencyFile = await initializeCompetencyProfile(memoryDir);
  const competency = await createCompetency(competencyFile, {
    module: 'system-design', name: 'Capacity estimation', aliases: ['estimation']
  }, { at: '2026-12-02T06:00:00.000Z' });
  const registryFile = await initializeRequirementRegistry(memoryDir, competencyFile);
  return { memoryDir, competencyFile, competency, registryFile };
}

function requirementInput(competencyId, overrides = {}) {
  return {
    original_text: 'Estimate traffic, storage, and bandwidth before proposing the architecture.',
    normalization: {
      key: 'capacity-estimation',
      method: 'owner_supplied',
      rationale: 'Synthetic requirement uses the same explicit competency wording.'
    },
    scope: { company: 'Synthetic Alpha', role: 'Backend Engineer', level: 'Senior', stage: 'System design' },
    source: {
      kind: 'job_posting',
      title: 'Synthetic Alpha role brief',
      publisher: 'Synthetic Alpha',
      locator: 'synthetic://alpha/role-brief',
      retrieved_at: '2026-12-01T04:00:00.000Z'
    },
    confidence: 'high',
    freshness: { observed_at: '2026-12-01T04:00:00.000Z', expires_at: '2027-03-01T04:00:00.000Z' },
    competency_ids: [competencyId],
    uncertainty: null,
    ...overrides
  };
}

test('initializes an empty versioned requirement registry', async t => {
  const { memoryDir, competencyFile, registryFile } = await fixture(t);
  assert.equal(registryFile, requirementRegistryFile(memoryDir));
  const registry = await readRequirementRegistry(registryFile, competencyFile);
  assert.equal(registry.version, 2);
  assert.deepEqual(registry.requirements, []);
  assert.deepEqual(registry.conflicts, []);
});

test('rejects a known unreadable audit log before saving a requirement', async t => {
  const { memoryDir, competencyFile, competency, registryFile } = await fixture(t);
  await mkdir(path.join(memoryDir, 'requirement-audit.jsonl'));
  await assert.rejects(addRequirement(registryFile, competencyFile, requirementInput(competency.id)));
  assert.deepEqual((await readRequirementRegistry(registryFile, competencyFile)).requirements, []);
});

test('consolidates genuine overlap without erasing company-specific variants or provenance', async t => {
  const { competencyFile, competency, registryFile } = await fixture(t);
  const alpha = await addRequirement(registryFile, competencyFile, requirementInput(competency.id), {
    at: '2026-12-02T07:00:00.000Z'
  });
  const beta = await addRequirement(registryFile, competencyFile, requirementInput(competency.id, {
    original_text: 'Start the design by sizing peak QPS and data retention.',
    scope: { company: 'Synthetic Beta', role: 'Platform Engineer', level: 'Staff', stage: 'Architecture loop' },
    source: {
      kind: 'recruiter',
      title: 'Synthetic recruiter briefing',
      publisher: 'Synthetic Beta',
      locator: null,
      retrieved_at: '2026-12-01T05:00:00.000Z'
    },
    confidence: 'medium',
    uncertainty: 'The exact depth expected is unknown.'
  }), { at: '2026-12-02T07:05:00.000Z' });

  const groups = await consolidateRequirements(registryFile, competencyFile);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].has_overlap, true);
  assert.deepEqual(groups[0].companies, ['Synthetic Alpha', 'Synthetic Beta']);
  assert.deepEqual(groups[0].requirement_ids.sort(), [alpha.id, beta.id].sort());
  assert.deepEqual(groups[0].variants.map(item => item.original_text).sort(), [
    alpha.original_text, beta.original_text
  ].sort());
  assert.equal(groups[0].variants.find(item => item.requirement_id === beta.id).source.kind, 'recruiter');
  assert.equal((await listRequirements(registryFile, competencyFile, { company: 'Synthetic Alpha' })).length, 1);
});

test('does not consolidate a matching key when competency mappings differ', async t => {
  const { competencyFile, competency, registryFile } = await fixture(t);
  const other = await createCompetency(competencyFile, {
    module: 'system-design', name: 'API contract design', aliases: []
  }, { at: '2026-12-02T06:05:00.000Z' });
  await addRequirement(registryFile, competencyFile, requirementInput(competency.id), {
    at: '2026-12-02T07:00:00.000Z'
  });
  await addRequirement(registryFile, competencyFile, requirementInput(other.id, {
    original_text: 'Use the same label for a different synthetic competency mapping.',
    scope: { company: 'Synthetic Beta', role: 'Backend Engineer', level: 'Senior', stage: 'System design' }
  }), { at: '2026-12-02T07:05:00.000Z' });
  const groups = await consolidateRequirements(registryFile, competencyFile);
  assert.equal(groups.length, 2);
  assert.ok(groups.every(group => group.has_overlap === false));
});

test('rejects unknown competency links and unsupported import-like sources', async t => {
  const { competencyFile, competency, registryFile } = await fixture(t);
  await assert.rejects(addRequirement(registryFile, competencyFile, requirementInput(
    'competency_123e4567-e89b-12d3-a456-426614174099'
  )), /unknown competency/);
  await assert.rejects(addRequirement(registryFile, competencyFile, requirementInput(competency.id, {
    source: {
      kind: 'import', title: 'Unvalidated packet', publisher: null, locator: null, retrieved_at: null
    }
  })), /source kind is invalid|reserved for validated requirement-packet imports/);
  await assert.rejects(addRequirement(registryFile, competencyFile, requirementInput(competency.id, {
    freshness: { observed_at: '2027-01-01T00:00:00.000Z', expires_at: null }
  }), { at: '2026-12-02T07:00:00.000Z' }), /before its source was observed/);
});

test('detects stale requirement provenance without deleting the source record', async t => {
  const { competencyFile, competency, registryFile } = await fixture(t);
  const requirement = await addRequirement(registryFile, competencyFile, requirementInput(competency.id), {
    at: '2026-12-02T07:00:00.000Z'
  });
  assert.equal(isRequirementStale(requirement, new Date('2027-02-01T00:00:00.000Z')), false);
  assert.equal(isRequirementStale(requirement, new Date('2027-03-01T04:00:00.000Z')), true);
  assert.equal((await listRequirements(registryFile, competencyFile)).length, 1);
});

test('records explicit conflicts and preserves their resolution', async t => {
  const { competencyFile, competency, registryFile } = await fixture(t);
  const first = await addRequirement(registryFile, competencyFile, requirementInput(competency.id), {
    at: '2026-12-02T07:00:00.000Z'
  });
  const second = await addRequirement(registryFile, competencyFile, requirementInput(competency.id, {
    original_text: 'Skip estimation and begin with the API contract.',
    scope: { company: 'Synthetic Alpha', role: 'Backend Engineer', level: 'Senior', stage: 'Recruiter guidance' },
    source: {
      kind: 'recruiter', title: 'Synthetic recruiter note', publisher: 'Synthetic Alpha', locator: null,
      retrieved_at: '2026-12-01T06:00:00.000Z'
    },
    confidence: 'medium'
  }), { at: '2026-12-02T07:05:00.000Z' });
  const conflict = await createRequirementConflict(registryFile, competencyFile, {
    requirement_ids: [first.id, second.id],
    kind: 'source_disagreement',
    summary: 'The synthetic sources disagree on whether estimation is expected.',
    uncertainty: 'No interviewer confirmation is available.'
  }, { at: '2026-12-02T07:10:00.000Z' });
  assert.equal(conflict.status, 'open');
  const resolved = await resolveRequirementConflict(
    registryFile,
    competencyFile,
    conflict.id,
    'Retain both source records and prepare estimation until clarified.',
    { at: '2026-12-02T07:20:00.000Z' }
  );
  assert.equal(resolved.status, 'resolved');
  assert.match(resolved.resolution, /Retain both/);
});

test('preserves correction history and confirms removal by stable requirement ID', async t => {
  const { competencyFile, competency, registryFile } = await fixture(t);
  const original = await addRequirement(registryFile, competencyFile, requirementInput(competency.id), {
    at: '2026-12-02T07:00:00.000Z'
  });
  const correction = await correctRequirement(
    registryFile,
    competencyFile,
    original.id,
    requirementInput(competency.id, {
      original_text: 'Estimate only peak QPS and storage for the synthetic exercise.',
      confidence: 'medium',
      uncertainty: 'Bandwidth estimation was not mentioned in the corrected source.'
    }),
    'The original synthetic wording was too broad.',
    { at: '2026-12-02T07:10:00.000Z' }
  );
  assert.equal(correction.corrected.status, 'corrected');
  assert.equal((await consolidateRequirements(registryFile, competencyFile))[0].variants.length, 1);

  await assert.rejects(removeRequirement(registryFile, competencyFile, correction.replacement.id, {
    reason: 'Synthetic removal check.'
  }), /explicit confirmation/);
  const removed = await removeRequirement(registryFile, competencyFile, correction.replacement.id, {
    reason: 'Synthetic removal check.', confirmed: true, at: '2026-12-02T07:20:00.000Z'
  });
  assert.equal(removed.status, 'removed');
  assert.equal((await listRequirements(registryFile, competencyFile)).length, 0);
  assert.equal((await listRequirements(registryFile, competencyFile, { includeInactive: true })).length, 2);
  assert.deepEqual((await listRequirementAudit(registryFile)).map(event => event.action), [
    'requirement.added', 'requirement.corrected', 'requirement.removed'
  ]);
});
