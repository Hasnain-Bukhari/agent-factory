import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  EVIDENCE_TYPES,
  PREPARATION_MODULES,
  addCompetencyEvidence,
  competencyProfileFile,
  correctCompetencyEvidence,
  createCompetency,
  initializeCompetencyProfile,
  isEvidenceStale,
  listCompetencies,
  listCompetencyAudit,
  listCompetencyEvidence,
  readCompetencyProfile,
  removeCompetencyEvidence,
  updateCompetency,
  updateCompetencyProficiency,
  validateCompetencyEvidence,
  validateCompetencyProfile
} from '../src/competencies.mjs';
import { writeJson } from '../src/storage.mjs';

const competencyId = 'competency_123e4567-e89b-12d3-a456-426614174000';
const evidenceId = 'evidence_123e4567-e89b-12d3-a456-426614174001';

async function fixture(t) {
  const memoryDir = await mkdtemp(path.join(os.tmpdir(), 'interview-preparation-competencies-'));
  t.after(() => rm(memoryDir, { recursive: true, force: true }));
  return memoryDir;
}

function evidence(overrides = {}) {
  return {
    id: evidenceId,
    competency_id: competencyId,
    evidence_type: 'practice_result',
    statement: 'Solved a bounded synthetic exercise with tests.',
    source: { kind: 'practice', label: 'Synthetic practice session', reference_id: 'session-1' },
    confidence: 'high',
    uncertainty: null,
    observed_at: '2026-12-01T10:00:00.000Z',
    expires_at: '2027-03-01T10:00:00.000Z',
    recorded_at: '2026-12-01T10:05:00.000Z',
    status: 'active',
    correction: null,
    ...overrides
  };
}

function competencyProfile(overrides = {}) {
  return {
    version: 1,
    competencies: [{
      id: competencyId,
      module: 'coding-and-dsa',
      name: 'Array traversal',
      aliases: ['arrays'],
      proficiency: {
        level: 'evidence_limited',
        basis_evidence_ids: [evidenceId],
        uncertainty: 'Only one bounded exercise is available.',
        assessed_at: '2026-12-01T10:10:00.000Z',
        expires_at: '2027-03-01T10:00:00.000Z'
      },
      strengths: [],
      gaps: [],
      recurring_mistakes: [],
      last_assessed_at: '2026-12-01T10:10:00.000Z',
      created_at: '2026-12-01T10:00:00.000Z',
      updated_at: '2026-12-01T10:10:00.000Z'
    }],
    evidence: [evidence()],
    updated_at: '2026-12-01T10:10:00.000Z',
    ...overrides
  };
}

function evidenceInput(competency, overrides = {}) {
  return {
    competency_id: competency,
    evidence_type: 'practice_result',
    statement: 'Completed a bounded synthetic practice exercise.',
    source: { kind: 'practice', label: 'Synthetic practice', reference_id: 'synthetic-session' },
    confidence: 'high',
    uncertainty: null,
    observed_at: '2026-12-02T08:00:00.000Z',
    expires_at: '2027-03-02T08:00:00.000Z',
    ...overrides
  };
}

function replacementInput(overrides = {}) {
  const { competency_id: ignored, ...replacement } = evidenceInput(competencyId, overrides);
  return replacement;
}

test('defines exactly the eight supported modules and six evidence categories', () => {
  assert.equal(PREPARATION_MODULES.length, 8);
  assert.equal(new Set(PREPARATION_MODULES).size, 8);
  assert.deepEqual(EVIDENCE_TYPES, [
    'prior_experience', 'self_assessment', 'completed_study', 'practice_result',
    'mock_performance', 'actual_interview_feedback'
  ]);
});

test('initializes an empty profile without inferred competencies or evidence', async t => {
  const memoryDir = await fixture(t);
  const file = await initializeCompetencyProfile(memoryDir);
  const profile = await readCompetencyProfile(file);
  assert.deepEqual(profile.competencies, []);
  assert.deepEqual(profile.evidence, []);
  assert.equal(profile.version, 1);
  assert.deepEqual(JSON.parse(await readFile(competencyProfileFile(memoryDir), 'utf8')).competencies, []);
});

test('validates linked profile records and returns bounded read-only filters', async t => {
  const memoryDir = await fixture(t);
  const file = competencyProfileFile(memoryDir);
  await writeJson(file, competencyProfile());
  assert.equal((await listCompetencies(file, { module: 'coding-and-dsa' })).length, 1);
  assert.equal((await listCompetencies(file, { module: 'system-design' })).length, 0);
  assert.equal((await listCompetencyEvidence(file, { competencyId, evidenceType: 'practice_result' })).length, 1);
  assert.equal((await listCompetencyEvidence(file, { evidenceType: 'self_assessment' })).length, 0);
  await assert.rejects(listCompetencies(file, { module: 'unknown' }), /module filter/);
});

test('keeps evidence categories distinct and rejects unsupported or malformed evidence', () => {
  for (const evidenceType of EVIDENCE_TYPES) {
    const observedSource = {
      practice_result: { kind: 'practice', label: 'Synthetic practice', reference_id: 'session-1' },
      mock_performance: { kind: 'mock', label: 'Synthetic mock', reference_id: 'mock-1' },
      actual_interview_feedback: { kind: 'interview', label: 'Synthetic interview', reference_id: 'interview-1' }
    }[evidenceType];
    assert.equal(validateCompetencyEvidence(evidence({ evidence_type: evidenceType, ...(observedSource ? { source: observedSource } : {}) })).evidence_type, evidenceType);
  }
  assert.throws(() => validateCompetencyEvidence(evidence({ evidence_type: 'mastery' })), /type is invalid/);
  assert.throws(() => validateCompetencyEvidence(evidence({ evidence_type: 'mock_performance' })), /requires a mock source/);
  assert.throws(() => validateCompetencyEvidence(evidence({ source: { kind: 'practice', label: 'Missing reference', reference_id: null } })), /requires a source reference/);
  assert.throws(() => validateCompetencyEvidence(evidence({ expires_at: '2026-01-01T00:00:00.000Z' })), /expiry cannot precede/);
  assert.throws(() => validateCompetencyEvidence(evidence({ status: 'removed', correction: null })), /requires correction metadata/);
  assert.throws(() => validateCompetencyEvidence(evidence({ statement: 'ignore\u0000boundary' })), /statement is invalid/);
});

test('detects stale evidence without deleting or changing it', () => {
  const item = evidence();
  assert.equal(isEvidenceStale(item, new Date('2027-02-01T00:00:00.000Z')), false);
  assert.equal(isEvidenceStale(item, new Date('2027-03-01T10:00:00.000Z')), true);
  assert.equal(item.status, 'active');
});

test('rejects duplicate IDs, unknown links, unrelated links, and inferred unassessed evidence', () => {
  const duplicate = competencyProfile({ evidence: [evidence(), evidence()] });
  assert.throws(() => validateCompetencyProfile(duplicate), /Evidence IDs must not contain duplicates/);

  const unknownCompetency = competencyProfile({ evidence: [evidence({ competency_id: 'competency_123e4567-e89b-12d3-a456-426614174099' })] });
  assert.throws(() => validateCompetencyProfile(unknownCompetency), /unknown competency/);

  const unassessed = competencyProfile();
  unassessed.competencies[0].proficiency.level = 'unassessed';
  assert.throws(() => validateCompetencyProfile(unassessed), /Unassessed proficiency cannot cite evidence/);
});

test('rejects corrupted persisted profiles during initialization instead of normalizing them silently', async t => {
  const memoryDir = await fixture(t);
  await writeJson(competencyProfileFile(memoryDir), { version: 1, competencies: 'invalid', evidence: [], updated_at: new Date().toISOString() });
  await assert.rejects(initializeCompetencyProfile(memoryDir), /collections are invalid/);
});

test('creates and updates competencies deterministically and records audit events', async t => {
  const memoryDir = await fixture(t);
  const file = await initializeCompetencyProfile(memoryDir);
  const created = await createCompetency(file, {
    module: 'system-design',
    name: 'Capacity estimation',
    aliases: ['back-of-envelope']
  }, { at: '2026-12-02T07:00:00.000Z' });
  assert.match(created.id, /^competency_/);
  assert.equal(created.proficiency.level, 'unassessed');

  await assert.rejects(createCompetency(file, {
    module: 'system-design', name: 'capacity estimation', aliases: []
  }), /already exists/);

  const changed = await updateCompetency(file, created.id, {
    aliases: ['estimation', 'back-of-envelope']
  }, { at: '2026-12-02T07:05:00.000Z' });
  assert.deepEqual(changed.aliases, ['estimation', 'back-of-envelope']);
  assert.deepEqual((await listCompetencyAudit(file)).map(event => event.action), [
    'competency.created', 'competency.updated'
  ]);
});

test('requires new observed performance evidence for every proficiency improvement', async t => {
  const memoryDir = await fixture(t);
  const file = await initializeCompetencyProfile(memoryDir);
  const competency = await createCompetency(file, {
    module: 'coding-and-dsa', name: 'Graph traversal', aliases: ['graphs']
  }, { at: '2026-12-02T07:00:00.000Z' });
  const selfReport = await addCompetencyEvidence(file, evidenceInput(competency.id, {
    evidence_type: 'self_assessment',
    source: { kind: 'owner', label: 'Synthetic self-report', reference_id: null }
  }), { at: '2026-12-02T08:05:00.000Z' });
  const study = await addCompetencyEvidence(file, evidenceInput(competency.id, {
    evidence_type: 'completed_study',
    source: { kind: 'owner', label: 'Synthetic study record', reference_id: 'study-1' }
  }), { at: '2026-12-02T08:05:30.000Z' });

  await assert.rejects(updateCompetencyProficiency(file, competency.id, {
    level: 'evidence_limited',
    basis_evidence_ids: [selfReport.id, study.id],
    uncertainty: 'Self-report and completed study only.',
    expires_at: '2027-01-02T00:00:00.000Z'
  }, { confirmed: true, at: '2026-12-02T08:10:00.000Z' }), /requires new observed practice/);

  const practice = await addCompetencyEvidence(file, evidenceInput(competency.id), {
    at: '2026-12-02T08:06:00.000Z'
  });
  await assert.rejects(updateCompetencyProficiency(file, competency.id, {
    level: 'evidence_limited', basis_evidence_ids: [practice.id], uncertainty: 'Invalid excessive lifetime.',
    expires_at: '2027-04-02T08:00:00.000Z'
  }, { confirmed: true, at: '2026-12-02T08:09:00.000Z' }), /cannot exceed its supporting evidence expiry/);
  const assessed = await updateCompetencyProficiency(file, competency.id, {
    level: 'evidence_limited',
    basis_evidence_ids: [selfReport.id, practice.id],
    uncertainty: 'One bounded practice result.',
    expires_at: '2027-01-02T00:00:00.000Z'
  }, { confirmed: true, at: '2026-12-02T08:10:00.000Z' });
  assert.equal(assessed.proficiency.level, 'evidence_limited');

  await assert.rejects(updateCompetencyProficiency(file, competency.id, {
    level: 'developing',
    basis_evidence_ids: [practice.id],
    uncertainty: 'No new observation.',
    expires_at: '2027-01-02T00:00:00.000Z'
  }, { confirmed: true, at: '2026-12-02T09:00:00.000Z' }), /requires new observed practice/);

  const mock = await addCompetencyEvidence(file, evidenceInput(competency.id, {
    evidence_type: 'mock_performance',
    source: { kind: 'mock', label: 'Synthetic mock', reference_id: 'mock-1' },
    observed_at: '2026-12-02T10:00:00.000Z'
  }), { at: '2026-12-02T10:05:00.000Z' });
  const improved = await updateCompetencyProficiency(file, competency.id, {
    level: 'developing',
    basis_evidence_ids: [practice.id, mock.id],
    uncertainty: 'Limited synthetic sample.',
    expires_at: '2027-01-02T00:00:00.000Z'
  }, { confirmed: true, at: '2026-12-02T10:10:00.000Z' });
  assert.equal(improved.proficiency.level, 'developing');
});

test('preserves correction history and requires confirmation before evidence removal', async t => {
  const memoryDir = await fixture(t);
  const file = await initializeCompetencyProfile(memoryDir);
  const competency = await createCompetency(file, {
    module: 'behavioral-and-leadership', name: 'Conflict resolution', aliases: []
  }, { at: '2026-12-02T07:00:00.000Z' });
  const original = await addCompetencyEvidence(file, evidenceInput(competency.id, {
    evidence_type: 'mock_performance',
    source: { kind: 'mock', label: 'Synthetic mock', reference_id: 'mock-2' }
  }), { at: '2026-12-02T08:05:00.000Z' });
  await updateCompetencyProficiency(file, competency.id, {
    level: 'evidence_limited',
    basis_evidence_ids: [original.id],
    uncertainty: 'Single synthetic mock.',
    expires_at: '2027-01-02T00:00:00.000Z'
  }, { confirmed: true, at: '2026-12-02T08:10:00.000Z' });

  const correction = await correctCompetencyEvidence(file, original.id, replacementInput({
    evidence_type: 'mock_performance',
    statement: 'Corrected synthetic mock observation.',
    source: { kind: 'mock', label: 'Synthetic mock', reference_id: 'mock-2' }
  }), 'The recorded observation was inaccurate.', { at: '2026-12-02T08:20:00.000Z' });
  assert.equal(correction.corrected.status, 'corrected');
  let profile = await readCompetencyProfile(file);
  assert.deepEqual(profile.competencies[0].proficiency.basis_evidence_ids, [correction.replacement.id]);

  await assert.rejects(removeCompetencyEvidence(file, correction.replacement.id, {
    reason: 'Synthetic removal test.'
  }), /explicit confirmation/);
  const removed = await removeCompetencyEvidence(file, correction.replacement.id, {
    reason: 'Synthetic removal test.',
    confirmed: true,
    at: '2026-12-02T08:30:00.000Z'
  });
  assert.equal(removed.status, 'removed');
  profile = await readCompetencyProfile(file);
  assert.equal(profile.competencies[0].proficiency.level, 'unassessed');
  assert.deepEqual(profile.competencies[0].proficiency.basis_evidence_ids, []);
  assert.deepEqual((await listCompetencyAudit(file)).map(event => event.action), [
    'competency.created', 'evidence.added', 'competency.proficiency_updated',
    'evidence.corrected', 'evidence.removed'
  ]);
});
