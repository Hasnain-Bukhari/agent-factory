import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const runFile = promisify(execFile);
const agentDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cli = path.join(agentDir, 'interview-preparation.mjs');

async function run(memoryDir, args) {
  const result = await runFile(process.execPath, [cli, ...args], {
    cwd: agentDir,
    env: { ...process.env, INTERVIEW_PREPARATION_MEMORY_DIR: memoryDir }
  });
  return JSON.parse(result.stdout);
}

function input(competencyId, company, originalText) {
  return {
    original_text: originalText,
    normalization: { key: 'api-design', method: 'owner_supplied', rationale: 'Synthetic shared key.' },
    scope: { company, role: 'Backend Engineer', level: 'Senior', stage: 'Technical interview' },
    source: {
      kind: 'owner', title: `${company} synthetic note`, publisher: company, locator: null,
      retrieved_at: '2026-01-01T00:00:00.000Z'
    },
    confidence: 'medium',
    freshness: { observed_at: '2026-01-01T00:00:00.000Z', expires_at: '2027-01-01T00:00:00.000Z' },
    competency_ids: [competencyId],
    uncertainty: 'Synthetic fixture.'
  };
}

test('M2 requirement commands keep shared and company-specific views traceable', async t => {
  const memoryDir = await mkdtemp(path.join(os.tmpdir(), 'interview-preparation-m2-requirements-cli-'));
  t.after(() => rm(memoryDir, { recursive: true, force: true }));
  await run(memoryDir, ['init']);
  const competency = await run(memoryDir, ['competency:create', '--json', JSON.stringify({
    module: 'backend-engineering', name: 'API design', aliases: []
  })]);
  const alpha = await run(memoryDir, ['requirement:add', '--json', JSON.stringify(input(
    competency.id, 'Synthetic Alpha', 'Design a stable public API contract.'
  ))]);
  const beta = await run(memoryDir, ['requirement:add', '--json', JSON.stringify(input(
    competency.id, 'Synthetic Beta', 'Explain API versioning and compatibility.'
  ))]);

  const groups = await run(memoryDir, ['requirement:groups']);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].has_overlap, true);
  assert.deepEqual(groups[0].requirement_ids.sort(), [alpha.id, beta.id].sort());
  assert.deepEqual(groups[0].companies, ['Synthetic Alpha', 'Synthetic Beta']);
  assert.equal((await run(memoryDir, ['requirement:list', '--company', 'Synthetic Alpha'])).length, 1);
  assert.deepEqual((await run(memoryDir, ['requirement:audit'])).map(event => event.action), [
    'requirement.added', 'requirement.added'
  ]);

  const campaign = await run(memoryDir, ['campaign:create', '--json', JSON.stringify({
    name: 'Synthetic combined campaign',
    type: 'multi_company',
    companies: ['Synthetic Alpha', 'Synthetic Beta'],
    role: 'Backend Engineer',
    level: 'Senior',
    requirement_ids: [alpha.id, beta.id],
    competency_ids: [competency.id]
  })]);
  const active = await run(memoryDir, ['campaign:transition', '--id', campaign.id, '--status', 'active']);
  assert.equal(active.status, 'active');
  const view = await run(memoryDir, ['campaign:view', '--id', campaign.id]);
  assert.equal(view.shared.requirement_groups.length, 1);
  assert.deepEqual(view.shared.requirement_groups[0].companies, ['Synthetic Alpha', 'Synthetic Beta']);
  await assert.rejects(run(memoryDir, ['campaign:transition', '--id', campaign.id, '--status', 'archived']), error => {
    assert.match(error.stderr, /explicit confirmation/);
    return true;
  });
  const archived = await run(memoryDir, [
    'campaign:transition', '--id', campaign.id, '--status', 'archived', '--confirm'
  ]);
  assert.equal(archived.status, 'archived');
  assert.deepEqual((await run(memoryDir, ['campaign:audit'])).map(event => event.action), [
    'campaign.created', 'campaign.transitioned', 'campaign.transitioned'
  ]);

  const packetFile = path.join(memoryDir, 'synthetic-packet.json');
  const bindingFile = path.join(memoryDir, 'synthetic-bindings.json');
  const packetId = 'packet_123e4567-e89b-42d3-a456-426614174200';
  const packetRequirementId = 'packet_requirement_123e4567-e89b-42d3-a456-426614174201';
  await writeFile(packetFile, JSON.stringify({
    schema_version: 1,
    packet_id: packetId,
    exported_at: '2026-01-02T00:00:00.000Z',
    source_job_id: 'job_123e4567-e89b-42d3-a456-426614174202',
    company: 'Synthetic Imported Company',
    role: 'Backend Engineer',
    level: 'Senior',
    locations: ['Remote'],
    interview_stages: ['API interview'],
    requirements: [{
      id: packetRequirementId,
      original_text: 'Explain API compatibility for a synthetic imported role.',
      normalized_key: 'api-design',
      stage: 'API interview',
      confidence: 'medium',
      freshness: { observed_at: '2026-01-01T00:00:00.000Z', expires_at: '2027-01-01T00:00:00.000Z' },
      citations: [{
        title: 'Synthetic imported role', publisher: 'Synthetic Imported Company',
        locator: 'https://example.invalid/imported-role', retrieved_at: '2026-01-01T00:00:00.000Z'
      }],
      uncertainty: null
    }],
    notes: 'Synthetic CLI restart fixture.'
  }), 'utf8');
  await writeFile(bindingFile, JSON.stringify({
    schema_version: 1,
    packet_id: packetId,
    bindings: [{ packet_requirement_id: packetRequirementId, competency_ids: [competency.id] }]
  }), 'utf8');
  const imported = await run(memoryDir, ['requirement:import', '--packet', packetFile, '--bindings', bindingFile]);
  assert.equal(imported.status, 'imported');
  const replayed = await run(memoryDir, ['requirement:import', '--packet', packetFile, '--bindings', bindingFile]);
  assert.equal(replayed.status, 'already_imported');
  assert.equal((await run(memoryDir, ['requirement:imports'])).length, 1);
});
