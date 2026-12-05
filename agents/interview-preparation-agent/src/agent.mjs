import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { loadRelevantSkill } from './skills.mjs';
import {
  createCampaign,
  getCampaignView,
  initializeCampaignRegistry,
  listCampaignAudit,
  listCampaigns,
  readCampaignRegistry,
  transitionCampaign,
  updateCampaignLinks
} from './campaigns.mjs';
import {
  addCompetencyEvidence,
  correctCompetencyEvidence,
  createCompetency,
  initializeCompetencyProfile,
  listCompetencies,
  listCompetencyAudit,
  listCompetencyEvidence,
  readCompetencyProfile,
  removeCompetencyEvidence,
  updateCompetency,
  updateCompetencyProficiency
} from './competencies.mjs';
import {
  DEFAULT_AGENT_NAME,
  initializeProfile,
  readProfile,
  resetAgentName,
  setAgentName
} from './profile.mjs';
import {
  getPreparationPlan,
  initializePlanRegistry,
  listPlanAudit,
  listPreparationPlans,
  previewPreparationPlan,
  readPlanRegistry,
  savePreparationPlan
} from './plans.mjs';
import {
  appendMockTurn,
  completeMock,
  createRubric,
  getMockInterviewerView,
  getMockRubricView,
  initializeMockRegistry,
  listMockAudit,
  listMockSessions,
  listRubrics,
  previewMock,
  readMockRegistry,
  startMock
} from './mocks.mjs';
import {
  completeDiagnostic,
  createExercise,
  getDiagnosticSession,
  initializePracticeRegistry,
  listDiagnosticSessions,
  listExercises,
  listPracticeAudit,
  previewDiagnostic,
  readPracticeRegistry,
  startDiagnostic,
  submitDiagnosticResponse
} from './practice.mjs';
import {
  getAssessment,
  initializeAssessmentRegistry,
  listAssessmentAudit,
  listAssessments,
  previewAssessment,
  readAssessmentRegistry,
  saveAssessment
} from './assessments.mjs';
import {
  initializeAssessmentEvidenceRegistry,
  listAssessmentEvidence,
  listAssessmentEvidenceAudit,
  previewAssessmentEvidence,
  readAssessmentEvidenceRegistry,
  saveAssessmentEvidence
} from './assessment-evidence.mjs';
import {
  getInterviewFeedback,
  initializeInterviewFeedbackRegistry,
  listInterviewFeedback,
  listInterviewFeedbackAudit,
  previewInterviewFeedback,
  readInterviewFeedbackRegistry,
  saveInterviewFeedback
} from './interview-feedback.mjs';
import {
  decideAdaptation,
  initializeAdaptationRegistry,
  listAcceptedPlanChanges,
  listAcceptedStrategies,
  listAdaptationAudit,
  listAdaptations,
  previewAdaptation,
  readAdaptationRegistry
} from './adaptations.mjs';
import {
  getClassifiedFeedbackView,
  initializeFeedbackInferenceRegistry,
  listFeedbackInferenceAudit,
  listFeedbackInferences,
  previewFeedbackInferences,
  readFeedbackInferenceRegistry,
  saveFeedbackInferences
} from './feedback-inferences.mjs';
import {
  addRequirement,
  consolidateRequirements,
  correctRequirement,
  createRequirementConflict,
  importRequirementPacket,
  initializeRequirementRegistry,
  listRequirementAudit,
  listRequirementImports,
  listRequirements,
  readRequirementRegistry,
  removeRequirement,
  resolveRequirementConflict
} from './requirements.mjs';
import {
  approveInspectedResource,
  getResource,
  initializeResourceInspectionRegistry,
  initializeResourceRegistry,
  inspectAndRecordResourceCandidate,
  listResourceAudit,
  listResources,
  readResourceRegistry,
  refreshResource
} from './resources.mjs';
import {
  getCombinedSchedule,
  initializeScheduleRegistry,
  initializeTaskProgressRegistry,
  listCarryForwards,
  listScheduleAudit,
  listTaskProgress,
  previewCarryForward,
  readScheduleRegistry,
  readTaskProgressRegistry,
  recordTaskProgress,
  saveCarryForward
} from './schedules.mjs';
import {
  previewInactivityReassessment,
  previewKnowledgeRefresh,
  reviewCampaignReliability
} from './reliability.mjs';
import {
  configureReliabilitySchedule, initializeReliabilityScheduler, readReliabilityScheduler,
  recoverInterruptedReliabilityOccurrence, retryReliabilityOccurrence, runReliabilitySchedules,
  setReliabilityScheduleEnabled
} from './reliability-scheduler.mjs';
import { initializeMemory } from './storage.mjs';
import { retrieveSelectiveContext } from './selective-retrieval.mjs';
import { createCoaching } from './coaching.mjs';
import { dateOffset } from './coaching-plan.mjs';

function validateMessage(value) {
  if (typeof value !== 'string') throw new TypeError('Message must be text.');
  const message = value.trim();
  if (!message) throw new Error('Message is required.');
  if (message.length > 20_000) throw new Error('Message must be 20,000 characters or fewer.');
  return message;
}

const UNSUPPORTED_CHAT_ACTION = /^(?:please\s+)?(?:archive|delete|remove|send|publish|submit|save|apply|approve|reject|refresh)\b/i;
const ACTION_REPLY = 'That change requires a reviewed local command. No state was changed or external action taken.';

function asksForUnsupportedAction(message) {
  return UNSUPPORTED_CHAT_ACTION.test(message);
}

export function identityRequest(message) {
  if (/^(?:what(?:'s| is)|tell me) your name\??$/i.test(message) || /^who are you\??$/i.test(message)) {
    return { kind: 'get' };
  }
  if (/^(?:reset|restore) your name(?: to (?:the )?default)?[.!]?$/i.test(message)) {
    return { kind: 'reset' };
  }
  const match = message.match(/^(?:please\s+)?(?:set|change) your name to\s+(.+?)[.!]?$/i)
    || message.match(/^(?:please\s+)?call yourself\s+(.+?)[.!]?$/i)
    || message.match(/^your name is\s+(.+?)[.!]?$/i);
  return match ? { kind: 'set', name: match[1].trim() } : null;
}

export async function createInterviewPreparationAgent({ agentDir, memoryDir, provider, coachingOptions, chatOnly = false } = {}) {
  if (!agentDir || !memoryDir) throw new Error('agentDir and memoryDir are required.');
  if (!provider || typeof provider.answerGeneralQuestion !== 'function') {
    throw new Error('A model provider with answerGeneralQuestion is required.');
  }

  const directories = await initializeMemory(memoryDir);
  const profileFile = await initializeProfile(directories.memoryDir);
  const root = directories.memoryDir;
  let core;
  let schedule;
  const coreFiles = () => core ??= (async () => {
    const competencyFile = await initializeCompetencyProfile(root);
    const requirementFile = await initializeRequirementRegistry(root, competencyFile);
    const campaignFile = await initializeCampaignRegistry(root, competencyFile, requirementFile);
    return { competencyFile, requirementFile, campaignFile };
  })();
  const scheduleFiles = () => schedule ??= Promise.all([
    initializePlanRegistry(root), initializeTaskProgressRegistry(root), initializeScheduleRegistry(root)
  ]);
  const policy = await readFile(path.join(agentDir, 'AGENT.md'), 'utf8');
  const coach = createCoaching({
    agentDir, memoryDir: root, provider, policy,
    async legacySchedule(day) {
      const [{ campaignFile, competencyFile, requirementFile }, [planFile, progressFile, scheduleFile]] =
        await Promise.all([coreFiles(), scheduleFiles()]);
      return getCombinedSchedule(planFile, progressFile, scheduleFile, campaignFile, competencyFile, requirementFile, {
        to: `${dateOffset(day, 3)}T00:00:00.000Z`
      });
    },
    ...coachingOptions
  });

  async function reply(value, scope = 'local') {
    const message = validateMessage(value);
    if (/^campaign:/i.test(message)) {
      const match = /^campaign:(\S+)\s+([\s\S]+)$/i.exec(message);
      if (!match) return 'Provide a campaign ID and a question, for example: campaign:CAMPAIGN_ID How should I prepare?';
      if (asksForUnsupportedAction(match[2].trim())) return ACTION_REPLY;
      if (typeof provider.answerCampaignQuestion !== 'function') throw new Error('Campaign question provider is unavailable.');
      const context = await retrieveSelectiveContext(await coreFiles(), {
        campaign_id: match[1], limits: { files: 3, records: 20, excerpt_chars: 300, age_days: 180 }
      });
      const now = Date.parse(context.as_of);
      const isCurrent = expiry => expiry !== null && Date.parse(expiry) > now;
      const freshRequirements = context.requirements.filter(item => Date.parse(item.observed_at) <= now && isCurrent(item.expires_at));
      const linked = new Set(freshRequirements.flatMap(item => item.competency_ids));
      const freshCompetencies = context.competencies.filter(item => linked.has(item.id) && (item.proficiency === 'unassessed' || (item.assessed_at !== null && Date.parse(item.assessed_at) <= now && isCurrent(item.expires_at))));
      const omitted = freshRequirements.length !== context.requirements.length || freshCompetencies.length !== context.competencies.length;
      const bounded = { ...context, requirements: freshRequirements, competencies: freshCompetencies };
      if (!freshRequirements.length) return 'There are no current, dated requirements in the selected campaign context. Please review or update them before requesting personalized guidance.';
      const profile = await readProfile(profileFile);
      const question = validateMessage(match[2]);
      const skill = await loadRelevantSkill(agentDir, question);
      const response = await provider.answerCampaignQuestion({ policy, profile, message: question, context: bounded, skill });
      if (typeof response !== 'string' || !response.trim()) throw new Error('Model provider returned an empty response.');
      return `Based on limited campaign context${omitted ? ' (stale or undated records omitted)' : ''}; session history and feedback were not consulted.\n\n${response.trim()}`;
    }
    const identity = identityRequest(message);
    if (identity?.kind === 'get') {
      const profile = await readProfile(profileFile);
      return `I’m ${profile.agent_name}, your interview-preparation companion.`;
    }
    if (identity?.kind === 'set') {
      const profile = await setAgentName(profileFile, identity.name);
      return `My name is now ${profile.agent_name}.`;
    }
    if (identity?.kind === 'reset') {
      await resetAgentName(profileFile);
      return `My name is now ${DEFAULT_AGENT_NAME}.`;
    }

    if (asksForUnsupportedAction(message)) return ACTION_REPLY;

    if (scope !== 'local' && !/^channel-[0-9a-f]{64}$/.test(scope)) throw new Error('Invalid coaching conversation scope.');
    const coached = await coach(message, scope);
    if (coached !== null) return coached;

    const profile = await readProfile(profileFile);
    const skill = await loadRelevantSkill(agentDir, message);
    const response = await provider.answerGeneralQuestion({ policy, profile, message, skill });
    if (typeof response !== 'string' || !response.trim()) {
      throw new Error('Model provider returned an empty response.');
    }
    return response.trim();
  }

  if (chatOnly) return { reply };
  const [{ competencyFile, requirementFile, campaignFile }, [planFile, progressFile, scheduleFile]] =
    await Promise.all([coreFiles(), scheduleFiles()]);
  const practiceFile = await initializePracticeRegistry(directories.memoryDir);
  const mockFile = await initializeMockRegistry(directories.memoryDir);
  const assessmentFile = await initializeAssessmentRegistry(directories.memoryDir);
  const assessmentEvidenceFile = await initializeAssessmentEvidenceRegistry(directories.memoryDir);
  const interviewFeedbackFile = await initializeInterviewFeedbackRegistry(directories.memoryDir);
  const adaptationFile = await initializeAdaptationRegistry(directories.memoryDir);
  const feedbackInferenceFile = await initializeFeedbackInferenceRegistry(directories.memoryDir);
  const resourceFile = await initializeResourceRegistry(directories.memoryDir);
  const resourceInspectionFile = await initializeResourceInspectionRegistry(directories.memoryDir);
  const reliabilitySchedulerFile = await initializeReliabilityScheduler(directories.memoryDir);

  return {
    getProfile() {
      return readProfile(profileFile);
    },

    setAgentName(value) {
      return setAgentName(profileFile, value);
    },

    resetAgentName() {
      return resetAgentName(profileFile);
    },

    getCompetencyProfile() {
      return readCompetencyProfile(competencyFile);
    },

    listCompetencies(options) {
      return listCompetencies(competencyFile, options);
    },

    listCompetencyEvidence(options) {
      return listCompetencyEvidence(competencyFile, options);
    },

    listCompetencyAudit() {
      return listCompetencyAudit(competencyFile);
    },

    createCompetency(input, options) {
      return createCompetency(competencyFile, input, options);
    },

    updateCompetency(competencyId, input, options) {
      return updateCompetency(competencyFile, competencyId, input, options);
    },

    addCompetencyEvidence(input, options) {
      return addCompetencyEvidence(competencyFile, input, options);
    },

    correctCompetencyEvidence(evidenceId, replacement, reason, options) {
      return correctCompetencyEvidence(competencyFile, evidenceId, replacement, reason, options);
    },

    removeCompetencyEvidence(evidenceId, options) {
      return removeCompetencyEvidence(competencyFile, evidenceId, options);
    },

    updateCompetencyProficiency(competencyId, input, options) {
      return updateCompetencyProficiency(competencyFile, competencyId, input, options);
    },

    getRequirementRegistry() {
      return readRequirementRegistry(requirementFile, competencyFile);
    },

    listRequirements(options) {
      return listRequirements(requirementFile, competencyFile, options);
    },

    consolidateRequirements() {
      return consolidateRequirements(requirementFile, competencyFile);
    },

    addRequirement(input, options) {
      return addRequirement(requirementFile, competencyFile, input, options);
    },

    correctRequirement(requirementId, replacement, reason, options) {
      return correctRequirement(requirementFile, competencyFile, requirementId, replacement, reason, options);
    },

    removeRequirement(requirementId, options) {
      return removeRequirement(requirementFile, competencyFile, requirementId, options);
    },

    createRequirementConflict(input, options) {
      return createRequirementConflict(requirementFile, competencyFile, input, options);
    },

    resolveRequirementConflict(conflictId, resolution, options) {
      return resolveRequirementConflict(requirementFile, competencyFile, conflictId, resolution, options);
    },

    listRequirementAudit() {
      return listRequirementAudit(requirementFile);
    },

    importRequirementPacket(packet, bindings, options) {
      return importRequirementPacket(requirementFile, competencyFile, packet, bindings, options);
    },

    listRequirementImports() {
      return listRequirementImports(requirementFile, competencyFile);
    },

    getCampaignRegistry() {
      return readCampaignRegistry(campaignFile, competencyFile, requirementFile);
    },

    listCampaigns(options) {
      return listCampaigns(campaignFile, competencyFile, requirementFile, options);
    },

    getCampaignView(campaignId) {
      return getCampaignView(campaignFile, competencyFile, requirementFile, campaignId);
    },

    retrieveSelectiveContext(options) {
      return retrieveSelectiveContext({ campaignFile, competencyFile, requirementFile, practiceFile, mockFile, feedbackFile: interviewFeedbackFile, resourceFile }, options);
    },

    createCampaign(input, options) {
      return createCampaign(campaignFile, competencyFile, requirementFile, input, options);
    },

    updateCampaignLinks(campaignId, input, options) {
      return updateCampaignLinks(campaignFile, competencyFile, requirementFile, campaignId, input, options);
    },

    transitionCampaign(campaignId, status, options) {
      return transitionCampaign(campaignFile, competencyFile, requirementFile, campaignId, status, options);
    },

    listCampaignAudit() {
      return listCampaignAudit(campaignFile);
    },

    getPlanRegistry() {
      return readPlanRegistry(planFile);
    },

    previewPreparationPlan(input, options) {
      return previewPreparationPlan(campaignFile, competencyFile, requirementFile, input, options);
    },

    savePreparationPlan(proposal, options) {
      return savePreparationPlan(planFile, campaignFile, competencyFile, requirementFile, proposal, options);
    },

    listPreparationPlans() {
      return listPreparationPlans(planFile);
    },

    getPreparationPlan(planId) {
      return getPreparationPlan(planFile, planId);
    },

    listPlanAudit() {
      return listPlanAudit(planFile);
    },

    getPracticeRegistry() {
      return readPracticeRegistry(practiceFile);
    },

    createExercise(input, options) {
      return createExercise(practiceFile, campaignFile, competencyFile, requirementFile, input, options);
    },

    listExercises(options) {
      return listExercises(practiceFile, options);
    },

    previewDiagnostic(input, options) {
      return previewDiagnostic(practiceFile, campaignFile, competencyFile, requirementFile, input, options);
    },

    startDiagnostic(proposal, options) {
      return startDiagnostic(practiceFile, campaignFile, competencyFile, requirementFile, proposal, options);
    },

    submitDiagnosticResponse(sessionId, input, options) {
      return submitDiagnosticResponse(practiceFile, sessionId, input, options);
    },

    completeDiagnostic(sessionId, options) {
      return completeDiagnostic(practiceFile, sessionId, options);
    },

    listDiagnosticSessions() {
      return listDiagnosticSessions(practiceFile);
    },

    getDiagnosticSession(sessionId) {
      return getDiagnosticSession(practiceFile, sessionId);
    },

    listPracticeAudit() {
      return listPracticeAudit(practiceFile);
    },

    getMockRegistry() {
      return readMockRegistry(mockFile);
    },

    createRubric(input, options) {
      return createRubric(mockFile, input, options);
    },

    listRubrics() {
      return listRubrics(mockFile);
    },

    previewMock(input, options) {
      return previewMock(mockFile, campaignFile, competencyFile, requirementFile, practiceFile, input, options);
    },

    startMock(proposal, options) {
      return startMock(mockFile, campaignFile, competencyFile, requirementFile, practiceFile, proposal, options);
    },

    appendMockTurn(sessionId, input, options) {
      return appendMockTurn(mockFile, sessionId, input, options);
    },

    completeMock(sessionId, options) {
      return completeMock(mockFile, sessionId, options);
    },

    getMockInterviewerView(sessionId) {
      return getMockInterviewerView(mockFile, sessionId);
    },

    getMockRubricView(sessionId) {
      return getMockRubricView(mockFile, sessionId);
    },

    listMockSessions() {
      return listMockSessions(mockFile);
    },

    listMockAudit() {
      return listMockAudit(mockFile);
    },

    getAssessmentRegistry() {
      return readAssessmentRegistry(assessmentFile);
    },

    previewAssessment(input, options) {
      return previewAssessment(practiceFile, mockFile, input, options);
    },

    saveAssessment(proposal, options) {
      return saveAssessment(assessmentFile, practiceFile, mockFile, proposal, options);
    },

    listAssessments(options) {
      return listAssessments(assessmentFile, options);
    },

    getAssessment(assessmentId) {
      return getAssessment(assessmentFile, assessmentId);
    },

    listAssessmentAudit() {
      return listAssessmentAudit(assessmentFile);
    },

    getAssessmentEvidenceRegistry() {
      return readAssessmentEvidenceRegistry(assessmentEvidenceFile);
    },

    previewAssessmentEvidence(input, options) {
      return previewAssessmentEvidence(assessmentFile, competencyFile, input, options);
    },

    saveAssessmentEvidence(proposal, options) {
      return saveAssessmentEvidence(assessmentEvidenceFile, assessmentFile, competencyFile, proposal, options);
    },

    listAssessmentEvidence(options) {
      return listAssessmentEvidence(assessmentEvidenceFile, options);
    },

    listAssessmentEvidenceAudit() {
      return listAssessmentEvidenceAudit(assessmentEvidenceFile);
    },

    getInterviewFeedbackRegistry() {
      return readInterviewFeedbackRegistry(interviewFeedbackFile);
    },

    previewInterviewFeedback(input, options) {
      return previewInterviewFeedback(campaignFile, competencyFile, requirementFile, input, options);
    },

    saveInterviewFeedback(proposal, options) {
      return saveInterviewFeedback(
        interviewFeedbackFile, campaignFile, competencyFile, requirementFile, proposal, options
      );
    },

    listInterviewFeedback(options) {
      return listInterviewFeedback(interviewFeedbackFile, options);
    },

    getInterviewFeedback(feedbackId) {
      return getInterviewFeedback(interviewFeedbackFile, feedbackId);
    },

    listInterviewFeedbackAudit() {
      return listInterviewFeedbackAudit(interviewFeedbackFile);
    },

    getAdaptationRegistry() {
      return readAdaptationRegistry(adaptationFile);
    },

    previewAdaptation(input, options) {
      return previewAdaptation(interviewFeedbackFile, planFile, input, options);
    },

    decideAdaptation(proposal, decision, reason, options) {
      return decideAdaptation(adaptationFile, interviewFeedbackFile, planFile, proposal, decision, reason, options);
    },

    listAdaptations(options) {
      return listAdaptations(adaptationFile, options);
    },

    listAcceptedStrategies() {
      return listAcceptedStrategies(adaptationFile);
    },

    listAcceptedPlanChanges() {
      return listAcceptedPlanChanges(adaptationFile);
    },

    listAdaptationAudit() {
      return listAdaptationAudit(adaptationFile);
    },

    getFeedbackInferenceRegistry() {
      return readFeedbackInferenceRegistry(feedbackInferenceFile);
    },

    previewFeedbackInferences(input, options) {
      return previewFeedbackInferences(interviewFeedbackFile, input, options);
    },

    saveFeedbackInferences(proposal, options) {
      return saveFeedbackInferences(feedbackInferenceFile, interviewFeedbackFile, proposal, options);
    },

    listFeedbackInferences(options) {
      return listFeedbackInferences(feedbackInferenceFile, options);
    },

    getClassifiedFeedbackView(feedbackId) {
      return getClassifiedFeedbackView(interviewFeedbackFile, feedbackInferenceFile, feedbackId);
    },

    listFeedbackInferenceAudit() {
      return listFeedbackInferenceAudit(feedbackInferenceFile);
    },

    getTaskProgressRegistry() {
      return readTaskProgressRegistry(progressFile);
    },

    recordTaskProgress(planId, taskId, input, options) {
      return recordTaskProgress(progressFile, planFile, planId, taskId, input, options);
    },

    listTaskProgress(options) {
      return listTaskProgress(progressFile, options);
    },

    getScheduleRegistry() {
      return readScheduleRegistry(scheduleFile);
    },

    getCombinedSchedule(options) {
      return getCombinedSchedule(
        planFile, progressFile, scheduleFile, campaignFile, competencyFile, requirementFile, options
      );
    },

    previewCarryForward(input, options) {
      return previewCarryForward(planFile, progressFile, scheduleFile, input, options);
    },

    saveCarryForward(proposal, options) {
      return saveCarryForward(scheduleFile, planFile, progressFile, proposal, options);
    },

    listCarryForwards() {
      return listCarryForwards(scheduleFile);
    },

    listScheduleAudit() {
      return listScheduleAudit(scheduleFile);
    },

    getResourceRegistry() {
      return readResourceRegistry(resourceFile);
    },

    inspectResourceCandidate(url, options) {
      return inspectAndRecordResourceCandidate(resourceInspectionFile, url, options);
    },

    approveInspectedResource(input, options) {
      return approveInspectedResource(
        resourceFile, resourceInspectionFile, campaignFile, competencyFile, requirementFile, planFile, input, options
      );
    },

    refreshResource(resourceId, options) {
      return refreshResource(resourceFile, resourceId, options);
    },

    listResources(options) {
      return listResources(resourceFile, options);
    },

    getResource(resourceId) {
      return getResource(resourceFile, resourceId);
    },

    listResourceAudit() {
      return listResourceAudit(resourceFile);
    },

    reviewCampaignReliability(options) {
      return reviewCampaignReliability(
        campaignFile, competencyFile, requirementFile, resourceFile, practiceFile, options
      );
    },

    previewInactivityReassessment(input, options) {
      return previewInactivityReassessment(
        campaignFile, competencyFile, requirementFile, resourceFile, practiceFile, input, options
      );
    },

    previewKnowledgeRefresh(input, options) {
      return previewKnowledgeRefresh(
        campaignFile, competencyFile, requirementFile, resourceFile, input, options
      );
    },

    getReliabilityScheduler() { return readReliabilityScheduler(reliabilitySchedulerFile); },

    configureReliabilitySchedule(input, options) {
      return configureReliabilitySchedule(reliabilitySchedulerFile, campaignFile, competencyFile, requirementFile, resourceFile, practiceFile, input, options);
    },

    setReliabilityScheduleEnabled(scheduleId, enabled, options) {
      return setReliabilityScheduleEnabled(reliabilitySchedulerFile, scheduleId, enabled, options);
    },

    runReliabilitySchedules(options) {
      return runReliabilitySchedules(reliabilitySchedulerFile, campaignFile, competencyFile, requirementFile, resourceFile, practiceFile, options);
    },

    retryReliabilityOccurrence(occurrenceId, options) {
      return retryReliabilityOccurrence(reliabilitySchedulerFile, campaignFile, competencyFile, requirementFile, resourceFile, practiceFile, occurrenceId, options);
    },

    recoverInterruptedReliabilityOccurrence(occurrenceId, options) {
      return recoverInterruptedReliabilityOccurrence(reliabilitySchedulerFile, occurrenceId, options);
    },

    reply
  };
}
