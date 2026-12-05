import path from 'node:path';
import { inspectJsonBackup } from './storage.mjs';

const FILES = new Set([
  'profile.json', 'coaching.json', 'competency-profile.json', 'competency-audit.jsonl',
  'requirements.json', 'requirement-audit.jsonl', 'campaigns.json', 'campaign-audit.jsonl',
  'plans.json', 'plan-audit.jsonl', 'practice.json', 'practice-audit.jsonl',
  'mocks.json', 'mock-audit.jsonl', 'assessments.json', 'assessment-audit.jsonl',
  'assessment-evidence.json', 'assessment-evidence-audit.jsonl', 'interview-feedback.json',
  'interview-feedback-audit.jsonl', 'interview-inferences.json', 'interview-inference-audit.jsonl',
  'task-progress.json', 'schedules.json', 'schedule-audit.jsonl', 'resource-index.json',
  'resource-inspections.json', 'resource-audit.jsonl', 'reliability-scheduler.json',
  'improvement/adaptations.json', 'improvement/adaptation-audit.jsonl'
]);
const CAMPAIGN_NOTE = /^campaigns\/campaign_[0-9a-f-]{36}\/notes\/[a-z0-9][a-z0-9._-]{0,100}\.md$/;
const MOCK_TRANSCRIPT = /^coaching-sessions\/coaching-mock_[0-9a-f-]{36}\.json$/;

function target(memoryDir, name) {
  if (!FILES.has(name) && !CAMPAIGN_NOTE.test(name) && !MOCK_TRANSCRIPT.test(name)) throw new Error('Unknown recovery file.');
  return path.join(memoryDir, name);
}

function parse(text, name) {
  if (name.endsWith('.md')) return text;
  if (name.endsWith('.jsonl')) return text.trim() ? text.trimEnd().split('\n').map(line => JSON.parse(line)) : [];
  const value = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a JSON object.');
  return value;
}

function inspect(name) {
  return ({ primary, backup, primaryDigest, backupDigest }) => {
    try { parse(backup, name); } catch (error) { throw new Error('Backup is not valid JSON or JSONL.', { cause: error }); }
    return {
      version: 1, file: name, primary_sha256: primaryDigest, backup_sha256: backupDigest,
      warning: `The backup may omit recent changes. ${name.endsWith('.md') ? 'Markdown content was not validated' : 'Only JSON syntax was checked'}; domain validation and cross-record reconciliation are still required. Stop both channels and reconcile before resuming.`
    };
  };
}

export async function previewStorageRecovery(memoryDir, name) {
  return inspectJsonBackup(target(memoryDir, name), inspect(name));
}

export async function restoreStorageRecovery(memoryDir, preview, { confirmed = false } = {}) {
  if (!confirmed) throw new Error('Storage recovery requires explicit confirmation.');
  if (!preview || typeof preview !== 'object' || Array.isArray(preview)) throw new Error('A reviewed recovery preview is required.');
  await inspectJsonBackup(target(memoryDir, preview.file), inspect(preview.file), preview);
  return { status: 'restored', file: preview.file, warning: preview.warning };
}
