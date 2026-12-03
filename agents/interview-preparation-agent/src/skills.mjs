import path from 'node:path';
import { readFile } from 'node:fs/promises';

// A fixed allowlist keeps owner messages from becoming file paths. Ambiguous
// questions get the general policy instead of unrelated workflow instructions.
const routes = [
  ['interview-feedback', /\b(?:debrief|actual interview feedback|interviewer feedback)\b/i],
  ['performance-analysis', /\b(?:assess|analy[sz]e|review|score)\b[\s\S]*\b(?:mock|practice|diagnostic)\b/i],
  ['mock-interviewer', /\b(?:mock interview|simulate an interview|interview simulation)\b/i],
  ['competency-assessment', /\b(?:diagnostic|reassess|assess my (?:skills|competenc(?:y|ies)))\b/i],
  ['requirement-consolidation', /\b(?:consolidate|compare|merge|analy[sz]e)\b[\s\S]*\b(?:interview )?requirements?\b/i],
  ['resource-intelligence', /\b(?:learning resources?|study resources?|refresh resources?)\b/i],
  ['preparation-architect', /\b(?:preparation plan|study plan|preparation schedule|plan my interview preparation)\b/i]
];

export async function loadRelevantSkill(agentDir, message) {
  const match = routes.find(([, pattern]) => pattern.test(message));
  if (!match) return null;
  const [name] = match;
  return { name, instructions: await readFile(path.join(agentDir, 'skills', name, 'SKILL.md'), 'utf8') };
}
