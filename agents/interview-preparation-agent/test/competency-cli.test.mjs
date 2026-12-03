import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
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

test('competency commands preserve evidence rules, confirmation, and audit history', async t => {
  const memoryDir = await mkdtemp(path.join(os.tmpdir(), 'interview-preparation-competency-cli-'));
  t.after(() => rm(memoryDir, { recursive: true, force: true }));
  await run(memoryDir, ['init']);

  const competency = await run(memoryDir, ['competency:create', '--json', JSON.stringify({
    module: 'backend-engineering',
    name: 'API boundary validation',
    aliases: ['input validation']
  })]);
  const evidence = await run(memoryDir, ['evidence:add', '--json', JSON.stringify({
    competency_id: competency.id,
    evidence_type: 'practice_result',
    statement: 'Passed a bounded synthetic API-validation exercise.',
    source: { kind: 'practice', label: 'Synthetic exercise', reference_id: 'exercise-1' },
    confidence: 'high',
    uncertainty: null,
    observed_at: '2026-01-02T09:00:00.000Z',
    expires_at: '2027-03-02T09:00:00.000Z'
  })]);
  const proficiencyInput = {
    level: 'evidence_limited',
    basis_evidence_ids: [evidence.id],
    uncertainty: 'One bounded synthetic exercise.',
    expires_at: '2027-03-02T09:00:00.000Z'
  };
  await assert.rejects(run(memoryDir, ['competency:proficiency', '--id', competency.id, '--json', JSON.stringify(proficiencyInput)]), error => {
    assert.match(error.stderr, /explicit owner confirmation/);
    return true;
  });
  const proficiency = await run(memoryDir, ['competency:proficiency', '--id', competency.id, '--json', JSON.stringify(proficiencyInput), '--confirm']);
  assert.equal(proficiency.proficiency.level, 'evidence_limited');

  await assert.rejects(run(memoryDir, [
    'evidence:remove', '--id', evidence.id, '--reason', 'Synthetic removal check.'
  ]), error => {
    assert.match(error.stderr, /explicit confirmation/);
    return true;
  });
  const removed = await run(memoryDir, [
    'evidence:remove', '--id', evidence.id, '--reason', 'Synthetic removal check.', '--confirm'
  ]);
  assert.equal(removed.status, 'removed');

  const profile = await run(memoryDir, ['competency:profile']);
  assert.equal(profile.competencies[0].proficiency.level, 'unassessed');
  const audit = await run(memoryDir, ['competency:audit']);
  assert.deepEqual(audit.map(event => event.action), [
    'competency.created', 'evidence.added', 'competency.proficiency_updated', 'evidence.removed'
  ]);
});
