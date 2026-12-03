import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { retrieveSelectiveContext } from '../src/selective-retrieval.mjs';
import {
  campaignRegistryFile,
  createCampaign,
  getCampaignView,
  initializeCampaignRegistry,
  listCampaignAudit,
  listCampaigns,
  readCampaignRegistry,
  transitionCampaign,
  updateCampaignLinks
} from '../src/campaigns.mjs';
import {
  createCompetency,
  initializeCompetencyProfile
} from '../src/competencies.mjs';
import {
  addRequirement,
  correctRequirement,
  initializeRequirementRegistry,
  removeRequirement
} from '../src/requirements.mjs';

async function fixture(t) {
  const memoryDir = await mkdtemp(path.join(os.tmpdir(), 'interview-preparation-campaigns-'));
  t.after(() => rm(memoryDir, { recursive: true, force: true }));
  const competencyFile = await initializeCompetencyProfile(memoryDir);
  const competency = await createCompetency(competencyFile, {
    module: 'backend-engineering', name: 'API design', aliases: []
  }, { at: '2026-12-02T05:00:00.000Z' });
  const requirementFile = await initializeRequirementRegistry(memoryDir, competencyFile);
  const general = await addRequirement(requirementFile, competencyFile, requirementInput(competency.id, null, 'General API design practice.'), {
    at: '2026-12-02T06:00:00.000Z'
  });
  const alpha = await addRequirement(requirementFile, competencyFile, requirementInput(competency.id, 'Synthetic Alpha', 'Design a compatible public API.'), {
    at: '2026-12-02T06:05:00.000Z'
  });
  const beta = await addRequirement(requirementFile, competencyFile, requirementInput(competency.id, 'Synthetic Beta', 'Explain public API compatibility.'), {
    at: '2026-12-02T06:10:00.000Z'
  });
  const gamma = await addRequirement(requirementFile, competencyFile, requirementInput(competency.id, 'Synthetic Gamma', 'Describe API evolution.'), {
    at: '2026-12-02T06:15:00.000Z'
  });
  const campaignFile = await initializeCampaignRegistry(memoryDir, competencyFile, requirementFile);
  return { memoryDir, competencyFile, competency, requirementFile, general, alpha, beta, gamma, campaignFile };
}

function requirementInput(competencyId, company, originalText) {
  return {
    original_text: originalText,
    normalization: { key: 'api-compatibility', method: 'owner_supplied', rationale: 'Synthetic shared mapping.' },
    scope: { company, role: 'Backend Engineer', level: 'Senior', stage: 'Technical interview' },
    source: {
      kind: 'owner', title: `${company || 'General'} synthetic note`, publisher: company,
      locator: null, retrieved_at: '2026-12-01T00:00:00.000Z'
    },
    confidence: 'medium',
    freshness: { observed_at: '2026-12-01T00:00:00.000Z', expires_at: '2027-03-01T00:00:00.000Z' },
    competency_ids: [competencyId],
    uncertainty: 'Synthetic fixture.'
  };
}

function campaignInput(type, companies, requirementIds, competencyIds) {
  return {
    name: `${type} synthetic campaign`,
    type,
    companies,
    role: 'Backend Engineer',
    level: 'Senior',
    requirement_ids: requirementIds,
    competency_ids: competencyIds
  };
}

test('initializes an empty versioned campaign registry', async t => {
  const { memoryDir, competencyFile, requirementFile, campaignFile } = await fixture(t);
  assert.equal(campaignFile, campaignRegistryFile(memoryDir));
  const registry = await readCampaignRegistry(campaignFile, competencyFile, requirementFile);
  assert.equal(registry.version, 1);
  assert.deepEqual(registry.campaigns, []);
});

test('rejects a known unreadable audit log before changing the campaign registry', async t => {
  const { memoryDir, competencyFile, competency, requirementFile, general, campaignFile } = await fixture(t);
  await mkdir(path.join(memoryDir, 'campaign-audit.jsonl'));
  await assert.rejects(createCampaign(campaignFile, competencyFile, requirementFile,
    campaignInput('general', [], [general.id], [competency.id])));
  const registry = await readCampaignRegistry(campaignFile, competencyFile, requirementFile);
  assert.equal(registry.campaigns.length, 0);
});

test('enforces general, single-company, and multi-company scope invariants', async t => {
  const { competencyFile, competency, requirementFile, general, alpha, beta, campaignFile } = await fixture(t);
  await assert.rejects(createCampaign(campaignFile, competencyFile, requirementFile,
    campaignInput('general', ['Synthetic Alpha'], [general.id], [competency.id])), /cannot have companies/);
  await assert.rejects(createCampaign(campaignFile, competencyFile, requirementFile,
    campaignInput('single_company', ['Synthetic Alpha', 'Synthetic Beta'], [alpha.id], [competency.id])), /exactly one/);
  await assert.rejects(createCampaign(campaignFile, competencyFile, requirementFile,
    campaignInput('multi_company', ['Synthetic Alpha'], [alpha.id], [competency.id])), /at least two/);
  await assert.rejects(createCampaign(campaignFile, competencyFile, requirementFile,
    campaignInput('single_company', ['Synthetic Alpha'], [beta.id], [competency.id])), /outside the campaign company scope/);
  await assert.rejects(createCampaign(campaignFile, competencyFile, requirementFile,
    campaignInput('single_company', ['Synthetic Alpha'], [alpha.id], [])), /must include linked competency/);

  const generalCampaign = await createCampaign(campaignFile, competencyFile, requirementFile,
    campaignInput('general', [], [general.id], [competency.id]), { at: '2026-12-02T07:00:00.000Z' });
  const single = await createCampaign(campaignFile, competencyFile, requirementFile,
    campaignInput('single_company', ['Synthetic Alpha'], [general.id, alpha.id], [competency.id]),
    { at: '2026-12-02T07:05:00.000Z' });
  assert.equal(generalCampaign.type, 'general');
  assert.equal(single.type, 'single_company');
});

test('keeps campaign views isolated while exposing genuine shared work', async t => {
  const { competencyFile, competency, requirementFile, general, alpha, beta, gamma, campaignFile } = await fixture(t);
  const campaign = await createCampaign(campaignFile, competencyFile, requirementFile,
    campaignInput(
      'multi_company',
      ['Synthetic Alpha', 'Synthetic Beta'],
      [general.id, alpha.id, beta.id],
      [competency.id]
    ), { at: '2026-12-02T07:00:00.000Z' });
  const view = await getCampaignView(campaignFile, competencyFile, requirementFile, campaign.id);
  assert.deepEqual(view.requirements.map(item => item.id).sort(), [general.id, alpha.id, beta.id].sort());
  assert.ok(!view.requirements.some(item => item.id === gamma.id));
  assert.deepEqual(view.shared.general_requirement_ids, [general.id]);
  assert.deepEqual(view.shared.competency_ids, [competency.id]);
  assert.equal(view.shared.requirement_groups.length, 1);
  assert.deepEqual(view.shared.requirement_groups[0].companies, ['Synthetic Alpha', 'Synthetic Beta']);
  assert.deepEqual(view.company_specific, [
    { company: 'Synthetic Alpha', requirement_ids: [alpha.id], competency_ids: [competency.id] },
    { company: 'Synthetic Beta', requirement_ids: [beta.id], competency_ids: [competency.id] }
  ]);
});

test('explicit campaign views remain isolated through completion, reopening, and archival', async t => {
  const { competencyFile, competency, requirementFile, alpha, beta, campaignFile } = await fixture(t);
  const selected = await createCampaign(campaignFile, competencyFile, requirementFile,
    campaignInput('single_company', ['Synthetic Alpha'], [alpha.id], [competency.id]));
  const unrelated = await createCampaign(campaignFile, competencyFile, requirementFile,
    campaignInput('single_company', ['Synthetic Beta'], [beta.id], [competency.id]));
  const transition = (campaign, status, options = {}) =>
    transitionCampaign(campaignFile, competencyFile, requirementFile, campaign.id, status, options);
  const assertSelectedView = async status => {
    const view = await getCampaignView(campaignFile, competencyFile, requirementFile, selected.id);
    assert.equal(view.campaign.status, status);
    assert.deepEqual(view.requirements.map(item => item.id), [alpha.id]);
    assert.ok(!JSON.stringify(view).includes(beta.id));
    assert.ok(!JSON.stringify(view).includes(unrelated.id));
  };

  await transition(selected, 'active');
  await transition(unrelated, 'active');
  await assertSelectedView('active');
  await transition(selected, 'completed');
  await assertSelectedView('completed');
  await transition(selected, 'active');
  await assertSelectedView('active');
  await transition(selected, 'archived', { confirmed: true });
  await assertSelectedView('archived');
  assert.deepEqual((await listCampaigns(campaignFile, competencyFile, requirementFile)).map(item => item.id), [unrelated.id]);
  await assert.rejects(transition(selected, 'active'), /cannot transition from archived to active/);
});

test('bounded retrieval selects only the intended campaign across lifecycle transitions', async t => {
  const state = await fixture(t);
  const { campaignFile, competencyFile, requirementFile, competency, alpha, beta } = state;
  const selected = await createCampaign(campaignFile, competencyFile, requirementFile, campaignInput('single_company', ['Synthetic Alpha'], [alpha.id], [competency.id]));
  const other = await createCampaign(campaignFile, competencyFile, requirementFile, campaignInput('single_company', ['Synthetic Beta'], [beta.id], [competency.id]));
  const files = { campaignFile, competencyFile, requirementFile };
  const retrieve = options => retrieveSelectiveContext(files, { limits: { files: 3, records: 10, excerpt_chars: 8 }, ...options });
  await transitionCampaign(campaignFile, competencyFile, requirementFile, selected.id, 'active');
  let result = await retrieve({});
  assert.equal(result.campaign.id, selected.id);
  assert.equal(result.files_read, 3);
  assert.equal(result.requirements[0].text.length, 8);
  assert.ok(!JSON.stringify(result).includes(beta.id));
  assert.equal((await retrieve({ modules: ['system-design'] })).requirements.length, 0);
  assert.equal((await retrieve({ stages: ['Other stage'] })).requirements.length, 0);
  assert.equal((await retrieve({ limits: { files: 3, records: 1 } })).competencies.length, 0);
  await transitionCampaign(campaignFile, competencyFile, requirementFile, other.id, 'active');
  await assert.rejects(retrieve({}), /exactly one campaign/);
  await transitionCampaign(campaignFile, competencyFile, requirementFile, selected.id, 'completed');
  assert.equal((await retrieve({})).campaign.id, other.id);
  assert.equal((await retrieve({ campaign_id: selected.id })).campaign.status, 'completed');
  await transitionCampaign(campaignFile, competencyFile, requirementFile, selected.id, 'active');
  assert.equal((await retrieve({ campaign_id: selected.id })).campaign.status, 'active');
  await transitionCampaign(campaignFile, competencyFile, requirementFile, selected.id, 'archived', { confirmed: true });
  assert.equal((await retrieve({ campaign_id: selected.id })).campaign.status, 'archived');
  await assert.rejects(retrieve({ limits: { files: 8 } }), /files limit/);
  await assert.rejects(retrieve({ campaign_id: '../other' }), /Campaign ID/);
});

test('resolves corrected requirement links and surfaces removed links as unavailable', async t => {
  const { competencyFile, competency, requirementFile, alpha, campaignFile } = await fixture(t);
  const campaign = await createCampaign(campaignFile, competencyFile, requirementFile,
    campaignInput('single_company', ['Synthetic Alpha'], [alpha.id], [competency.id]),
    { at: '2026-12-02T07:00:00.000Z' });
  const correction = await correctRequirement(
    requirementFile,
    competencyFile,
    alpha.id,
    requirementInput(competency.id, 'Synthetic Alpha', 'Corrected synthetic API requirement.'),
    'Synthetic correction.',
    { at: '2026-12-02T07:10:00.000Z' }
  );
  const activated = await transitionCampaign(campaignFile, competencyFile, requirementFile, campaign.id, 'active', {
    at: '2026-12-02T07:15:00.000Z'
  });
  assert.equal(activated.status, 'active');
  let view = await getCampaignView(campaignFile, competencyFile, requirementFile, campaign.id);
  assert.deepEqual(view.requirements.map(item => item.id), [correction.replacement.id]);
  await removeRequirement(requirementFile, competencyFile, correction.replacement.id, {
    reason: 'Synthetic removal.', confirmed: true, at: '2026-12-02T07:20:00.000Z'
  });
  view = await getCampaignView(campaignFile, competencyFile, requirementFile, campaign.id);
  assert.deepEqual(view.requirements, []);
  assert.deepEqual(view.unavailable_requirement_ids, [alpha.id]);
});

test('enforces lifecycle transitions, confirmed archival, and restart-safe audit history', async t => {
  const { competencyFile, competency, requirementFile, alpha, beta, campaignFile } = await fixture(t);
  const campaign = await createCampaign(campaignFile, competencyFile, requirementFile,
    campaignInput('multi_company', ['Synthetic Alpha', 'Synthetic Beta'], [alpha.id, beta.id], [competency.id]),
    { at: '2026-12-02T07:00:00.000Z' });
  await transitionCampaign(campaignFile, competencyFile, requirementFile, campaign.id, 'active', {
    at: '2026-12-02T07:05:00.000Z'
  });
  await transitionCampaign(campaignFile, competencyFile, requirementFile, campaign.id, 'paused', {
    at: '2026-12-02T07:10:00.000Z'
  });
  await updateCampaignLinks(campaignFile, competencyFile, requirementFile, campaign.id, {
    requirement_ids: [alpha.id, beta.id], competency_ids: [competency.id]
  }, { at: '2026-12-02T07:15:00.000Z' });
  await transitionCampaign(campaignFile, competencyFile, requirementFile, campaign.id, 'active', {
    at: '2026-12-02T07:20:00.000Z'
  });
  await transitionCampaign(campaignFile, competencyFile, requirementFile, campaign.id, 'completed', {
    at: '2026-12-02T07:25:00.000Z'
  });
  await assert.rejects(transitionCampaign(campaignFile, competencyFile, requirementFile, campaign.id, 'archived'),
    /explicit confirmation/);
  const archived = await transitionCampaign(campaignFile, competencyFile, requirementFile, campaign.id, 'archived', {
    confirmed: true, at: '2026-12-02T07:30:00.000Z'
  });
  assert.equal(archived.status, 'archived');
  assert.equal((await listCampaigns(campaignFile, competencyFile, requirementFile)).length, 0);
  assert.equal((await listCampaigns(campaignFile, competencyFile, requirementFile, { includeArchived: true })).length, 1);
  await assert.rejects(updateCampaignLinks(campaignFile, competencyFile, requirementFile, campaign.id, {
    requirement_ids: [], competency_ids: []
  }), /Archived campaigns cannot be changed/);
  assert.equal((await readCampaignRegistry(campaignFile, competencyFile, requirementFile)).campaigns[0].status, 'archived');
  assert.deepEqual((await listCampaignAudit(campaignFile)).map(event => event.action), [
    'campaign.created', 'campaign.transitioned', 'campaign.transitioned', 'campaign.links_updated',
    'campaign.transitioned', 'campaign.transitioned', 'campaign.transitioned'
  ]);
});
