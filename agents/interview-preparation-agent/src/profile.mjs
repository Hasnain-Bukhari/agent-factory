import path from 'node:path';
import { readJson, updateJson, writeJson } from './storage.mjs';

export const DEFAULT_AGENT_NAME = 'Interview Preparation Agent';

export function defaultProfile() {
  return {
    version: 1,
    agent_name: DEFAULT_AGENT_NAME,
    updated_at: new Date().toISOString()
  };
}

export function validateAgentName(value) {
  if (typeof value !== 'string') throw new TypeError('Agent name must be text.');
  const name = value.normalize('NFKC').replace(/\s+/g, ' ').trim();
  if (!name) throw new Error('Agent name is required.');
  if (name.length > 80) throw new Error('Agent name must be 80 characters or fewer.');
  if (/\p{C}/u.test(name)) throw new Error('Agent name contains unsupported control characters.');
  if (/(?:ignore|disregard)\s+(?:all\s+)?(?:(?:previous|prior)(?:\s+system)?|system)\s+instructions?/i.test(name)) {
    throw new Error('Agent name contains unsupported instruction-like content.');
  }
  return name;
}

function normalizeProfile(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Profile must be a JSON object.');
  }
  return {
    version: 1,
    agent_name: validateAgentName(value.agent_name || DEFAULT_AGENT_NAME),
    updated_at: typeof value.updated_at === 'string' ? value.updated_at : new Date().toISOString()
  };
}

export async function initializeProfile(memoryDir) {
  const profileFile = path.join(memoryDir, 'profile.json');
  const existing = await readJson(profileFile, null);
  if (existing === null) await writeJson(profileFile, defaultProfile());
  else {
    const normalized = normalizeProfile(existing);
    if (JSON.stringify(normalized) !== JSON.stringify(existing)) await writeJson(profileFile, normalized);
  }
  return profileFile;
}

export function readProfile(profileFile) {
  return readJson(profileFile).then(normalizeProfile);
}

export function setAgentName(profileFile, value) {
  const agentName = validateAgentName(value);
  return updateJson(profileFile, defaultProfile(), current => ({
    ...normalizeProfile(current),
    agent_name: agentName,
    updated_at: new Date().toISOString()
  }));
}

export function resetAgentName(profileFile) {
  return setAgentName(profileFile, DEFAULT_AGENT_NAME);
}
