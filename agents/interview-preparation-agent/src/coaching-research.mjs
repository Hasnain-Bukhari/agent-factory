import { inspectResourceCandidate } from './resource-inspector.mjs';

const SECTION_STOP = new Set(['and', 'the', 'for', 'using', 'with', 'how', 'from', 'what', 'learn', 'best', 'resources', 'documentation']);
const terms = value => value.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.filter(term => !SECTION_STOP.has(term)) || [];
const safeLabel = value => value.replace(/[\[\]<>\\]/g, '');
export const readingLink = item => `[${safeLabel(item.section)}](<${item.url}>)`;

function covers(query, item) {
  const target = [...new Set(terms(query).filter(term => term.length >= 3))];
  const text = `${item.section} ${item.host} ${item.excerpt}`.toLowerCase();
  return !target.length || target.filter(term => text.includes(term.slice(0, 6))).length >= Math.min(2, target.length);
}

function sectionMatch(sections, label, url) {
  const anchor = new URL(url).hash;
  const candidates = sections.filter(item => item.excerpt);
  if (anchor) {
    const selected = candidates.find(item => new URL(item.locator).hash === anchor);
    if (selected) return selected;
    if (!label) return null;
  }
  const target = terms(label);
  if (!target.length) return candidates[0];
  return candidates.find(item => {
    const actual = terms(item.label);
    return target.filter(term => actual.includes(term)).length >= Math.min(target.length, Math.max(2, Math.ceil(target.length * 0.7)));
  });
}

export async function checkReading(candidate, day, inspect = inspectResourceCandidate) {
  const requested = new URL(candidate.url);
  let sections = [];
  const result = await inspect(requested.href, {
    confirmed: true, timeoutMs: 5000,
    onPreview: excerpts => { sections = excerpts; }
  });
  const match = sectionMatch(sections, candidate.section, requested.href);
  if (!match) throw new Error('The requested section supplied no readable matching text.');
  return {
    status: 'verified', url: match.locator, section: match.label,
    host: result.publisher_host, day, excerpt: match.excerpt, digest: result.content_sha256
  };
}

export async function researchReadings({ query, topic, day, ask, inspect, direct = false }) {
  let candidates = direct ? [{ url: query, section: '' }] : [];
  if (!direct) {
    const discovery = await ask('research', { publicQuery: query });
    candidates = [
      ...(topic?.source ? [{ url: topic.source.url, section: topic.source.section }] : []),
      ...(discovery?.candidates || [])
    ];
  }
  const unique = [...new Map(candidates.map(candidate => [candidate.url, candidate])).values()].slice(0, 4);
  const checked = await Promise.allSettled(unique.map(async candidate => {
    const item = await checkReading(candidate, day, inspect);
    if (!direct && candidate.url !== topic?.source?.url && !covers(query, item)) throw new Error('The retrieved passage did not match the research query.');
    return item;
  }));
  return {
    sources: checked.filter(item => item.status === 'fulfilled').map(item => item.value).filter(
      (item, index, all) => all.findIndex(other => other.url === item.url) === index
    ),
    unavailable: unique.length - checked.filter(item => item.status === 'fulfilled').length,
    searched: !direct && candidates.length > (topic?.source ? 1 : 0)
  };
}

// Only runtime-verified links are rendered. Text from a retrieved page never becomes a model instruction.
export function renderReadings(result, query) {
  if (!result.sources.length) {
    return `No section could be verified for "${query}". Public search, network access or readable source content may be unavailable. Try /source with a public documentation page or use the local exercise in /learn.`;
  }
  const sections = result.sources.map(item => {
    const visible = item.excerpt.replace(/https?:\/\/\S+|www\.\S+/gi, '[link in source]').replace(/[\[\]<>]/g, '');
    return `${readingLink(item)} · ${item.host} · opened ${item.day}\n> ${visible.split(/\s+/).slice(0, 22).join(' ')}…`;
  });
  if (result.unavailable) sections.push(`${result.unavailable} candidate(s) could not be verified. Pages, videos and papers without readable text need a text version or transcript.`);
  if (!result.searched && result.sources.length === 1) sections.push('One page was inspected directly.');
  return sections.join('\n\n');
}
