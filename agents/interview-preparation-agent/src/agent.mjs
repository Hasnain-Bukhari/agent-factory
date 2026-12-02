import path from 'node:path';
import { readFile } from 'node:fs/promises';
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
import { initializeMemory } from './storage.mjs';

function validateMessage(value) {
  if (typeof value !== 'string') throw new TypeError('Message must be text.');
  const message = value.trim();
  if (!message) throw new Error('Message is required.');
  if (message.length > 20_000) throw new Error('Message must be 20,000 characters or fewer.');
  return message;
}

function identityRequest(message) {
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

export async function createInterviewPreparationAgent({ agentDir, memoryDir, provider } = {}) {
  if (!agentDir || !memoryDir) throw new Error('agentDir and memoryDir are required.');
  if (!provider || typeof provider.answerGeneralQuestion !== 'function') {
    throw new Error('A model provider with answerGeneralQuestion is required.');
  }

  const directories = await initializeMemory(memoryDir);
  const profileFile = await initializeProfile(directories.memoryDir);
  const competencyFile = await initializeCompetencyProfile(directories.memoryDir);
  const requirementFile = await initializeRequirementRegistry(directories.memoryDir, competencyFile);
  const campaignFile = await initializeCampaignRegistry(directories.memoryDir, competencyFile, requirementFile);
  const planFile = await initializePlanRegistry(directories.memoryDir);
  const practiceFile = await initializePracticeRegistry(directories.memoryDir);
  const mockFile = await initializeMockRegistry(directories.memoryDir);
  const assessmentFile = await initializeAssessmentRegistry(directories.memoryDir);
  const assessmentEvidenceFile = await initializeAssessmentEvidenceRegistry(directories.memoryDir);
  const interviewFeedbackFile = await initializeInterviewFeedbackRegistry(directories.memoryDir);
  const adaptationFile = await initializeAdaptationRegistry(directories.memoryDir);
  const progressFile = await initializeTaskProgressRegistry(directories.memoryDir);
  const scheduleFile = await initializeScheduleRegistry(directories.memoryDir);
  const resourceFile = await initializeResourceRegistry(directories.memoryDir);
  const resourceInspectionFile = await initializeResourceInspectionRegistry(directories.memoryDir);
  const policy = await readFile(path.join(agentDir, 'AGENT.md'), 'utf8');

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

    async reply(value) {
      const message = validateMessage(value);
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

      const profile = await readProfile(profileFile);
      const response = await provider.answerGeneralQuestion({ policy, profile, message });
      if (typeof response !== 'string' || !response.trim()) {
        throw new Error('Model provider returned an empty response.');
      }
      return response.trim();
    }
  };
}
