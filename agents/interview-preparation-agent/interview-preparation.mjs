#!/usr/bin/env node
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createInterviewPreparationAgent } from './src/agent.mjs';
import { initializeAssessmentRegistry } from './src/assessments.mjs';
import { initializeAssessmentEvidenceRegistry } from './src/assessment-evidence.mjs';
import { initializeInterviewFeedbackRegistry } from './src/interview-feedback.mjs';
import { initializeAdaptationRegistry } from './src/adaptations.mjs';
import { initializeFeedbackInferenceRegistry } from './src/feedback-inferences.mjs';
import { initializeReliabilityScheduler } from './src/reliability-scheduler.mjs';
import { initializeCampaignRegistry } from './src/campaigns.mjs';
import { initializeCompetencyProfile } from './src/competencies.mjs';
import { createCodexProvider, requireCodexLogin } from './src/model.mjs';
import { initializeMockRegistry } from './src/mocks.mjs';
import { initializeProfile } from './src/profile.mjs';
import { initializePlanRegistry } from './src/plans.mjs';
import { initializePracticeRegistry } from './src/practice.mjs';
import { initializeRequirementRegistry } from './src/requirements.mjs';
import { initializeResourceInspectionRegistry, initializeResourceRegistry } from './src/resources.mjs';
import { initializeScheduleRegistry, initializeTaskProgressRegistry } from './src/schedules.mjs';
import { initializeMemory } from './src/storage.mjs';
import { previewStorageRecovery, restoreStorageRecovery } from './src/storage-recovery.mjs';
import { previewTransportRecovery, restoreTransportRecovery, transportStateFile } from './src/transport.mjs';

const agentDir = path.dirname(fileURLToPath(import.meta.url));
const memoryDir = path.resolve(
  process.env.INTERVIEW_PREPARATION_MEMORY_DIR || path.join(agentDir, 'memory')
);
const command = process.argv[2] || 'help';

function output(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function argument(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function inputText() {
  const direct = argument('--message');
  if (direct !== undefined) return direct;
  const file = argument('--input');
  if (file) return readFile(path.resolve(file), 'utf8');
  let text = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) text += chunk;
  return text;
}

async function inputJson() {
  const direct = argument('--json');
  const file = argument('--input');
  if (direct === undefined && !file) throw new Error('Provide mutation data with --json or --input.');
  const source = direct !== undefined ? direct : await readFile(path.resolve(file), 'utf8');
  try {
    const value = JSON.parse(source);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw new Error('Mutation input must be a JSON object.');
  }
}

async function readJsonObject(file, label) {
  if (!file) throw new Error(`${label} file is required.`);
  try {
    const value = JSON.parse(await readFile(path.resolve(file), 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`${label} file was not found.`);
    throw new Error(`${label} file must contain one JSON object.`);
  }
}

async function main() {
  if (command === 'help') {
    return output({ commands: [
      'init',
      'transport:recovery:preview',
      'transport:recovery:restore --json JSON | --input FILE --confirm',
      'storage:recovery:preview --file NAME',
      'storage:recovery:restore --json JSON | --input FILE --confirm',
      'profile',
      'name:set --name NAME',
      'name:reset',
      'competency:profile',
      'competency:list [--module MODULE]',
      'competency:create --json JSON | --input FILE',
      'competency:update --id ID --json JSON | --input FILE',
      'competency:proficiency --id ID --json JSON | --input FILE --confirm',
      'evidence:list [--competency ID] [--type TYPE] [--include-inactive]',
      'evidence:add --json JSON | --input FILE',
      'evidence:correct --id ID --reason TEXT --json JSON | --input FILE',
      'evidence:remove --id ID --reason TEXT --confirm',
      'competency:audit',
      'requirement:registry',
      'requirement:list [--company COMPANY] [--key NORMALIZED_KEY] [--include-inactive]',
      'requirement:groups',
      'requirement:add --json JSON | --input FILE',
      'requirement:correct --id ID --reason TEXT --json JSON | --input FILE',
      'requirement:remove --id ID --reason TEXT --confirm',
      'requirement:conflict:add --json JSON | --input FILE',
      'requirement:conflict:resolve --id ID --resolution TEXT',
      'requirement:audit',
      'requirement:import --packet FILE --bindings FILE',
      'requirement:imports',
      'campaign:registry',
      'campaign:list [--status STATUS] [--type TYPE] [--include-archived]',
      'campaign:view --id ID',
      'context:retrieve --json JSON | --input FILE',
      'campaign:create --json JSON | --input FILE',
      'campaign:links --id ID --json JSON | --input FILE',
      'campaign:transition --id ID --status STATUS [--confirm]',
      'campaign:audit',
      'plan:registry',
      'plan:preview --json JSON | --input FILE',
      'plan:save --json JSON | --input FILE --confirm',
      'plan:list',
      'plan:view --id ID',
      'plan:audit',
      'practice:registry',
      'exercise:create --json JSON | --input FILE',
      'exercise:list [--module MODULE] [--campaign ID]',
      'diagnostic:preview --json JSON | --input FILE',
      'diagnostic:start --json JSON | --input FILE --confirm',
      'diagnostic:respond --session ID --json JSON | --input FILE',
      'diagnostic:complete --session ID',
      'diagnostic:list',
      'diagnostic:view --session ID',
      'practice:audit',
      'mock:registry',
      'rubric:create --json JSON | --input FILE',
      'rubric:list',
      'mock:preview --json JSON | --input FILE',
      'mock:start --json JSON | --input FILE --confirm',
      'mock:turn --session ID --json JSON | --input FILE',
      'mock:complete --session ID',
      'mock:list',
      'mock:interviewer-view --session ID',
      'mock:rubric-view --session ID',
      'mock:audit',
      'assessment:registry',
      'assessment:preview --json JSON | --input FILE',
      'assessment:save --json JSON | --input FILE --confirm',
      'assessment:list [--source TYPE] [--session ID]',
      'assessment:view --id ID',
      'assessment:audit',
      'assessment:evidence:registry',
      'assessment:evidence:preview --json JSON | --input FILE',
      'assessment:evidence:save --json JSON | --input FILE --confirm',
      'assessment:evidence:list [--assessment ID]',
      'assessment:evidence:audit',
      'feedback:registry',
      'feedback:preview --json JSON | --input FILE',
      'feedback:save --json JSON | --input FILE --confirm',
      'feedback:list [--campaign ID] [--company COMPANY] [--type TYPE]',
      'feedback:view --id ID',
      'feedback:audit',
      'adaptation:registry',
      'adaptation:preview --json JSON | --input FILE',
      'adaptation:decide --decision accepted|rejected --reason TEXT --json JSON | --input FILE --confirm',
      'adaptation:list [--status accepted|rejected] [--feedback ID]',
      'adaptation:strategies',
      'adaptation:plan-changes',
      'adaptation:audit',
      'feedback:inference:registry',
      'feedback:inference:preview --json JSON | --input FILE',
      'feedback:inference:save --json JSON | --input FILE --confirm',
      'feedback:inference:list [--feedback ID]',
      'feedback:classified-view --id ID',
      'feedback:inference:audit',
      'task-progress:registry',
      'task-progress:record --plan ID --task ID --json JSON | --input FILE',
      'task-progress:list [--plan ID] [--task ID]',
      'schedule:registry',
      'schedule:view [--campaigns ID,ID] [--include-completed] [--from DATE] [--to DATE]',
      'schedule:carry-forward:preview --json JSON | --input FILE',
      'schedule:carry-forward:save --json JSON | --input FILE --confirm',
      'schedule:carry-forward:list',
      'schedule:audit',
      'resource:registry',
      'resource:inspect --url URL --confirm',
      'resource:save --json JSON | --input FILE --confirm',
      'resource:list [--campaign ID] [--task ID] [--module MODULE] [--access STATUS] [--refresh-due DATE] [--limit NUMBER]',
      'resource:view --id ID',
      'resource:refresh --id ID --confirm',
      'resource:audit',
      'reliability:review --campaign ID [--inactivity-days NUMBER] [--at DATE]',
      'reassessment:preview --json JSON | --input FILE',
      'knowledge-refresh:preview --json JSON | --input FILE',
      'reliability-schedule:registry',
      'reliability-schedule:create --json JSON | --input FILE',
      'reliability-schedule:enable --id ID',
      'reliability-schedule:disable --id ID',
      'reliability-schedule:run [--max NUMBER]',
      'reliability-schedule:recover --id ID',
      'reliability-schedule:retry --id ID',
      'chat --message TEXT',
      'help'
    ] });
  }

  if (command === 'init') {
    const initialized = await initializeMemory(memoryDir);
    await initializeProfile(initialized.memoryDir);
    const competencyFile = await initializeCompetencyProfile(initialized.memoryDir);
    const requirementFile = await initializeRequirementRegistry(initialized.memoryDir, competencyFile);
    await initializeCampaignRegistry(initialized.memoryDir, competencyFile, requirementFile);
    await initializePlanRegistry(initialized.memoryDir);
    await initializePracticeRegistry(initialized.memoryDir);
    await initializeMockRegistry(initialized.memoryDir);
    await initializeAssessmentRegistry(initialized.memoryDir);
    await initializeAssessmentEvidenceRegistry(initialized.memoryDir);
    await initializeInterviewFeedbackRegistry(initialized.memoryDir);
    await initializeAdaptationRegistry(initialized.memoryDir);
    await initializeFeedbackInferenceRegistry(initialized.memoryDir);
    await initializeReliabilityScheduler(initialized.memoryDir);
    await initializeTaskProgressRegistry(initialized.memoryDir);
    await initializeScheduleRegistry(initialized.memoryDir);
    await initializeResourceRegistry(initialized.memoryDir);
    await initializeResourceInspectionRegistry(initialized.memoryDir);
    return output({ ready: true, memory_dir: initialized.memoryDir });
  }

  if (command === 'transport:recovery:preview') return output(await previewTransportRecovery(transportStateFile(memoryDir)));
  if (command === 'transport:recovery:restore') return output(await restoreTransportRecovery(transportStateFile(memoryDir), await inputJson(), { confirmed: process.argv.includes('--confirm') }));
  if (command === 'storage:recovery:preview') return output(await previewStorageRecovery(memoryDir, argument('--file')));
  if (command === 'storage:recovery:restore') return output(await restoreStorageRecovery(memoryDir, await inputJson(), { confirmed: process.argv.includes('--confirm') }));

  const needsProvider = command === 'chat';
  if (needsProvider) requireCodexLogin();
  const provider = needsProvider
    ? createCodexProvider({ agentDir })
    : { async answerGeneralQuestion() { throw new Error('Model provider is not enabled for this command.'); } };
  const agent = await createInterviewPreparationAgent({ agentDir, memoryDir, provider });

  if (command === 'profile') return output(await agent.getProfile());
  if (command === 'name:set') return output(await agent.setAgentName(argument('--name')));
  if (command === 'name:reset') return output(await agent.resetAgentName());
  if (command === 'competency:profile') return output(await agent.getCompetencyProfile());
  if (command === 'competency:list') return output(await agent.listCompetencies({ module: argument('--module') }));
  if (command === 'competency:create') return output(await agent.createCompetency(await inputJson()));
  if (command === 'competency:update') return output(await agent.updateCompetency(argument('--id'), await inputJson()));
  if (command === 'competency:proficiency') {
    return output(await agent.updateCompetencyProficiency(argument('--id'), await inputJson(), {
      confirmed: process.argv.includes('--confirm')
    }));
  }
  if (command === 'evidence:list') return output(await agent.listCompetencyEvidence({
    competencyId: argument('--competency'),
    evidenceType: argument('--type'),
    includeInactive: process.argv.includes('--include-inactive')
  }));
  if (command === 'evidence:add') return output(await agent.addCompetencyEvidence(await inputJson()));
  if (command === 'evidence:correct') {
    return output(await agent.correctCompetencyEvidence(
      argument('--id'), await inputJson(), argument('--reason')
    ));
  }
  if (command === 'evidence:remove') {
    return output(await agent.removeCompetencyEvidence(argument('--id'), {
      reason: argument('--reason'),
      confirmed: process.argv.includes('--confirm')
    }));
  }
  if (command === 'competency:audit') return output(await agent.listCompetencyAudit());
  if (command === 'requirement:registry') return output(await agent.getRequirementRegistry());
  if (command === 'requirement:list') return output(await agent.listRequirements({
    company: argument('--company'),
    normalizedKey: argument('--key'),
    includeInactive: process.argv.includes('--include-inactive')
  }));
  if (command === 'requirement:groups') return output(await agent.consolidateRequirements());
  if (command === 'requirement:add') return output(await agent.addRequirement(await inputJson()));
  if (command === 'requirement:correct') {
    return output(await agent.correctRequirement(argument('--id'), await inputJson(), argument('--reason')));
  }
  if (command === 'requirement:remove') {
    return output(await agent.removeRequirement(argument('--id'), {
      reason: argument('--reason'),
      confirmed: process.argv.includes('--confirm')
    }));
  }
  if (command === 'requirement:conflict:add') {
    return output(await agent.createRequirementConflict(await inputJson()));
  }
  if (command === 'requirement:conflict:resolve') {
    return output(await agent.resolveRequirementConflict(argument('--id'), argument('--resolution')));
  }
  if (command === 'requirement:audit') return output(await agent.listRequirementAudit());
  if (command === 'requirement:import') {
    const packet = await readJsonObject(argument('--packet'), 'Requirement packet');
    const bindings = await readJsonObject(argument('--bindings'), 'Requirement binding');
    return output(await agent.importRequirementPacket(packet, bindings));
  }
  if (command === 'requirement:imports') return output(await agent.listRequirementImports());
  if (command === 'campaign:registry') return output(await agent.getCampaignRegistry());
  if (command === 'campaign:list') return output(await agent.listCampaigns({
    status: argument('--status'),
    type: argument('--type'),
    includeArchived: process.argv.includes('--include-archived')
  }));
  if (command === 'campaign:view') return output(await agent.getCampaignView(argument('--id')));
  if (command === 'context:retrieve') return output(await agent.retrieveSelectiveContext(await inputJson()));
  if (command === 'campaign:create') return output(await agent.createCampaign(await inputJson()));
  if (command === 'campaign:links') {
    return output(await agent.updateCampaignLinks(argument('--id'), await inputJson()));
  }
  if (command === 'campaign:transition') {
    return output(await agent.transitionCampaign(argument('--id'), argument('--status'), {
      confirmed: process.argv.includes('--confirm')
    }));
  }
  if (command === 'campaign:audit') return output(await agent.listCampaignAudit());
  if (command === 'plan:registry') return output(await agent.getPlanRegistry());
  if (command === 'plan:preview') return output(await agent.previewPreparationPlan(await inputJson()));
  if (command === 'plan:save') {
    return output(await agent.savePreparationPlan(await inputJson(), {
      confirmed: process.argv.includes('--confirm')
    }));
  }
  if (command === 'plan:list') return output(await agent.listPreparationPlans());
  if (command === 'plan:view') return output(await agent.getPreparationPlan(argument('--id')));
  if (command === 'plan:audit') return output(await agent.listPlanAudit());
  if (command === 'practice:registry') return output(await agent.getPracticeRegistry());
  if (command === 'exercise:create') return output(await agent.createExercise(await inputJson()));
  if (command === 'exercise:list') return output(await agent.listExercises({ module: argument('--module'), campaignId: argument('--campaign') }));
  if (command === 'diagnostic:preview') return output(await agent.previewDiagnostic(await inputJson()));
  if (command === 'diagnostic:start') return output(await agent.startDiagnostic(await inputJson(), { confirmed: process.argv.includes('--confirm') }));
  if (command === 'diagnostic:respond') return output(await agent.submitDiagnosticResponse(argument('--session'), await inputJson()));
  if (command === 'diagnostic:complete') return output(await agent.completeDiagnostic(argument('--session')));
  if (command === 'diagnostic:list') return output(await agent.listDiagnosticSessions());
  if (command === 'diagnostic:view') return output(await agent.getDiagnosticSession(argument('--session')));
  if (command === 'practice:audit') return output(await agent.listPracticeAudit());
  if (command === 'mock:registry') return output(await agent.getMockRegistry());
  if (command === 'rubric:create') return output(await agent.createRubric(await inputJson()));
  if (command === 'rubric:list') return output(await agent.listRubrics());
  if (command === 'mock:preview') return output(await agent.previewMock(await inputJson()));
  if (command === 'mock:start') return output(await agent.startMock(await inputJson(), { confirmed: process.argv.includes('--confirm') }));
  if (command === 'mock:turn') return output(await agent.appendMockTurn(argument('--session'), await inputJson()));
  if (command === 'mock:complete') return output(await agent.completeMock(argument('--session')));
  if (command === 'mock:list') return output(await agent.listMockSessions());
  if (command === 'mock:interviewer-view') return output(await agent.getMockInterviewerView(argument('--session')));
  if (command === 'mock:rubric-view') return output(await agent.getMockRubricView(argument('--session')));
  if (command === 'mock:audit') return output(await agent.listMockAudit());
  if (command === 'assessment:registry') return output(await agent.getAssessmentRegistry());
  if (command === 'assessment:preview') return output(await agent.previewAssessment(await inputJson()));
  if (command === 'assessment:save') return output(await agent.saveAssessment(await inputJson(), { confirmed: process.argv.includes('--confirm') }));
  if (command === 'assessment:list') return output(await agent.listAssessments({ sourceType: argument('--source'), sessionId: argument('--session') }));
  if (command === 'assessment:view') return output(await agent.getAssessment(argument('--id')));
  if (command === 'assessment:audit') return output(await agent.listAssessmentAudit());
  if (command === 'assessment:evidence:registry') return output(await agent.getAssessmentEvidenceRegistry());
  if (command === 'assessment:evidence:preview') return output(await agent.previewAssessmentEvidence(await inputJson()));
  if (command === 'assessment:evidence:save') return output(await agent.saveAssessmentEvidence(await inputJson(), { confirmed: process.argv.includes('--confirm') }));
  if (command === 'assessment:evidence:list') return output(await agent.listAssessmentEvidence({ assessmentId: argument('--assessment') }));
  if (command === 'assessment:evidence:audit') return output(await agent.listAssessmentEvidenceAudit());
  if (command === 'feedback:registry') return output(await agent.getInterviewFeedbackRegistry());
  if (command === 'feedback:preview') return output(await agent.previewInterviewFeedback(await inputJson()));
  if (command === 'feedback:save') {
    return output(await agent.saveInterviewFeedback(await inputJson(), {
      confirmed: process.argv.includes('--confirm')
    }));
  }
  if (command === 'feedback:list') return output(await agent.listInterviewFeedback({
    campaignId: argument('--campaign'), company: argument('--company'), entryType: argument('--type')
  }));
  if (command === 'feedback:view') return output(await agent.getInterviewFeedback(argument('--id')));
  if (command === 'feedback:audit') return output(await agent.listInterviewFeedbackAudit());
  if (command === 'adaptation:registry') return output(await agent.getAdaptationRegistry());
  if (command === 'adaptation:preview') return output(await agent.previewAdaptation(await inputJson()));
  if (command === 'adaptation:decide') {
    return output(await agent.decideAdaptation(
      await inputJson(), argument('--decision'), argument('--reason'), { confirmed: process.argv.includes('--confirm') }
    ));
  }
  if (command === 'adaptation:list') return output(await agent.listAdaptations({
    status: argument('--status'), feedbackId: argument('--feedback')
  }));
  if (command === 'adaptation:strategies') return output(await agent.listAcceptedStrategies());
  if (command === 'adaptation:plan-changes') return output(await agent.listAcceptedPlanChanges());
  if (command === 'adaptation:audit') return output(await agent.listAdaptationAudit());
  if (command === 'feedback:inference:registry') return output(await agent.getFeedbackInferenceRegistry());
  if (command === 'feedback:inference:preview') return output(await agent.previewFeedbackInferences(await inputJson()));
  if (command === 'feedback:inference:save') {
    return output(await agent.saveFeedbackInferences(await inputJson(), {
      confirmed: process.argv.includes('--confirm')
    }));
  }
  if (command === 'feedback:inference:list') {
    return output(await agent.listFeedbackInferences({ feedbackId: argument('--feedback') }));
  }
  if (command === 'feedback:classified-view') return output(await agent.getClassifiedFeedbackView(argument('--id')));
  if (command === 'feedback:inference:audit') return output(await agent.listFeedbackInferenceAudit());
  if (command === 'task-progress:registry') return output(await agent.getTaskProgressRegistry());
  if (command === 'task-progress:record') {
    return output(await agent.recordTaskProgress(argument('--plan'), argument('--task'), await inputJson()));
  }
  if (command === 'task-progress:list') return output(await agent.listTaskProgress({
    planId: argument('--plan'), taskId: argument('--task')
  }));
  if (command === 'schedule:registry') return output(await agent.getScheduleRegistry());
  if (command === 'schedule:view') return output(await agent.getCombinedSchedule({
    campaignIds: argument('--campaigns')?.split(',').filter(Boolean),
    includeCompleted: process.argv.includes('--include-completed'),
    from: argument('--from'), to: argument('--to')
  }));
  if (command === 'schedule:carry-forward:preview') return output(await agent.previewCarryForward(await inputJson()));
  if (command === 'schedule:carry-forward:save') {
    return output(await agent.saveCarryForward(await inputJson(), { confirmed: process.argv.includes('--confirm') }));
  }
  if (command === 'schedule:carry-forward:list') return output(await agent.listCarryForwards());
  if (command === 'schedule:audit') return output(await agent.listScheduleAudit());
  if (command === 'resource:registry') return output(await agent.getResourceRegistry());
  if (command === 'resource:inspect') {
    return output(await agent.inspectResourceCandidate(argument('--url'), {
      confirmed: process.argv.includes('--confirm')
    }));
  }
  if (command === 'resource:save') {
    return output(await agent.approveInspectedResource(await inputJson(), {
      confirmed: process.argv.includes('--confirm')
    }));
  }
  if (command === 'resource:list') return output(await agent.listResources({
    campaignId: argument('--campaign'),
    taskId: argument('--task'),
    module: argument('--module'),
    accessStatus: argument('--access'),
    refreshDueAt: argument('--refresh-due'),
    limit: argument('--limit') === undefined ? 100 : Number(argument('--limit'))
  }));
  if (command === 'resource:view') return output(await agent.getResource(argument('--id')));
  if (command === 'resource:refresh') {
    return output(await agent.refreshResource(argument('--id'), {
      confirmed: process.argv.includes('--confirm')
    }));
  }
  if (command === 'resource:audit') return output(await agent.listResourceAudit());
  if (command === 'reliability:review') return output(await agent.reviewCampaignReliability({
    campaignId: argument('--campaign'),
    inactivityDays: argument('--inactivity-days') === undefined ? 30 : Number(argument('--inactivity-days')),
    at: argument('--at')
  }));
  if (command === 'reassessment:preview') return output(await agent.previewInactivityReassessment(await inputJson()));
  if (command === 'knowledge-refresh:preview') return output(await agent.previewKnowledgeRefresh(await inputJson()));
  if (command === 'reliability-schedule:registry') return output(await agent.getReliabilityScheduler());
  if (command === 'reliability-schedule:create') return output(await agent.configureReliabilitySchedule(await inputJson()));
  if (command === 'reliability-schedule:enable') return output(await agent.setReliabilityScheduleEnabled(argument('--id'), true));
  if (command === 'reliability-schedule:disable') return output(await agent.setReliabilityScheduleEnabled(argument('--id'), false));
  if (command === 'reliability-schedule:run') return output(await agent.runReliabilitySchedules({
    maxOccurrences: argument('--max') === undefined ? 5 : Number(argument('--max'))
  }));
  if (command === 'reliability-schedule:recover') return output(await agent.recoverInterruptedReliabilityOccurrence(argument('--id')));
  if (command === 'reliability-schedule:retry') return output(await agent.retryReliabilityOccurrence(argument('--id')));
  if (command === 'chat') return output({ response: await agent.reply(await inputText()) });

  throw new Error(`Unknown command: ${command}`);
}

main().catch(error => {
  process.stderr.write(`${JSON.stringify({ error: error.message })}\n`);
  process.exitCode = 1;
});
