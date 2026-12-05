import { createHash } from 'node:crypto';
import { age, readiness } from './coaching-plan.mjs';

const MODES = { strict: 4, practice: 3, quick: 1, company: 4 };
const MINUTES = { strict: 25, practice: 15, quick: 5, company: 25 };
const FALLBACKS = [
  'Which invariant or requirement determines your choice?',
  'What changes when a dependency fails after committing a write?',
  'How would you test your decision under a changed workload and explain it to another team?'
];
const promptTerms = value => new Set(value.toLowerCase().match(/[a-z0-9-]{4,}/g) || []);

function repeats(question, previous) {
  const terms = promptTerms(question);
  const earlier = promptTerms(previous);
  const overlap = [...terms].filter(term => earlier.has(term)).length;
  return question === previous || (overlap >= 4 && overlap / Math.min(terms.size, earlier.size) >= 0.65);
}

export function mockSession(id, key, topic, mode, now, level, company) {
  if (!Object.hasOwn(MODES, mode)) throw new Error('Choose strict, practice, quick, or company.');
  const scenario = company?.exercise || topic.exercise;
  return {
    id, key, mode, level, company: company?.name || null, title: topic.title, scenario,
    started: now, question: topic.questions[0], limit: MODES[mode], turns: [], hints: 0,
    fallbackQuestions: topic.questions.slice(1), revision: 0, finished: null, assessment: null
  };
}

export function opening(session) {
  if (session.review) return [
    `**Review mock** · ${session.review.from} through ${session.review.through}`,
    `I’ll sample ${session.limit} of your recently studied or practiced topics, one at a time.`,
    reviewQuestion(session),
    'Reply with your answer. You can also say “Give me a hint” or “End the mock.”'
  ].join('\n\n');
  return [
    `**${session.title}** · ${session.mode} · aim for ${MINUTES[session.mode]} min · up to ${session.limit} question(s)`,
    session.company ? `Simulation for ${session.company}, based on the owner’s intake. The actual questions may differ.` : '',
    session.scenario,
    session.question,
    session.chatScope ? `Reply with your answer. You can also say “Give me a hint” or “End the mock.”${session.daily ? '' : ` Session ${session.id}.`}` :
      `Answer with /answer YOUR RESPONSE. Use /hint if needed or /finish for feedback on your current answers. Session ${session.id}.`
  ].filter(Boolean).join('\n\n');
}

export function reviewQuestion(session) {
  const card = session.review.cards[session.turns.length];
  return `**${card.title}** · Question ${session.turns.length + 1} of ${session.limit}\n\n${card.exercise}\n\n${card.question}`;
}

export async function nextQuestion(ask, session, answer) {
  const fallback = [...(session.fallbackQuestions || []), ...FALLBACKS].find(question =>
    question !== session.question && session.turns.every(turn => turn.question !== question));
  const result = await ask('followup', {
    topic: session.title, scenario: session.scenario, mode: session.mode, seniority: session.level,
    recentAnswers: [...session.turns.slice(-2), { question: session.question, answer: answer.slice(0, 3500) }]
      .map(item => ({ question: item.question, answer: item.answer.slice(0, 3500) }))
  });
  if (!result) return fallback;
  const question = result.question.trim();
  if ((question.match(/\?/g) || []).length !== 1 || !question.endsWith('?') ||
      !/^(?:[\p{L}\p{N}])[^\n]*$/u.test(question) || /https?:\/\/|^hint\b|^answer\b|^(?:correct|incorrect|great|good)\b/i.test(question) ||
      /\band\s+(?:what|how|why|which|where|when|who|would|could|can|do|does)\b/i.test(question) ||
      session.turns.some(turn => repeats(question, turn.question)) || repeats(question, session.question)) {
    return fallback;
  }
  return question;
}

export async function assess(ask, session) {
  if (!session.turns.length) return null;
  const result = await ask('assess', {
    topic: session.title, scenario: session.review ? 'Review across the labeled topics.' : session.scenario,
    mode: session.mode, seniority: session.level,
    hintsUsed: session.hints, answers: session.turns.map(({ question, answer }, index) => ({
      turn: index + 1, question, answer: answer.slice(0, 3500),
      ...(session.review ? { topic: session.review.cards[index].title, exercise: session.review.cards[index].exercise } : {})
    }))
  });
  if (!result || new Set(result.findings.map(item => item.dimension)).size !== result.findings.length) return null;
  if (result.findings.some(item => {
    if (item.score === 0) return item.turn !== 0 || item.quote !== '';
    const turn = session.turns[item.turn - 1];
    return !turn || item.quote.trim().length < 5 || !turn.answer.slice(0, 3500).includes(item.quote) ||
      /https?:\/\//i.test(item.feedback + item.next);
  })) return null;
  return result.findings;
}

export function learnFromSession(progress, session, day) {
  const findings = session.assessment || [];
  const observations = findings.filter(item => item.score > 0);
  if (observations.length) {
    const sample = createHash('sha256').update(session.turns.map(item => item.answer.trim().toLowerCase()).join('\n')).digest('hex');
    const prior = progress.observations.find(item => item.sample === sample && age(day, item.day) <= 120);
    if (prior) return;
    const independent = session.hints === 0 && session.turns.length >= 3;
    progress.observations.push({
      session: session.id, day, scenario: session.mode, sample, independent, scores: observations.map(item => item.score)
    });
    for (const item of observations) {
      const previous = progress.weaknesses[item.dimension];
      if (item.score < 3) {
        const count = previous && age(day, previous.day) <= 120 ? previous.count + 1 : 1;
        progress.weaknesses[item.dimension] = { dimension: item.dimension, count, day, next: item.next.slice(0, 270) };
      } else if (previous && independent) {
        previous.count = Math.max(0, previous.count - 1);
      }
    }
  }
}

export function report(session, progress, day) {
  const completion = session.daily && session.turns.length >= session.limit
    ? `\n\nMarked **${session.title}** done for ${session.daily.day}.` : '';
  if (!session.assessment) {
    return session.turns.length
      ? `Session ${session.id} ended with ${session.turns.length} recorded answer(s). Feedback is unavailable or could not be validated. Retry with /feedback ${session.id}.${completion}`
      : `Session ${session.id} ended before an answer was recorded. No assessment was made.`;
  }
  const rows = session.assessment.map(item => {
    if (!item.score) return `- **${item.dimension}** · unobserved · ${item.feedback}`;
    const topic = session.review ? ` · ${session.review.cards[item.turn - 1].title}` : '';
    return `- **${item.dimension}**${topic} · ${item.score}/4 · Answer ${item.turn}, “${item.quote}” · ${item.feedback}\n  Next ${item.next}`;
  });
  const coverage = session.review ? 'Evidence is recorded by question topic.' : readiness(progress, day);
  return `**Feedback · ${session.title}**\n${session.turns.length}/${session.limit} answers · ${session.hints} hints · ${coverage}\n\n${rows.join('\n')}\n\nSession ${session.id}.${completion}`;
}
