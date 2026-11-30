#!/usr/bin/env node
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createKnowledgeAgent } from './src/agent.mjs';
import { createCodexProvider, requireCodexLogin } from './src/model.mjs';
import { initializeMemory } from './src/storage.mjs';

const agentDir = path.dirname(fileURLToPath(import.meta.url));
const memoryDir = path.resolve(process.env.KNOWLEDGE_AGENT_MEMORY_DIR || path.join(agentDir, 'memory'));
const command = process.argv[2] || 'help';
const argument = name => {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
};
const output = value => process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);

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

async function main() {
  if (command === 'init') {
    await initializeMemory(memoryDir);
    return output({ ready: true, memory_dir: memoryDir });
  }

  if (command === 'help') {
    return output({ commands: [
      'init',
      'chat --message TEXT',
      'profile',
      'profile:set --input FILE',
      'program:create --goal TEXT --current-knowledge TEXT --minutes NUMBER [--days NUMBER] [--deadline YYYY-MM-DD] [--priority 1-5]',
      'program:list',
      'program:select --program ID_OR_TITLE',
      'program:status --program ID_OR_TITLE --status active|paused|completed|archived',
      'program:priority --program ID_OR_TITLE --priority 1-5',
      'agenda',
      'day:start --program ID_OR_TITLE --day NUMBER',
      'progress [--program ID_OR_TITLE]',
      'research --program ID_OR_TITLE --query TEXT [--mode quick|standard|deep] [--refresh]',
      'source --program ID_OR_TITLE --source SOURCE_ID',
      'ask --program ID_OR_TITLE --message TEXT [--task TASK] [--source SOURCE_ID[,SOURCE_ID]]',
      'assess --program ID_OR_TITLE --task TASK --message LEARNER_ANSWER',
      'task:status --program ID_OR_TITLE --task TASK --status pending|completed',
      'question:list --program ID_OR_TITLE',
      'question:open --program ID_OR_TITLE --message TEXT [--task TASK]',
      'question:resolve --program ID_OR_TITLE --question QUESTION_ID',
      'notes:consolidate --program ID_OR_TITLE [--date YYYY-MM-DD]',
      'memory:search --query TEXT [--program ID_OR_TITLE]',
      'program:complete --program ID_OR_TITLE',
      'program:reopen --program ID_OR_TITLE',
      'schedule:set --agenda HH:MM --evening HH:MM --minutes NUMBER',
      'schedule:off',
      'schedule:status',
      'agenda:today',
      'automation:tick (preview only; does not send or consume the delivery)',
      'day:close [--program ID_OR_TITLE]'
    ] });
  }

  const needsProvider = ['chat', 'program:create', 'day:start', 'research', 'ask', 'assess', 'notes:consolidate', 'program:complete', 'agenda:today', 'automation:tick', 'day:close'].includes(command)
    || (command === 'program:status' && argument('--status') === 'completed');
  if (needsProvider) requireCodexLogin();
  const agent = await createKnowledgeAgent({ agentDir, memoryDir, provider: needsProvider ? createCodexProvider({ agentDir }) : { async generate() { return ''; } } });
  if (command === 'chat') return output({ response: await agent.reply(await inputText()) });
  if (command === 'profile') return output(await agent.getProfile());
  if (command === 'profile:set') return output(await agent.setProfile(JSON.parse(await inputText())));
  if (command === 'program:create') {
    return output(await agent.createProgram({
      goal: argument('--goal'),
      current_knowledge: argument('--current-knowledge'),
      time_budget_minutes: argument('--minutes'),
      duration_days: argument('--days'),
      deadline: argument('--deadline'),
      priority: argument('--priority')
    }));
  }
  if (command === 'program:list') return output(await agent.listPrograms({ includeArchived: true }));
  if (command === 'program:select') return output(await agent.selectProgram(argument('--program')));
  if (command === 'program:status') return output(await agent.setProgramStatus(argument('--program'), argument('--status')));
  if (command === 'program:priority') return output(await agent.setProgramPriority(argument('--program'), argument('--priority')));
  if (command === 'agenda') return output(await agent.getAgenda());
  if (command === 'day:start') return output(await agent.startDay(argument('--day'), argument('--program')));
  if (command === 'progress') return output(await agent.getProgress(argument('--program')));
  if (command === 'research') return output(await agent.research({ program: argument('--program'), query: argument('--query'), mode: argument('--mode') || 'standard', refresh: process.argv.includes('--refresh') }));
  if (command === 'source') return output(await agent.getSource(argument('--program'), argument('--source')));
  if (command === 'ask') return output(await agent.ask({ program: argument('--program'), question: await inputText(), task: argument('--task'), sources: (argument('--source') || '').split(',').map(item => item.trim()).filter(Boolean) }));
  if (command === 'assess') return output(await agent.assess({ program: argument('--program'), task: argument('--task'), answer: await inputText() }));
  if (command === 'task:status') return output(await agent.setTaskStatus(argument('--program'), argument('--task'), argument('--status')));
  if (command === 'question:list') return output(await agent.listOpenQuestions(argument('--program')));
  if (command === 'question:open') return output(await agent.addOpenQuestion(argument('--program'), { text: await inputText(), task: argument('--task') }));
  if (command === 'question:resolve') return output(await agent.resolveOpenQuestion(argument('--program'), argument('--question')));
  if (command === 'notes:consolidate') return output(await agent.consolidateNotes({ program: argument('--program'), date: argument('--date') }));
  if (command === 'memory:search') return output(await agent.searchMemory({ query: argument('--query'), program: argument('--program') }));
  if (command === 'program:complete') return output(await agent.completeProgram(argument('--program')));
  if (command === 'program:reopen') return output(await agent.reopenProgram(argument('--program')));
  if (command === 'schedule:set') {
    const agenda = argument('--agenda'), evening = argument('--evening'), minutes = argument('--minutes');
    if (!agenda || !evening || !minutes) throw new Error('schedule:set requires --agenda, --evening, and --minutes.');
    return output(await agent.configureAutomation({ agenda_time: agenda, evening_time: evening, combined_daily_minutes: minutes, enabled: true }));
  }
  if (command === 'schedule:off') return output(await agent.configureAutomation({ enabled: false }));
  if (command === 'schedule:status') return output(await agent.getAutomationStatus());
  if (command === 'agenda:today') return output(await agent.getTodayAgenda());
  if (command === 'automation:tick') return output(await agent.runScheduledJobs({ preview: true }));
  if (command === 'day:close') return output(await agent.closeDay(argument('--program')));
  throw new Error(`Unknown command: ${command}`);
}

main().catch(error => {
  process.stderr.write(`${JSON.stringify({ error: error.message })}\n`);
  process.exitCode = 1;
});
