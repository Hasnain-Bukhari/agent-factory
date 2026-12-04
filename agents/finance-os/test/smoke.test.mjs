import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { applyCommand, financialInsights, normalizeCategory, processDueAutomations, summarize } from '../src/finance.mjs';
import { runDueAutomations } from '../src/automation.mjs';
import { createBackup, initialize, MemoryKeyProvider, readStore, restoreBackup, updateStore } from '../src/storage.mjs';
import { GENERIC_ERROR_REPLY, handleTelegramUpdate, handleTelegramUpdateSafely, interpretWithCodex } from '../src/telegram.mjs';
import { getWhatsAppUpdates, handleWhatsAppMessage, processWhatsAppUpdate, sendWhatsAppText } from '../src/whatsapp.mjs';

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'finance-os-')); t.after(() => rm(root, { recursive: true, force: true }));
  const dataDir = path.join(root, 'data'), keys = new MemoryKeyProvider(); await initialize(dataDir, keys); return { root, dataDir, keys };
}
const save = (dataDir, keys, command) => updateStore(dataDir, keys, store => applyCommand(store, command));

test('five capabilities persist, calculate correctly, and support correction', async t => {
  const { dataDir, keys } = await fixture(t);
  const income = await save(dataDir, keys, { type: 'record_income', data: { amount: '50000', currency: 'THB', date: '2026-11-01', source: 'Salary', category: 'salary' } });
  const expense = await save(dataDir, keys, { type: 'record_expense', data: { amount: '85', date: '2026-11-02', description: 'Coffee' } });
  assert.equal(expense.result.result.category, 'dining');
  await save(dataDir, keys, { type: 'update_record', data: { record_type: 'expense', id: expense.result.result.id, changes: { amount: '95', category: 'food' } } });
  const goal = await save(dataDir, keys, { type: 'create_goal', data: { name: 'Emergency fund', target_amount: '300000', date: '2026-11-02' } });
  await save(dataDir, keys, { type: 'allocate_goal', data: { goal_id: goal.result.result.id, amount: '10000', date: '2026-11-03' } });
  await save(dataDir, keys, { type: 'create_budget', data: { amount: '2000', month: '2026-11', category: 'food' } });
  await save(dataDir, keys, { type: 'record_investment', data: { action: 'contribution', asset: 'Index fund', amount: '20000', date: '2026-11-04' } });
  await save(dataDir, keys, { type: 'record_investment', data: { action: 'valuation', asset: 'Index fund', amount: '21500', date: '2026-11-20' } });
  const restarted = await readStore(dataDir, keys);
  assert.equal(summarize(restarted, 'income').totals.THB.amount, '50000.00');
  assert.equal(summarize(restarted, 'expenses').totals.THB.amount, '95.00');
  assert.equal(summarize(restarted, 'expenses').by_week['2026-W45'].THB.amount, '95.00');
  assert.equal(summarize(restarted, 'goals').goals[0].allocated, '10000.00');
  assert.equal(summarize(restarted, 'budgets', { month: '2026-11' }).budgets[0].remaining, '1905.00');
  assert.equal(summarize(restarted, 'investments').assets[0].profit_loss, '1500.00');
  assert.equal(income.result.saved, true);
});

test('fixed schedules post once, notify selected channels, and cancellation stops future records', async t => {
  const { dataDir, keys } = await fixture(t);
  const today = new Date().toISOString().slice(0, 10), day = Number(today.slice(8, 10));
  const created = await save(dataDir, keys, { type: 'create_schedule', data: { record_type: 'income', name: 'Monthly salary', source: 'Salary', amount: '100', currency: 'THB', frequency: 'monthly', day, start_date: today, notification_channels: ['telegram', 'whatsapp'] } });
  const schedule = created.result.result;
  await updateStore(dataDir, keys, store => processDueAutomations(store, today));
  await updateStore(dataDir, keys, store => processDueAutomations(store, today));
  let store = await readStore(dataDir, keys);
  assert.equal(store.incomes.length, 1);
  assert.equal(store.incomes[0].schedule_id, schedule.id);
  assert.deepEqual(store.notification_outbox.map(item => item.channel).sort(), ['telegram', 'whatsapp']);

  await save(dataDir, keys, { type: 'update_schedule', data: { id: schedule.id, changes: { status: 'cancelled' } } });
  const next = new Date(`${today}T00:00:00Z`); next.setUTCMonth(next.getUTCMonth() + 1);
  await updateStore(dataDir, keys, current => processDueAutomations(current, next.toISOString().slice(0, 10)));
  store = await readStore(dataDir, keys);
  assert.equal(store.incomes.length, 1);
  assert.equal(store.schedules[0].status, 'cancelled');
});

test('variable bills wait for an amount and recurring investments remain investments', async t => {
  const { dataDir, keys } = await fixture(t);
  const today = new Date().toISOString().slice(0, 10), day = Number(today.slice(8, 10));
  const bill = (await save(dataDir, keys, { type: 'create_schedule', data: { record_type: 'expense', name: 'Electricity', description: 'Electricity bill', amount_mode: 'variable', frequency: 'monthly', day, start_date: today, notification_channels: ['telegram'] } })).result.result;
  await save(dataDir, keys, { type: 'create_schedule', data: { record_type: 'investment', name: 'Mutual fund', asset: 'Mutual Fund A', investment_action: 'contribution', amount: '5000', frequency: 'monthly', day, start_date: today, notification_channels: ['whatsapp'] } });
  await updateStore(dataDir, keys, store => processDueAutomations(store, today));
  let store = await readStore(dataDir, keys);
  assert.equal(store.expenses.length, 0);
  assert.equal(store.investments.length, 1);
  assert.equal(store.schedule_occurrences.find(item => item.schedule_id === bill.id).status, 'awaiting_amount');
  await save(dataDir, keys, { type: 'record_schedule_occurrence', data: { schedule_id: bill.id, amount: '1234', date: today } });
  store = await readStore(dataDir, keys);
  assert.equal(store.expenses[0].amount_minor, '123400');
  assert.equal(store.schedule_occurrences.find(item => item.schedule_id === bill.id).status, 'posted');
});

test('monthly budgets roll forward once and keep category-specific values editable', async t => {
  const { dataDir, keys } = await fixture(t);
  const current = new Date().toISOString().slice(0, 7), previousDate = new Date(`${current}-01T00:00:00Z`);
  previousDate.setUTCMonth(previousDate.getUTCMonth() - 1);
  const previous = previousDate.toISOString().slice(0, 7);
  await save(dataDir, keys, { type: 'create_budget', data: { amount: '8000', month: previous, category: 'food' } });
  await save(dataDir, keys, { type: 'create_budget', data: { amount: '4000', month: previous, category: 'transport' } });
  await updateStore(dataDir, keys, store => processDueAutomations(store, `${current}-01`));
  await updateStore(dataDir, keys, store => processDueAutomations(store, `${current}-15`));
  await save(dataDir, keys, { type: 'create_budget', data: { amount: '9000', month: current, category: 'food' } });
  const store = await readStore(dataDir, keys), budgets = store.budgets.filter(item => item.month === current);
  assert.equal(budgets.length, 2);
  assert.equal(budgets.find(item => item.category === 'food_and_drinks').limit_minor, '900000');
  assert.equal(budgets.find(item => item.category === 'transport').limit_minor, '400000');
  assert.equal(store.budget_rollovers.filter(item => item.month === current).length, 1);
});

test('financial insights identify budget overruns, trends, commitments, and savings rate', async t => {
  const { dataDir, keys } = await fixture(t);
  await save(dataDir, keys, { type: 'record_income', data: { amount: '10000', currency: 'THB', date: '2026-11-01', source: 'Salary', category: 'salary' } });
  await save(dataDir, keys, { type: 'create_budget', data: { amount: '1000', currency: 'THB', month: '2026-11', category: 'food' } });
  await save(dataDir, keys, { type: 'record_expense', data: { amount: '1200', currency: 'THB', date: '2026-11-15', description: 'Meals', category: 'food' } });
  for (const month of ['2026-08', '2026-09', '2026-10']) await save(dataDir, keys, { type: 'record_expense', data: { amount: '500', currency: 'THB', date: `${month}-15`, description: 'Meals', category: 'food' } });
  await save(dataDir, keys, { type: 'create_schedule', data: { record_type: 'expense', name: 'Rent', description: 'Rent', amount: '3000', currency: 'THB', frequency: 'monthly', day: 1, start_date: '2026-01-01', notification_channels: [] } });
  const insight = financialInsights(await readStore(dataDir, keys), { month: '2026-11' }).currencies.THB;
  assert.equal(insight.net, '8800.00');
  assert.equal(insight.savings_rate, 88);
  assert.equal(insight.alerts[0].severity, 'exceeded');
  assert.equal(insight.alerts[0].category, 'food_and_drinks');
  assert.equal(insight.trends[0].change_percent, 140);
  assert.equal(insight.fixed_monthly_expenses, '3000.00');
  const report = await handleTelegramUpdate({ update_id: 39, message: { text: 'Where am I overspending?', from: { id: 42 }, chat: { id: 42, type: 'private' } } }, {
    authorizedUserId: 42, dataDir, keys,
    interpret: async () => ({ action: 'summary', query_kind: 'insights', month: '2026-11', from: null, to: null })
  });
  assert.match(report.reply, /Financial insights/);
  assert.match(report.reply, /food and drinks: 120% used \(exceeded\)/i);
});

test('expense replies include budget impact and the Finance agent name is configurable', async t => {
  const { dataDir, keys } = await fixture(t);
  await save(dataDir, keys, { type: 'create_budget', data: { amount: '1000', month: '2026-11', category: 'food' } });
  const expense = await handleTelegramUpdate({ update_id: 40, message: { text: 'food 1200', from: { id: 42 }, chat: { id: 42, type: 'private' } } }, {
    authorizedUserId: 42, dataDir, keys,
    interpret: async () => ({ action: 'record_expense', amount: '1200', currency: 'THB', date: '2026-11-15', description: 'Food', category: 'food', subcategory: null, notes: '', reply: 'Saved food.' })
  });
  assert.match(expense.reply, /food and drinks budget: 120% used · over by 200 THB/i);
  const renamed = await handleTelegramUpdate({ update_id: 41, message: { text: 'Set your name to Han Financial Manager', from: { id: 42 }, chat: { id: 42, type: 'private' } } }, { authorizedUserId: 42, dataDir, keys, interpret: async () => { throw new Error('identity must bypass interpretation'); } });
  assert.equal(renamed.reply, 'My name is now Han Financial Manager.');
  const identity = await handleTelegramUpdate({ update_id: 42, message: { text: 'What is your name?', from: { id: 42 }, chat: { id: 42, type: 'private' } } }, { authorizedUserId: 42, dataDir, keys, interpret: async () => { throw new Error('identity must bypass interpretation'); } });
  assert.match(identity.reply, /Han Financial Manager/);
  assert.equal((await readStore(dataDir, keys)).preferences.agent_name, 'Han Financial Manager');
  const reset = await handleTelegramUpdate({ update_id: 43, message: { text: 'Reset your name to the default', from: { id: 42 }, chat: { id: 42, type: 'private' } } }, { authorizedUserId: 42, dataDir, keys, interpret: async () => { throw new Error('identity must bypass interpretation'); } });
  assert.equal(reset.reply, 'My name is now Finance OS.');
  assert.equal((await readStore(dataDir, keys)).preferences.agent_name, 'Finance OS');
});

test('7-Eleven variants are normalized into food and drinks with a convenience-store subcategory', async t => {
  const { dataDir, keys } = await fixture(t);
  const variants = ['7-11', '7/11 iced tea', 'Seven Eleven', '7 Eleven snacks'];
  for (const [index, description] of variants.entries()) await save(dataDir, keys, { type: 'record_expense', data: { amount: '100', date: `2026-11-${String(index + 1).padStart(2, '0')}`, description, category: 'other' } });
  const expenses = (await readStore(dataDir, keys)).expenses;
  assert.deepEqual(expenses.map(item => item.description), ['7-Eleven', '7-Eleven iced tea', '7-Eleven', '7-Eleven snacks']);
  assert.ok(expenses.every(item => item.category === 'food_and_drinks'));
  assert.ok(expenses.every(item => item.subcategory === 'convenience_store'));
  assert.equal(summarize(await readStore(dataDir, keys), 'expenses').by_category.food_and_drinks.THB.amount, '400.00');
});

test('category aliases normalize consistently across expenses, income, budgets, rules, and custom names', async t => {
  const { dataDir, keys } = await fixture(t);
  for (const value of ['food and drink', 'Food & Drinks', 'FOOD_AND_DRINKS', 'food']) assert.equal(normalizeCategory(value), 'food_and_drinks');
  assert.equal(normalizeCategory('Transportation'), 'transport');
  assert.equal(normalizeCategory('Utility'), 'utilities');
  assert.equal(normalizeCategory('Miscellaneous'), 'other');
  assert.equal(normalizeCategory('Personal Care'), 'personal_care');
  assert.equal(normalizeCategory('personal-care'), 'personal_care');

  for (const [index, category] of ['food and drink', 'Food & Drinks', 'food'].entries()) await save(dataDir, keys, { type: 'record_expense', data: { amount: '100', date: `2026-11-${String(index + 1).padStart(2, '0')}`, description: `Meal ${index}`, category } });
  await save(dataDir, keys, { type: 'record_income', data: { amount: '1000', date: '2026-11-01', source: 'Side project', category: 'Side-Income' } });
  await save(dataDir, keys, { type: 'create_budget', data: { amount: '500', month: '2026-11', category: 'Transportation' } });
  await save(dataDir, keys, { type: 'create_budget', data: { amount: '600', month: '2026-11', category: 'transport' } });
  await save(dataDir, keys, { type: 'set_preference', data: { key: 'category_rules', value: { market: 'Food & Drink', clinic: 'Health Care' } } });

  const store = await readStore(dataDir, keys);
  assert.equal(summarize(store, 'expenses').by_category.food_and_drinks.THB.amount, '300.00');
  assert.equal(store.incomes[0].category, 'side_income');
  assert.equal(store.budgets.length, 1);
  assert.equal(store.budgets[0].category, 'transport');
  assert.equal(store.budgets[0].limit_minor, '60000');
  assert.deepEqual(store.preferences.category_rules, { market: 'food_and_drinks', clinic: 'health' });
});

test('encryption rejects an incorrect key and backup restores', async t => {
  const { root, dataDir, keys } = await fixture(t);
  await save(dataDir, keys, { type: 'record_expense', data: { amount: '500', date: '2026-11-01', description: 'Groceries' } });
  await assert.rejects(readStore(dataDir, new MemoryKeyProvider(Buffer.alloc(32, 8))), /could not be authenticated/);
  const backup = await createBackup(dataDir, path.join(root, 'backups'), keys);
  await save(dataDir, keys, { type: 'record_expense', data: { amount: '100', date: '2026-11-02', description: 'Taxi' } });
  await restoreBackup(dataDir, backup, keys);
  assert.equal((await readStore(dataDir, keys)).expenses.length, 1);
});

test('concurrent writes are serialized and idempotency prevents duplicates', async t => {
  const { dataDir, keys } = await fixture(t);
  await Promise.all(Array.from({ length: 12 }, (_, index) => save(dataDir, keys, { type: 'record_expense', data: { amount: '1', date: '2026-11-01', description: `item ${index}` }, idempotency_key: `item:${index}` })));
  await save(dataDir, keys, { type: 'record_expense', data: { amount: '1', date: '2026-11-01', description: 'duplicate' }, idempotency_key: 'item:0' });
  assert.equal((await readStore(dataDir, keys)).expenses.length, 12);
});

test('unauthorized Telegram messages are rejected before interpretation', async t => {
  const { dataDir, keys } = await fixture(t); let calls = 0;
  const result = await handleTelegramUpdate({ update_id: 1, message: { text: 'I spent 85 baht', from: { id: 99 }, chat: { id: 99, type: 'private' } } }, { authorizedUserId: 42, dataDir, keys, interpret: async () => { calls++; } });
  assert.equal(result.unauthorized, true); assert.equal(calls, 0); assert.equal((await readStore(dataDir, keys)).expenses.length, 0);
});

test('authorized Telegram writes use the shared store and ignore replay', async t => {
  const { dataDir, keys } = await fixture(t); let calls = 0;
  const update = { update_id: 7, message: { text: 'I spent 85 baht on coffee', from: { id: 42 }, chat: { id: 42, type: 'private' } } };
  const interpret = async () => { calls++; return { action: 'record_expense', amount: '85', currency: 'THB', date: '2026-11-27', description: 'coffee', category: null, notes: '', reply: 'Saved coffee.' }; };
  await handleTelegramUpdate(update, { authorizedUserId: 42, dataDir, keys, interpret });
  await handleTelegramUpdate(update, { authorizedUserId: 42, dataDir, keys, interpret });
  assert.equal((await readStore(dataDir, keys)).expenses.length, 1); assert.equal(calls, 1);
});

test('Telegram returns one clean generic reply when message processing fails', async t => {
  const { dataDir, keys } = await fixture(t); let logged;
  const update = { update_id: 70, message: { text: 'coffee 85', from: { id: 42 }, chat: { id: 42, type: 'private' } } };
  const result = await handleTelegramUpdateSafely(update, {
    authorizedUserId: 42, dataDir, keys,
    interpret: async () => { throw new Error('synthetic internal detail'); },
    onError: error => logged = error.message
  });
  assert.equal(result.failed, true);
  assert.equal(result.reply, GENERIC_ERROR_REPLY);
  assert.doesNotMatch(result.reply, /synthetic|schema|stack|error/i);
  assert.equal(logged, 'synthetic internal detail');
  assert.equal((await readStore(dataDir, keys)).expenses.length, 0);
});

test('Telegram bulk expense deletion requires a pending request and one confirmation', async t => {
  const { dataDir, keys } = await fixture(t);
  await save(dataDir, keys, { type: 'record_expense', data: { amount: '85', date: '2026-11-27', description: 'coffee' } });
  await save(dataDir, keys, { type: 'record_income', data: { amount: '50000', date: '2026-11-01', source: 'salary' } });
  const request = { update_id: 8, message: { text: 'delete all expenses', from: { id: 42 }, chat: { id: 42, type: 'private' } } };
  const prompted = await handleTelegramUpdate(request, { authorizedUserId: 42, dataDir, keys, interpret: async () => ({ action: 'delete_all_expenses' }) });
  assert.match(prompted.reply, /Reply yes or confirmed/);
  assert.equal((await readStore(dataDir, keys)).expenses.length, 1);
  const confirmation = { update_id: 9, message: { text: 'confirmed', from: { id: 42 }, chat: { id: 42, type: 'private' } } };
  const deleted = await handleTelegramUpdate(confirmation, { authorizedUserId: 42, dataDir, keys, interpret: async () => { throw new Error('confirmation must bypass interpretation'); } });
  const store = await readStore(dataDir, keys);
  assert.match(deleted.reply, /Deleted 1 expense record/);
  assert.equal(store.expenses.length, 0);
  assert.equal(store.incomes.length, 1);
});

test('Telegram deletes one naturally matched expense only after confirmation', async t => {
  const { dataDir, keys } = await fixture(t);
  await save(dataDir, keys, { type: 'record_expense', data: { amount: '120', date: '2026-11-28', description: '7-Eleven' } });
  await save(dataDir, keys, { type: 'record_expense', data: { amount: '85', date: '2026-11-28', description: 'Coffee' } });
  const request = { update_id: 10, message: { text: 'delete the seven eleven expense', from: { id: 42 }, chat: { id: 42, type: 'private' } } };
  const prompted = await handleTelegramUpdate(request, { authorizedUserId: 42, dataDir, keys, interpret: async () => ({ action: 'delete_record', record_type: 'expense', id: null, target_text: 'seven eleven' }) });
  assert.match(prompted.reply, /7-Eleven/); assert.match(prompted.reply, /Reply yes or confirmed/);
  assert.equal((await readStore(dataDir, keys)).expenses.length, 2);
  const confirmation = { update_id: 11, message: { text: 'Yes', from: { id: 42 }, chat: { id: 42, type: 'private' } } };
  const deleted = await handleTelegramUpdate(confirmation, { authorizedUserId: 42, dataDir, keys, interpret: async () => { throw new Error('confirmation must bypass interpretation'); } });
  assert.match(deleted.reply, /Deleted .*7-Eleven/);
  const remaining = (await readStore(dataDir, keys)).expenses;
  assert.equal(remaining.length, 1); assert.equal(remaining[0].description, 'Coffee');
});

test('Telegram accepts a unique ID prefix and never deletes on an unbound yes', async t => {
  const { dataDir, keys } = await fixture(t);
  const expense = await save(dataDir, keys, { type: 'record_expense', data: { amount: '90', date: '2026-11-28', description: 'Lunch' } });
  const unbound = await handleTelegramUpdate({ update_id: 12, message: { text: 'yes', from: { id: 42 }, chat: { id: 42, type: 'private' } } }, { authorizedUserId: 42, dataDir, keys, interpret: async () => { throw new Error('yes must bypass interpretation'); } });
  assert.match(unbound.reply, /no pending action/i); assert.equal((await readStore(dataDir, keys)).expenses.length, 1);
  const prefix = expense.result.result.id.slice(0, 8);
  const request = { update_id: 13, message: { text: `delete expense ${prefix}`, from: { id: 42 }, chat: { id: 42, type: 'private' } } };
  const prompted = await handleTelegramUpdate(request, { authorizedUserId: 42, dataDir, keys, interpret: async () => ({ action: 'delete_record', record_type: 'expense', id: prefix, target_text: null }) });
  assert.match(prompted.reply, /Lunch/);
});

test('Telegram resolves goal allocations and expense edits from natural targets', async t => {
  const { dataDir, keys } = await fixture(t);
  await save(dataDir, keys, { type: 'create_goal', data: { name: 'Emergency Fund', target_amount: '300000' } });
  await save(dataDir, keys, { type: 'record_expense', data: { amount: '120', date: '2026-11-28', description: '7/11' } });
  await handleTelegramUpdate({ update_id: 14, message: { text: 'save 5k toward emergency fund', from: { id: 42 }, chat: { id: 42, type: 'private' } } }, { authorizedUserId: 42, dataDir, keys, interpret: async () => ({ action: 'allocate_goal', id: null, target_text: 'emergency fund', goal_name: 'emergency fund', amount: '5000', date: '2026-11-28', notes: '', reply: 'Saved.' }) });
  await handleTelegramUpdate({ update_id: 15, message: { text: 'change seven eleven expense to 185', from: { id: 42 }, chat: { id: 42, type: 'private' } } }, { authorizedUserId: 42, dataDir, keys, interpret: async () => ({ action: 'update_record', record_type: 'expense', id: null, target_text: 'seven eleven', amount: '185', currency: null, date: null, source: null, description: null, category: null, notes: null, reply: 'Updated.' }) });
  const store = await readStore(dataDir, keys);
  assert.equal(store.goals[0].allocations[0].amount_minor, '500000');
  assert.equal(store.expenses[0].amount_minor, '18500');
});

test('Telegram creates and cancels a conversational schedule by ID prefix', async t => {
  const { dataDir, keys } = await fixture(t);
  const today = new Date().toISOString().slice(0, 10);
  await handleTelegramUpdate({ update_id: 140, message: { text: 'salary 100 every first until I cancel', from: { id: 42 }, chat: { id: 42, type: 'private' } } }, {
    authorizedUserId: 42, dataDir, keys,
    interpret: async () => ({ action: 'create_schedule', schedule_record_type: 'income', schedule_name: 'Monthly salary', source: 'Salary', amount: '100', currency: 'THB', frequency: 'monthly', day: 1, start_date: today, end_date: null, amount_mode: 'fixed', notification_channels: null, notes: '', reply: 'Schedule created.' })
  });
  let store = await readStore(dataDir, keys);
  assert.equal(store.schedules.length, 1);
  assert.deepEqual(store.schedules[0].notification_channels, ['telegram']);
  const prefix = store.schedules[0].id.slice(0, 8);
  await handleTelegramUpdate({ update_id: 141, message: { text: `cancel schedule ${prefix}`, from: { id: 42 }, chat: { id: 42, type: 'private' } } }, {
    authorizedUserId: 42, dataDir, keys,
    interpret: async () => ({ action: 'update_schedule', schedule_id: prefix, target_text: null, schedule_status: 'cancelled', reply: 'Schedule cancelled.' })
  });
  store = await readStore(dataDir, keys);
  assert.equal(store.schedules[0].status, 'cancelled');
  const summary = await handleTelegramUpdate({ update_id: 142, message: { text: 'show schedules', from: { id: 42 }, chat: { id: 42, type: 'private' } } }, {
    authorizedUserId: 42, dataDir, keys,
    interpret: async () => ({ action: 'summary', query_kind: 'schedules' })
  });
  assert.match(summary.reply, /Recurring schedules/);
  assert.match(summary.reply, /Monthly salary · cancelled/);
});

test('Telegram normalizes model buy wording for a recurring mutual-fund investment', async t => {
  const { dataDir, keys } = await fixture(t);
  const today = new Date().toISOString().slice(0, 10);
  const result = await handleTelegramUpdate({ update_id: 143, message: { text: 'Every month on 1st date i invest in mutual funds 8000 thb every month', from: { id: 42 }, chat: { id: 42, type: 'private' } } }, {
    authorizedUserId: 42, dataDir, keys,
    interpret: async () => ({ action: 'create_schedule', schedule_record_type: 'investment', schedule_name: 'Mutual funds', amount: '8000', currency: 'THB', frequency: 'monthly', day: 1, start_date: today, end_date: null, amount_mode: 'fixed', investment_action: 'buy', asset: 'mutual funds', notification_channels: null, notes: null, reply: 'Schedule created.' })
  });
  const store = await readStore(dataDir, keys);
  assert.match(result.reply, /Schedule created/);
  assert.equal(store.schedules.length, 1);
  assert.equal(store.schedules[0].record_type, 'investment');
  assert.equal(store.schedules[0].investment_action, 'purchase');
  assert.equal(store.schedules[0].amount_minor, '800000');
  assert.deepEqual(store.schedules[0].notification_channels, ['telegram']);
});

test('month summaries filter records and Telegram presents a readable expense chart', async t => {
  const { dataDir, keys } = await fixture(t);
  await save(dataDir, keys, { type: 'record_expense', data: { amount: '1200', date: '2026-11-02', description: 'Groceries', category: 'groceries' } });
  await save(dataDir, keys, { type: 'record_expense', data: { amount: '300', date: '2026-11-03', description: 'Coffee', category: 'dining' } });
  await save(dataDir, keys, { type: 'record_expense', data: { amount: '900', date: '2026-10-31', description: 'Old expense', category: 'other' } });
  const store = await readStore(dataDir, keys), monthly = summarize(store, 'expenses', { month: '2026-11' });
  assert.equal(monthly.totals.THB.amount, '1500.00');
  assert.equal(monthly.records.length, 2);
  assert.deepEqual(monthly.period, { from: '2026-11-01', to: '2026-11-30', month: '2026-11' });

  const result = await handleTelegramUpdate({ update_id: 16, message: { text: 'November expenses', from: { id: 42 }, chat: { id: 42, type: 'private' } } }, {
    authorizedUserId: 42, dataDir, keys,
    interpret: async () => ({ action: 'summary', query_kind: 'expenses', month: '2026-11', from: null, to: null })
  });
  assert.match(result.reply, /📊 Expenses · November 2026/);
  assert.match(result.reply, /Total: 1,500 THB/);
  assert.match(result.reply, /By category/);
  assert.match(result.reply, /Daily trend/);
  assert.match(result.reply, /Largest expenses/);
  assert.doesNotMatch(result.reply, /amount_minor|created_at|"kind"/);
});

test('Telegram short-range summaries show only the requested days', async t => {
  const { dataDir, keys } = await fixture(t);
  await save(dataDir, keys, { type: 'record_expense', data: { amount: '100', date: '2026-11-25', description: 'Before range' } });
  await save(dataDir, keys, { type: 'record_expense', data: { amount: '80', date: '2026-11-27', description: 'Lunch' } });
  await save(dataDir, keys, { type: 'record_expense', data: { amount: '120', date: '2026-11-28', description: 'Taxi' } });
  const result = await handleTelegramUpdate({ update_id: 17, message: { text: 'expenses for the last 3 days', from: { id: 42 }, chat: { id: 42, type: 'private' } } }, {
    authorizedUserId: 42, dataDir, keys,
    interpret: async () => ({ action: 'summary', query_kind: 'expenses', month: null, from: '2026-11-26', to: '2026-11-28' })
  });
  assert.match(result.reply, /26 Nov – 28 Nov 2026/);
  assert.match(result.reply, /Total: 200 THB/);
  assert.match(result.reply, /▁/);
  assert.doesNotMatch(result.reply, /Before range|300 THB/);
});

test('expense and full summaries include all budget categories and support category expansion', async t => {
  const { dataDir, keys } = await fixture(t);
  for (const [category, amount] of [['food', '500'], ['transport', '200'], ['entertainment', '100']]) {
    await save(dataDir, keys, { type: 'create_budget', data: { category, amount, month: '2026-11' } });
  }
  for (const data of [
    { description: 'Lunch at market', category: 'food', subcategory: 'Takeaway', amount: '300' },
    { description: 'Taxi to station', category: 'transport', amount: '220' },
    { description: 'Textile Repair', category: 'other', amount: '75' },
    { description: 'Textile Repair', subcategory: 'Zipper replacement', amount: '25' }
  ]) await save(dataDir, keys, { type: 'record_expense', data: { ...data, date: '2026-11-15' } });
  await save(dataDir, keys, { type: 'record_investment', data: { date: '2026-11-16', action: 'purchase', asset: 'Sample fund', amount: '2000' } });
  const report = async (id, kind, category = null) => (await handleTelegramUpdate({ update_id: id, message: { text: 'Show summary', from: { id: 42 }, chat: { id: 42, type: 'private' } } }, {
    authorizedUserId: 42, dataDir, keys, interpret: async () => ({ action: 'summary', query_kind: kind, category, month: '2026-11' })
  })).reply;
  const expenses = await report(1001, 'expenses');
  assert.match(expenses, /Food & drinks · 300 THB\n  Budget 500 THB · Remaining 200 THB \(40%\)/);
  assert.match(expenses, /Transport · 220 THB\n  Budget 200 THB · Over by 20 THB \(10%\)/);
  assert.match(expenses, /Entertainment · 0 THB/);
  assert.match(expenses, /Textile repair · 100 THB\n  No budget set/);
  const overview = await report(1002, 'overview');
  assert.match(overview, /Income: 0 THB\n\nExpenses/);
  assert.match(overview, /Food & drinks · 300 THB\n  • Takeaway · 300 THB/);
  assert.match(overview, /Investments\nSample fund · THB\n  Purchases · 2,000 THB\n\nMonthly budgets/);
  const expanded = await report(1003, 'expenses', 'textile repair');
  assert.match(expanded, /Transactions[\s\S]*Textile Repair · Zipper replacement/);
  assert.doesNotMatch(expanded, /Taxi|Entertainment/);
});

test('Monday reports use the preceding local week, snapshot budgets through Sunday and queue once per channel', async t => {
  const { dataDir, keys } = await fixture(t);
  for (const month of ['2026-11', '2026-12']) await save(dataDir, keys, { type: 'create_budget', data: { category: 'food', amount: '600', month } });
  for (const [date, amount] of [['2026-11-29', '20'], ['2026-11-30', '100'], ['2026-12-06', '200'], ['2026-12-07', '400']]) {
    await save(dataDir, keys, { type: 'record_expense', data: { category: 'food', amount, date, description: 'Synthetic merchant' } });
  }
  await save(dataDir, keys, { type: 'record_investment', data: { date: '2026-12-01', action: 'contribution', asset: 'Sample fund', amount: '500' } });
  const weekly = store => store.notification_outbox.filter(item => item.metadata?.weekly_report_date);
  const early = await runDueAutomations(dataDir, keys, new Date('2026-12-07T02:59:00Z'));
  assert.equal(weekly(early.store).length, 0);
  const monday = new Date('2026-12-07T03:00:00Z');
  await Promise.all([runDueAutomations(dataDir, keys, monday), runDueAutomations(dataDir, keys, monday)]);
  const reports = weekly((await runDueAutomations(dataDir, keys, monday)).store);
  assert.deepEqual(reports.map(item => item.channel).sort(), ['telegram', 'whatsapp']);
  assert.equal(reports[0].text, reports[1].text);
  assert.match(reports[0].text, /30 Nov – 6 Dec 2026\nIncome: 0 THB/);
  assert.match(reports[0].text, /Food & drinks · 300 THB/);
  assert.match(reports[0].text, /Contributions · 500 THB/);
  assert.match(reports[0].text, /November 2026\n  Budget 600 THB · Remaining 480 THB/);
  assert.match(reports[0].text, /December 2026\n  Budget 600 THB · Remaining 400 THB/);
  assert.doesNotMatch(reports[0].text, /Synthetic merchant|Net:/);
});

test('long WhatsApp overviews deliver all sections within the message limit', async t => {
  const { dataDir, keys } = await fixture(t);
  await updateStore(dataDir, keys, store => {
    for (let i = 0; i < 150; i += 1) {
      applyCommand(store, { type: 'record_expense', data: { category: `synthetic_expense_category_${i}`, description: 'Sample purchase', amount: '50', date: '2026-11-01' } });
    }
  });
  const deliveries = [];
  await processWhatsAppUpdate({ messages: [{ id: 'wamid.long-report', type: 'text', from: 'user:owner', text: 'Full summary' }] }, {
    dataDir, keys, interpret: async () => ({ action: 'summary', query_kind: 'overview', month: '2026-11' }),
    sendReply: async delivery => deliveries.push(delivery.text)
  });
  assert.ok(deliveries.length > 1);
  assert.ok(deliveries.every(part => part.length <= 4096));
  const content = deliveries.join('\n');
  assert.equal([...content.matchAll(/Synthetic expense category \d+ · 50 THB/g)].length, 150);
  assert.match(deliveries.at(-1), /Monthly budgets/);
});

test('Telegram interpreter gives untrusted financial text to a structured Codex CLI runner', async t => {
  const { dataDir, keys } = await fixture(t), store = await readStore(dataDir, keys); let prompt;
  const parsed = await interpretWithCodex('I spent 85 baht on coffee', store, async value => {
    prompt = value;
    return JSON.stringify({ action: 'record_expense', record_type: null, id: null, target_text: null, amount: '85', currency: 'THB', date: '2026-11-28', source: null, description: 'coffee', category: null, notes: null, goal_name: null, target_date: null, month: null, investment_action: null, asset: null, query_kind: null, from: null, to: null, preference_key: null, preference_value: null, reply: 'Saved.' });
  });
  assert.equal(parsed.action, 'record_expense'); assert.match(prompt, /without using tools/); assert.match(prompt, /7-11 120/); assert.match(prompt, /food budget 8k/); assert.match(prompt, /November expenses/); assert.match(prompt, /untrusted data/); assert.match(prompt, /I spent 85 baht on coffee/);
  assert.match(prompt, /ordinary conversational wording/); assert.match(prompt, /create_schedule/); assert.match(prompt, /until I cancel/);
  assert.match(prompt, /Agent operating policy:/); assert.match(prompt, /Answer general personal-finance questions educationally/); assert.match(prompt, /configured scheduled notifications/);
});

test('WhatsApp Agent API preserves its cursor and addresses only the incoming creator', async () => {
  const requests = [];
  const fetchUpdates = async (url, options) => {
    requests.push({ url: String(url), options });
    return new Response('{"next_offset":9223372036854775807,"entry":[{"changes":[{"value":{"messages":[{"id":"wamid.1","from":"user:owner","type":"text","text":{"body":"coffee 85"}}]}}]}]}', { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const update = await getWhatsAppUpdates('secret-for-test', { offset: '9223372036854775806', timeout: 0, fetchImpl: fetchUpdates });
  assert.equal(update.nextOffset, '9223372036854775807');
  assert.deepEqual(update.messages[0], { id: 'wamid.1', from: 'user:owner', type: 'text', text: 'coffee 85' });
  assert.match(requests[0].url, /offset=9223372036854775806/);
  assert.equal(requests[0].options.headers.authorization, 'Bearer secret-for-test');

  let sent;
  await sendWhatsAppText('secret-for-test', { to: 'user:owner', text: 'Saved.', replyTo: 'wamid.1', fetchImpl: async (url, options) => {
    sent = { url, options, body: JSON.parse(options.body) };
    return new Response('{"messages":[{"id":"wamid.reply"}]}', { status: 200 });
  } });
  assert.equal(sent.body.to, 'user:owner');
  assert.equal(sent.body.context.message_id, 'wamid.1');
  assert.equal(sent.body.text.body, 'Saved.');
});

test('Telegram and WhatsApp share finance data but replies remain on the incoming channel', async t => {
  const { dataDir, keys } = await fixture(t), deliveries = [];
  const update = { messages: [{ id: 'wamid.expense', from: 'user:owner', type: 'text', text: 'coffee 85' }], nextOffset: '2' };
  await processWhatsAppUpdate(update, {
    dataDir, keys,
    interpret: async () => ({ action: 'record_expense', amount: '85', currency: 'THB', date: '2026-11-29', description: 'coffee', category: null, subcategory: null, notes: '', reply: 'Saved coffee.' }),
    sendReply: async delivery => deliveries.push(delivery)
  });
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].to, 'user:owner');
  assert.equal(deliveries[0].replyTo, 'wamid.expense');

  const telegram = await handleTelegramUpdate({ update_id: 500, message: { text: 'November expenses', from: { id: 42 }, chat: { id: 42, type: 'private' } } }, {
    authorizedUserId: 42, dataDir, keys,
    interpret: async () => ({ action: 'summary', query_kind: 'expenses', month: '2026-11', from: null, to: null })
  });
  assert.match(telegram.reply, /Total: 85 THB/);
  assert.equal(deliveries.length, 1);
});

test('destructive confirmations are isolated by channel and sender', async t => {
  const { dataDir, keys } = await fixture(t);
  await save(dataDir, keys, { type: 'record_expense', data: { amount: '85', date: '2026-11-29', description: 'Coffee' } });
  await handleTelegramUpdate({ update_id: 600, message: { text: 'delete coffee', from: { id: 42 }, chat: { id: 42, type: 'private' } } }, {
    authorizedUserId: 42, dataDir, keys,
    interpret: async () => ({ action: 'delete_record', record_type: 'expense', id: null, target_text: 'coffee' })
  });

  const wrongChannel = await handleWhatsAppMessage({ id: 'wamid.confirm', from: 'user:owner', type: 'text', text: 'yes' }, {
    dataDir, keys, interpret: async () => { throw new Error('confirmation must not be interpreted'); }
  });
  assert.match(wrongChannel.reply, /no pending action/i);
  assert.equal((await readStore(dataDir, keys)).expenses.length, 1);

  const rightChannel = await handleTelegramUpdate({ update_id: 601, message: { text: 'yes', from: { id: 42 }, chat: { id: 42, type: 'private' } } }, {
    authorizedUserId: 42, dataDir, keys, interpret: async () => { throw new Error('confirmation must bypass interpretation'); }
  });
  assert.match(rightChannel.reply, /Deleted .*Coffee/);
  assert.equal((await readStore(dataDir, keys)).expenses.length, 0);
});

test('replayed WhatsApp writes return the original reply without writing twice', async t => {
  const { dataDir, keys } = await fixture(t), deliveries = []; let interpretations = 0;
  const update = { messages: [{ id: 'wamid.replay', from: 'user:owner', type: 'text', text: 'lunch 120' }], nextOffset: '3' };
  const options = {
    dataDir, keys,
    interpret: async () => { interpretations += 1; return { action: 'record_expense', amount: '120', currency: 'THB', date: '2026-11-29', description: 'Lunch', category: null, subcategory: null, notes: '', reply: 'Saved lunch.' }; },
    sendReply: async delivery => deliveries.push(delivery)
  };
  await processWhatsAppUpdate(update, options);
  await processWhatsAppUpdate(update, options);
  assert.equal(interpretations, 1);
  assert.equal((await readStore(dataDir, keys)).expenses.length, 1);
  assert.equal(deliveries.length, 2);
  assert.equal(deliveries[0].text, deliveries[1].text);
});
