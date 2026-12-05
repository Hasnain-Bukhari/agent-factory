import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { TRACKS } from './coaching-topics.mjs';

const text = (maxLength = 600) => ({ type: 'string', minLength: 1, maxLength });
const list = (items, maxItems, minItems = 0) => ({ type: 'array', items, minItems, maxItems });
const record = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const choice = options => ({ type: 'string', enum: options });
const integer = (minimum, maximum) => ({ type: 'integer', minimum, maximum });

export const DIMENSIONS = ['accuracy', 'reasoning', 'implementation', 'trade-offs', 'communication', 'ownership', 'under-pressure'];

const TASKS = {
  plan: {
    skill: 'preparation-architect',
    instruction: 'Design 3–6 distinct practice units for this exact goal and seniority and choose the closest available track. Each unit needs a short title without numbers or time labels, a realistic scenario without giving away the solution, an observable completion check, and one concise assessment question. Include operational or cross-team trade-offs where relevant. Start with a cold baseline and progress to harder tasks. Put only search keywords in reading. Never provide links or claim research or proficiency.',
    schema: record({ track: choice(Object.keys(TRACKS)), units: list(record({
      title: text(100), objective: text(), exercise: text(900), checkpoint: text(), question: text(300),
      reading: text(170)
    }), 6, 3) })
  },
  company: {
    skill: 'requirement-consolidation',
    instruction: 'Extract role competencies from the supplied job or recruiter text. For every suggested catalog topic, give a verbatim source excerpt of 6–220 characters that directly supports the match. Do not infer actual stages or deadlines. List genuinely unmatched technical needs with source wording. Suggest one useful role-specific exercise. Never speculate about the company or invent requirements.',
    schema: record({
      matches: list(record({ topic: text(100), quote: text(220) }), 12),
      unmatched: list(text(180), 8),
      exercise: text()
    })
  },
  followup: {
    skill: 'mock-interviewer',
    instruction: 'Ask one concise interview question. Build on the most recent answer or introduce a realistic change in constraints. Review earlier questions. After probing a gap once, move to an untested dimension such as capacity, operational recovery, correctness, cost or rollout. Do not give explanations, scores, feedback, solutions, hints, expected terms, or multiple questions. Use one question mark, at the end.',
    schema: record({ question: text(360) })
  },
  hint: {
    skill: 'mock-interviewer',
    instruction: 'The candidate explicitly requested a hint. Give one short cue about a missing assumption, small test case or trade-off. Keep the solution and assessment for the end of the session.',
    schema: record({ hint: text(220) })
  },
  assess: {
    skill: 'performance-analysis',
    instruction: 'Assess only the supplied answers using the scoped interview task. For a review across topics, evaluate each answer against its own question and labeled topic, and sample as many answered topics as the evidence supports. For each observed dimension, score from 1 to 4: 1 material incorrectness, 2 partial evidence, 3 independent interview-level evidence, 4 strong evidence under changed constraints. Use 0 with an empty quote for an unobserved dimension. Cite a verbatim excerpt and the exact 1-based answer number for every observed dimension. State the observed strength or missing concept and a concrete next exercise. Never give passing readiness for study, confidence, inferred experience, or a supplied hint. An authentic behavioral example must come from the candidate. Include 3–7 dimensions.',
    schema: record({ findings: list(record({
      dimension: choice(DIMENSIONS), score: integer(0, 4), turn: integer(0, 8),
      quote: { type: 'string', maxLength: 240 }, feedback: text(340), next: text(300)
    }), 7, 3) })
  },
  research: {
    skill: 'resource-intelligence',
    instruction: 'Search public sources for the exact query and return up to four credible candidate pages. Prefer official documentation, original authors, free accessible sources, and exact relevant subsections. For company queries prioritize company-authored engineering or hiring information. Use only URLs found by search and identify the intended section. Do not claim runtime access or supply snippets as verified facts. Return an empty list if search is unavailable.',
    schema: record({ candidates: list(record({ url: text(1400), section: text(170) }), 4) })
  },
  reading: {
    skill: 'resource-intelligence',
    instruction: 'Answer only what is directly supported by the supplied inspected passage. Mark anything it does not answer. Provide one supporting verbatim quote from the passage or an empty quote if unsupported. Do not add citations, links or claims about any other sections.',
    schema: record({ answer: text(900), quote: { type: 'string', maxLength: 180 } })
  }
};

function conforms(value, schema) {
  switch (schema.type) {
    case 'string':
      return typeof value === 'string' && value.length >= (schema.minLength || 0) &&
        value.length <= (schema.maxLength || Infinity) &&
        (!schema.minLength || Boolean(value.trim())) &&
        !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value) &&
        (!schema.enum || schema.enum.includes(value));
    case 'integer':
      return Number.isInteger(value) && value >= schema.minimum && value <= schema.maximum;
    case 'array':
      return Array.isArray(value) && value.length >= schema.minItems && value.length <= schema.maxItems &&
        value.every(item => conforms(item, schema.items));
    case 'object':
      return value !== null && typeof value === 'object' && !Array.isArray(value) &&
        Object.keys(value).length === schema.required.length &&
        schema.required.every(key => Object.hasOwn(value, key) && conforms(value[key], schema.properties[key]));
    default:
      return false;
  }
}

export function coachingModel({ agentDir, provider, policy }) {
  return async (operation, data) => {
    if (typeof provider.coach !== 'function') return null;
    const { skill: name, instruction, schema } = TASKS[operation];
    try {
      const instructions = await readFile(path.join(agentDir, 'skills', name, 'SKILL.md'), 'utf8');
      const answer = await provider.coach({
        policy, instruction, data, schema, skill: { name, instructions }, search: operation === 'research'
      });
      return conforms(answer, schema) ? answer : null;
    } catch {
      return null;
    }
  };
}
