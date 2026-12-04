import { randomUUID } from 'node:crypto';

const COLLECTIONS = { income: 'incomes', expense: 'expenses', goal: 'goals', budget: 'budgets', investment: 'investments', schedule: 'schedules' };
const EXPENSE_KEYWORDS = {
  housing: ['rent', 'mortgage'], groceries: ['grocery', 'groceries', 'supermarket'], dining: ['coffee', 'cafe', 'restaurant', 'lunch', 'dinner'],
  transport: ['taxi', 'grab', 'fuel', 'petrol', 'train', 'bus'], health: ['doctor', 'hospital', 'medicine', 'pharmacy'],
  utilities: ['electric', 'water', 'internet', 'phone'], entertainment: ['movie', 'game', 'concert'], shopping: ['clothes', 'equipment', 'shopping']
};
const SEVEN_ELEVEN_PATTERN = /\b(?:7|seven)\s*[-/]?\s*(?:11|eleven)\b/i;
const CATEGORY_ALIASES = {
  food: 'food_and_drinks', foods: 'food_and_drinks', drink: 'food_and_drinks', drinks: 'food_and_drinks', food_and_drink: 'food_and_drinks', food_and_drinks: 'food_and_drinks',
  grocery: 'groceries', groceries: 'groceries', supermarket: 'groceries', supermarkets: 'groceries',
  transport: 'transport', transportation: 'transport', commute: 'transport', commuting: 'transport',
  home: 'housing', house: 'housing', housing: 'housing', rent: 'housing',
  healthcare: 'health', health_care: 'health', medical: 'health', health: 'health',
  utility: 'utilities', utilities: 'utilities', household_bills: 'utilities',
  entertainment: 'entertainment', leisure: 'entertainment', recreation: 'entertainment',
  shop: 'shopping', shops: 'shopping', retail: 'shopping', shopping: 'shopping',
  subscription: 'subscriptions', subscriptions: 'subscriptions',
  gift: 'gifts', gifts: 'gifts', donation: 'donations', donations: 'donations',
  education: 'education', school: 'education', childcare: 'childcare', child_care: 'childcare',
  insurance: 'insurance', tax: 'taxes', taxes: 'taxes', pet: 'pets', pets: 'pets', pet_care: 'pets',
  misc: 'other', miscellaneous: 'other', others: 'other', uncategorized: 'other', unknown: 'other', other: 'other'
};

const now = () => new Date().toISOString();
const dateOnly = value => {
  const text = String(value || '').slice(0, 10);
  const parsed = new Date(`${text}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== text) throw new Error('A valid date in YYYY-MM-DD format is required.');
  return text;
};
const currency = value => {
  const text = String(value || '').toUpperCase();
  if (!/^[A-Z]{3}$/.test(text)) throw new Error('A three-letter currency code is required.');
  return text;
};
const exponent = code => ['JPY', 'KRW', 'VND'].includes(code) ? 0 : ['BHD', 'KWD', 'OMR'].includes(code) ? 3 : 2;

export function toMinor(value, code) {
  const places = exponent(currency(code));
  const text = String(value).trim().replaceAll(',', '');
  const match = text.match(/^(-?)(\d+)(?:\.(\d+))?$/);
  if (!match || (match[3]?.length || 0) > places) throw new Error(`Amount must have at most ${places} decimal places for ${code}.`);
  const fraction = (match[3] || '').padEnd(places, '0');
  return `${match[1]}${BigInt(match[2]) * (10n ** BigInt(places)) + BigInt(fraction || '0')}`;
}

export function fromMinor(value, code) {
  const places = exponent(code), n = BigInt(value), sign = n < 0n ? '-' : '', abs = n < 0n ? -n : n, factor = 10n ** BigInt(places);
  return places ? `${sign}${abs / factor}.${(abs % factor).toString().padStart(places, '0')}` : `${sign}${abs}`;
}

function positiveAmount(data, fallbackCurrency) {
  const code = currency(data.currency || fallbackCurrency), amount_minor = toMinor(data.amount, code);
  if (BigInt(amount_minor) <= 0n) throw new Error('Amount must be greater than zero.');
  return { amount_minor, currency: code };
}
function metadata() { const at = now(); return { id: randomUUID(), created_at: at, updated_at: at }; }
function required(value, name) { const text = String(value || '').trim(); if (!text) throw new Error(`${name} is required.`); return text; }

export function validateAgentName(value) {
  const text = required(value, 'Agent name').normalize('NFKC').replace(/\s+/g, ' ');
  if (text.length > 80) throw new Error('Agent name must be 80 characters or fewer.');
  if (/\p{C}/u.test(text) || /(?:ignore|disregard)\s+(?:all\s+)?(?:previous|prior|system)\s+instructions?/i.test(text)) throw new Error('Agent name contains unsupported content.');
  return text;
}

export function normalizeCategory(value) {
  const key = categoryKey(value);
  return Object.hasOwn(CATEGORY_ALIASES, key) ? CATEGORY_ALIASES[key] : key;
}

function categoryKey(value) {
  const text = String(value || '').trim();
  if (!text) return null;
  return text.normalize('NFKD').replace(/(\p{Script=Latin})\p{M}+/gu, '$1').toLowerCase().replaceAll('&', ' and ').replace(/['’]/g, '').replace(/[^\p{L}\p{M}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '') || null;
}

export function categorizeExpense(description, preferences = {}) {
  const text = String(description || '').toLowerCase();
  for (const [needle, category] of Object.entries(preferences.category_rules || {})) if (text.includes(needle.toLowerCase())) return normalizeCategory(category);
  if (SEVEN_ELEVEN_PATTERN.test(text)) return 'food_and_drinks';
  for (const [category, words] of Object.entries(EXPENSE_KEYWORDS)) if (words.some(word => text.includes(word))) return normalizeCategory(category);
  return 'other';
}

export function normalizeExpenseMerchant(description) {
  const text = required(description, 'Expense description');
  if (!SEVEN_ELEVEN_PATTERN.test(text)) return { description: text, category: null, subcategory: null };
  return { description: text.replace(SEVEN_ELEVEN_PATTERN, '7-Eleven'), category: 'food_and_drinks', subcategory: 'convenience_store' };
}

function recordIncome(store, data) {
  const money = positiveAmount(data, store.preferences.currency);
  const record = { ...metadata(), ...money, date: dateOnly(data.date), source: required(data.source, 'Income source'), category: normalizeCategory(data.category) || 'other', notes: data.notes || '' };
  store.incomes.push(record); return record;
}
function recordExpense(store, data) {
  const money = positiveAmount(data, store.preferences.currency), merchant = normalizeExpenseMerchant(data.description || data.merchant);
  const descriptionKey = categoryKey(merchant.description);
  const requested = normalizeCategory(data.category);
  const rule = Object.entries(store.preferences.category_rules || {}).find(([needle]) => merchant.description.toLowerCase().includes(needle.toLowerCase()));
  const prior = store.expenses.findLast(item => item.category && item.category !== 'other' && categoryKey(item.description) === descriptionKey);
  const inferred = categorizeExpense(merchant.description);
  const topic = descriptionKey?.split('_').filter(word => /\p{L}/u.test(word)).slice(0, 4).join('_');
  const standalone = topic && !/^(?:(?:other|misc|miscellaneous|expense|payment|unknown|uncategorized|purchase|something|stuff|transaction)_?)+$/.test(topic) ? normalizeCategory(topic) : 'other';
  const category = merchant.category || (rule && normalizeCategory(rule[1])) || (requested !== 'other' && requested) || prior?.category || (inferred !== 'other' && inferred) || standalone;
  const suggestedSubcategory = categoryKey(data.subcategory) || (prior?.category === category ? prior.subcategory : null);
  const keyword = Object.hasOwn(EXPENSE_KEYWORDS, category) ? EXPENSE_KEYWORDS[category].find(word => descriptionKey?.split('_').includes(word)) : null;
  const subcategory = merchant.subcategory || suggestedSubcategory || keyword || null;
  const record = { ...metadata(), ...money, date: dateOnly(data.date), description: merchant.description, category, subcategory: subcategory === category ? null : subcategory, payment_method: data.payment_method || '', notes: data.notes || '' };
  store.expenses.push(record); return record;
}
function createGoal(store, data) {
  const code = currency(data.currency || store.preferences.currency), target_minor = toMinor(data.target_amount, code);
  if (BigInt(target_minor) <= 0n) throw new Error('Goal target must be greater than zero.');
  const record = { ...metadata(), name: required(data.name, 'Goal name'), target_minor, currency: code, target_date: data.target_date ? dateOnly(data.target_date) : null, allocations: [], notes: data.notes || '' };
  store.goals.push(record); return record;
}
function allocateGoal(store, data) {
  const goal = store.goals.find(item => item.id === data.goal_id); if (!goal) throw new Error('Goal not found.');
  const amount_minor = toMinor(data.amount, goal.currency); if (BigInt(amount_minor) <= 0n) throw new Error('Allocation must be greater than zero.');
  const allocation = { id: randomUUID(), amount_minor, date: dateOnly(data.date), notes: data.notes || '' };
  goal.allocations.push(allocation); goal.updated_at = now(); return { goal_id: goal.id, ...allocation };
}
function createBudget(store, data) {
  const money = positiveAmount(data, store.preferences.currency), month = String(data.month || '');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('Budget month must use YYYY-MM.');
  const category = normalizeCategory(data.category);
  const existing = store.budgets.find(item => item.month === month && item.category === category && item.currency === money.currency);
  if (existing) { existing.limit_minor = money.amount_minor; existing.updated_at = now(); return existing; }
  const record = { ...metadata(), month, category, limit_minor: money.amount_minor, currency: money.currency };
  store.budgets.push(record); return record;
}
function normalizeInvestmentAction(value) {
  const action = String(value || '').trim().toLowerCase();
  return action === 'buy' ? 'purchase' : action;
}

function recordInvestment(store, data) {
  const allowed = ['contribution', 'purchase', 'sale', 'withdrawal', 'dividend', 'valuation', 'target'];
  const action = normalizeInvestmentAction(data.action);
  if (!allowed.includes(action)) throw new Error(`Investment action must be one of: ${allowed.join(', ')}.`);
  const money = positiveAmount(data, store.preferences.currency);
  const record = { ...metadata(), ...money, date: dateOnly(data.date), action, asset: required(data.asset, 'Investment asset'), quantity: data.quantity == null ? null : String(data.quantity), notes: data.notes || '' };
  store.investments.push(record); return record;
}

const SCHEDULE_TYPES = ['income', 'expense', 'investment'];
const SCHEDULE_FREQUENCIES = ['monthly', 'yearly'];
const SCHEDULE_STATUSES = ['active', 'paused', 'cancelled'];
const NOTIFICATION_CHANNELS = ['telegram', 'whatsapp'];

function notificationChannels(value) {
  if (Array.isArray(value) && value.length === 0) return [];
  if (String(value || '').trim().toLowerCase() === 'none') return [];
  const values = Array.isArray(value) ? value : String(value || '').split(/[,+\s]+/);
  const channels = [...new Set(values.map(item => String(item).toLowerCase()).flatMap(item => item === 'both' ? NOTIFICATION_CHANNELS : [item]).filter(item => NOTIFICATION_CHANNELS.includes(item)))];
  return channels.length ? channels : ['telegram'];
}

function scheduleDate(value, name) {
  return value ? dateOnly(value) : (() => { throw new Error(`${name} is required.`); })();
}

function createSchedule(store, data) {
  const recordType = String(data.record_type || '').toLowerCase();
  if (!SCHEDULE_TYPES.includes(recordType)) throw new Error(`Schedule type must be one of: ${SCHEDULE_TYPES.join(', ')}.`);
  const frequency = String(data.frequency || 'monthly').toLowerCase();
  if (!SCHEDULE_FREQUENCIES.includes(frequency)) throw new Error(`Schedule frequency must be one of: ${SCHEDULE_FREQUENCIES.join(', ')}.`);
  const amountMode = data.amount_mode === 'variable' ? 'variable' : 'fixed';
  const code = currency(data.currency || store.preferences.currency);
  const amount_minor = amountMode === 'fixed' ? toMinor(data.amount, code) : null;
  if (amountMode === 'fixed' && BigInt(amount_minor) <= 0n) throw new Error('Schedule amount must be greater than zero.');
  const startDate = scheduleDate(data.start_date, 'Schedule start date');
  const endDate = data.end_date ? dateOnly(data.end_date) : null;
  if (endDate && endDate < startDate) throw new Error('Schedule end date cannot be before its start date.');
  const day = Number(data.day || startDate.slice(8, 10));
  if (!Number.isInteger(day) || day < 1 || day > 31) throw new Error('Schedule day must be between 1 and 31.');
  const yearlyMonth = frequency === 'yearly' ? Number(data.yearly_month || startDate.slice(5, 7)) : null;
  if (yearlyMonth != null && (!Number.isInteger(yearlyMonth) || yearlyMonth < 1 || yearlyMonth > 12)) throw new Error('Yearly schedule month must be between 1 and 12.');
  const investmentAction = recordType === 'investment' ? normalizeInvestmentAction(data.investment_action || 'contribution') : null;
  if (recordType === 'investment' && !['contribution', 'purchase', 'sale', 'withdrawal', 'dividend'].includes(investmentAction)) throw new Error('Recurring investment action must be contribution, purchase, sale, withdrawal, or dividend.');
  const record = {
    ...metadata(), name: required(data.name || data.source || data.description || data.asset, 'Schedule name'), record_type: recordType,
    amount_mode: amountMode, amount_minor, currency: code, frequency, day, yearly_month: yearlyMonth, start_date: startDate,
    active_from: startDate > now().slice(0, 10) ? startDate : now().slice(0, 10), end_date: endDate, status: 'active',
    source: recordType === 'income' ? required(data.source || data.name, 'Income source') : null,
    description: recordType === 'expense' ? required(data.description || data.name, 'Expense description') : null,
    category: normalizeCategory(data.category), subcategory: recordType === 'expense' ? categoryKey(data.subcategory) : null,
    asset: recordType === 'investment' ? required(data.asset || data.name, 'Investment asset') : null,
    investment_action: investmentAction, notification_channels: notificationChannels(data.notification_channels), notes: data.notes || ''
  };
  store.schedules.push(record);
  return record;
}

function updateSchedule(store, data) {
  const schedule = store.schedules.find(item => item.id === data.id);
  if (!schedule) throw new Error('Schedule not found.');
  const changes = { ...(data.changes || {}) };
  const allowed = ['name', 'amount', 'amount_mode', 'currency', 'frequency', 'day', 'yearly_month', 'start_date', 'end_date', 'source', 'description', 'category', 'subcategory', 'asset', 'investment_action', 'notification_channels', 'notes', 'status'];
  for (const key of Object.keys(changes)) if (!allowed.includes(key)) throw new Error(`Field ${key} cannot be changed on a schedule.`);
  if ('status' in changes && !SCHEDULE_STATUSES.includes(changes.status)) throw new Error(`Schedule status must be one of: ${SCHEDULE_STATUSES.join(', ')}.`);
  if ('frequency' in changes && !SCHEDULE_FREQUENCIES.includes(changes.frequency)) throw new Error('Invalid schedule frequency.');
  if ('currency' in changes && schedule.amount_mode === 'fixed' && !('amount' in changes) && changes.amount_mode !== 'variable') throw new Error('Changing a fixed schedule currency also requires a replacement amount.');
  if ('currency' in changes) changes.currency = currency(changes.currency);
  if ('amount_mode' in changes && !['fixed', 'variable'].includes(changes.amount_mode)) throw new Error('Schedule amount mode must be fixed or variable.');
  if ('amount' in changes) { changes.amount_minor = toMinor(changes.amount, changes.currency || schedule.currency); if (BigInt(changes.amount_minor) <= 0n) throw new Error('Schedule amount must be greater than zero.'); delete changes.amount; }
  if ('amount_mode' in changes && changes.amount_mode === 'variable') changes.amount_minor = null;
  if ('amount_mode' in changes && changes.amount_mode === 'fixed' && !('amount_minor' in changes) && !schedule.amount_minor) throw new Error('A fixed schedule requires an amount.');
  if ('day' in changes) { changes.day = Number(changes.day); if (!Number.isInteger(changes.day) || changes.day < 1 || changes.day > 31) throw new Error('Schedule day must be between 1 and 31.'); }
  if ('yearly_month' in changes) { changes.yearly_month = Number(changes.yearly_month); if (!Number.isInteger(changes.yearly_month) || changes.yearly_month < 1 || changes.yearly_month > 12) throw new Error('Yearly schedule month must be between 1 and 12.'); }
  if ('start_date' in changes) changes.start_date = dateOnly(changes.start_date);
  if ('end_date' in changes) changes.end_date = changes.end_date ? dateOnly(changes.end_date) : null;
  if ('category' in changes) changes.category = normalizeCategory(changes.category);
  if ('subcategory' in changes) changes.subcategory = categoryKey(changes.subcategory);
  if ('notification_channels' in changes) changes.notification_channels = notificationChannels(changes.notification_channels);
  if (changes.status === 'active' && schedule.status !== 'active') changes.active_from = now().slice(0, 10);
  Object.assign(schedule, changes, { updated_at: now() });
  return schedule;
}

function occurrenceDueDate(schedule, year, month) {
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${String(month).padStart(2, '0')}-${String(Math.min(schedule.day, lastDay)).padStart(2, '0')}`;
}

export function enqueue(store, key, channels, text, metadataValue = {}) {
  for (const channel of channels) if (!store.notification_outbox.some(item => item.key === `${key}:${channel}`)) store.notification_outbox.push({ id: randomUUID(), key: `${key}:${channel}`, channel, text, metadata: metadataValue, created_at: now(), sent_at: null });
}

function createScheduledRecord(store, schedule, dueDate, amount) {
  let record;
  if (schedule.record_type === 'income') record = recordIncome(store, { amount, currency: schedule.currency, date: dueDate, source: schedule.source, category: schedule.category, notes: schedule.notes });
  else if (schedule.record_type === 'expense') record = recordExpense(store, { amount, currency: schedule.currency, date: dueDate, description: schedule.description, category: schedule.category, subcategory: schedule.subcategory, notes: schedule.notes });
  else record = recordInvestment(store, { amount, currency: schedule.currency, date: dueDate, action: schedule.investment_action, asset: schedule.asset, notes: schedule.notes });
  record.schedule_id = schedule.id;
  record.schedule_occurrence = dueDate.slice(0, schedule.frequency === 'monthly' ? 7 : 4);
  return record;
}

function postVariableOccurrence(store, data) {
  const schedule = store.schedules.find(item => item.id === data.schedule_id);
  if (!schedule || schedule.amount_mode !== 'variable') throw new Error('Variable schedule not found.');
  const dueDate = dateOnly(data.date);
  const occurrenceKey = `${schedule.id}:${dueDate.slice(0, schedule.frequency === 'monthly' ? 7 : 4)}`;
  const occurrence = store.schedule_occurrences.find(item => item.key === occurrenceKey);
  if (occurrence?.status === 'posted') throw new Error('This scheduled occurrence was already recorded.');
  const record = createScheduledRecord(store, schedule, dueDate, data.amount);
  if (occurrence) Object.assign(occurrence, { status: 'posted', record_id: record.id, posted_at: now() });
  else store.schedule_occurrences.push({ key: occurrenceKey, schedule_id: schedule.id, due_date: dueDate, status: 'posted', record_id: record.id, posted_at: now() });
  return record;
}

export function applyCommand(store, command) {
  if (!command || typeof command !== 'object') throw new Error('A Finance OS command is required.');
  if (command.idempotency_key) {
    const previous = store.processed_messages.find(item => item.key === command.idempotency_key);
    if (previous) return { ...previous.receipt, duplicate: true };
  }
  let result;
  switch (command.type) {
    case 'record_income': result = recordIncome(store, command.data || {}); break;
    case 'record_expense': result = recordExpense(store, command.data || {}); break;
    case 'create_goal': result = createGoal(store, command.data || {}); break;
    case 'allocate_goal': result = allocateGoal(store, command.data || {}); break;
    case 'create_budget': result = createBudget(store, command.data || {}); break;
    case 'record_investment': result = recordInvestment(store, command.data || {}); break;
    case 'create_schedule': result = createSchedule(store, command.data || {}); break;
    case 'update_schedule': result = updateSchedule(store, command.data || {}); break;
    case 'record_schedule_occurrence': result = postVariableOccurrence(store, command.data || {}); break;
    case 'set_preference': {
      const key = required(command.data?.key, 'Preference key');
      if (!['currency', 'timezone', 'agent_name', 'category_rules'].includes(key)) throw new Error('Unsupported preference.');
      let value = command.data.value;
      if (key === 'currency') value = currency(value);
      if (key === 'timezone') { try { new Intl.DateTimeFormat('en', { timeZone: value }).format(); } catch { throw new Error('A valid IANA timezone is required.'); } }
      if (key === 'agent_name') value = validateAgentName(value);
      if (key === 'category_rules' && (!value || typeof value !== 'object' || Array.isArray(value))) throw new Error('Category rules must be an object mapping text to category names.');
      if (key === 'category_rules') {
        value = Object.fromEntries(Object.entries(value).map(([needle, category]) => {
          const normalized = normalizeCategory(category);
          if (!String(needle).trim() || !normalized) throw new Error('Category rules require non-empty match text and category names.');
          return [needle, normalized];
        }));
      }
      store.preferences[key] = value; result = { key, value }; break;
    }
    case 'update_record': result = updateRecord(store, command.data || {}); break;
    case 'delete_record': result = deleteRecord(store, command.data || {}); break;
    case 'delete_all_expenses': {
      const deleted = store.expenses.length;
      store.expenses = [];
      result = { deleted, record_type: 'expense' };
      break;
    }
    default: throw new Error('Unsupported Finance OS command.');
  }
  const receipt = { saved: true, type: command.type, result };
  if (command.idempotency_key) {
    store.processed_messages.push({ key: command.idempotency_key, receipt, processed_at: now() });
    if (store.processed_messages.length > 1000) store.processed_messages.splice(0, store.processed_messages.length - 1000);
  }
  return receipt;
}

function collection(store, type) { const name = COLLECTIONS[type]; if (!name) throw new Error('Unknown record type.'); return store[name]; }
function updateRecord(store, data) {
  const list = collection(store, data.record_type), record = list.find(item => item.id === data.id); if (!record) throw new Error('Record not found.');
  const changes = { ...(data.changes || {}) }; delete changes.id; delete changes.created_at;
  const allowed = {
    income: ['amount', 'currency', 'date', 'source', 'category', 'notes'], expense: ['amount', 'currency', 'date', 'description', 'category', 'subcategory', 'payment_method', 'notes'],
    goal: ['name', 'target_amount', 'currency', 'target_date', 'notes'], budget: ['limit', 'currency', 'month', 'category'],
    investment: ['amount', 'currency', 'date', 'action', 'asset', 'quantity', 'notes']
  }[data.record_type];
  for (const key of Object.keys(changes)) if (!allowed.includes(key)) throw new Error(`Field ${key} cannot be changed on this record.`);
  if ('currency' in changes && !('amount' in changes || 'target_amount' in changes || 'limit' in changes)) throw new Error('Changing currency also requires a replacement amount.');
  if ('currency' in changes) changes.currency = currency(changes.currency);
  if ('date' in changes) changes.date = dateOnly(changes.date);
  if ('target_date' in changes && changes.target_date) changes.target_date = dateOnly(changes.target_date);
  if ('month' in changes && !/^\d{4}-(0[1-9]|1[0-2])$/.test(changes.month)) throw new Error('Budget month must use YYYY-MM.');
  if ('amount' in changes) { changes.amount_minor = toMinor(changes.amount, changes.currency || record.currency); if (BigInt(changes.amount_minor) <= 0n) throw new Error('Amount must be greater than zero.'); delete changes.amount; }
  if ('target_amount' in changes) { changes.target_minor = toMinor(changes.target_amount, changes.currency || record.currency); if (BigInt(changes.target_minor) <= 0n) throw new Error('Goal target must be greater than zero.'); delete changes.target_amount; }
  if ('limit' in changes) { changes.limit_minor = toMinor(changes.limit, changes.currency || record.currency); if (BigInt(changes.limit_minor) <= 0n) throw new Error('Budget limit must be greater than zero.'); delete changes.limit; }
  if ('action' in changes && !['contribution', 'purchase', 'sale', 'withdrawal', 'dividend', 'valuation', 'target'].includes(changes.action)) throw new Error('Invalid investment action.');
  if ('category' in changes) changes.category = normalizeCategory(changes.category);
  if (data.record_type === 'expense') {
    const merchant = normalizeExpenseMerchant(changes.description || record.description);
    changes.description = merchant.description;
    if (merchant.category) changes.category = merchant.category;
    if (merchant.subcategory) changes.subcategory = merchant.subcategory;
  }
  Object.assign(record, changes, { updated_at: now() }); return record;
}
function deleteRecord(store, data) {
  const list = collection(store, data.record_type), index = list.findIndex(item => item.id === data.id); if (index < 0) throw new Error('Record not found.');
  const [removed] = list.splice(index, 1); return { id: removed.id, deleted: true };
}

const inRange = (date, from, to) => (!from || date >= from) && (!to || date <= to);
const totals = (records, field = 'amount_minor') => Object.fromEntries([...records.reduce((map, item) => map.set(item.currency, (map.get(item.currency) || 0n) + BigInt(item[field])), new Map())].map(([code, value]) => [code, { amount_minor: value.toString(), amount: fromMinor(value, code) }]));

function summaryRange(options) {
  const month = options.month == null ? null : String(options.month);
  if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('Summary month must use YYYY-MM.');
  const monthFrom = month ? `${month}-01` : null;
  const monthTo = month ? new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10) : null;
  return {
    from: options.from ? dateOnly(options.from) : monthFrom,
    to: options.to ? dateOnly(options.to) : monthTo,
    month
  };
}

function shiftMonth(month, offset) {
  const date = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + offset, 1));
  return date.toISOString().slice(0, 7);
}

export function localMonth(store) {
  const parts = new Intl.DateTimeFormat('en', { timeZone: store.preferences.timezone, year: 'numeric', month: '2-digit' }).formatToParts(new Date());
  return `${parts.find(item => item.type === 'year').value}-${parts.find(item => item.type === 'month').value}`;
}

const sumMinor = records => records.reduce((sum, item) => sum + BigInt(item.amount_minor), 0n);

export function budgetImpact(store, expense) {
  const month = expense.date.slice(0, 7);
  return store.budgets.filter(item => item.month === month && item.currency === expense.currency && (!item.category || item.category === expense.category)).map(budget => {
    const spent = sumMinor(store.expenses.filter(item => item.date.startsWith(month) && item.currency === budget.currency && (!budget.category || item.category === budget.category)));
    const limit = BigInt(budget.limit_minor), remaining = limit - spent;
    return { category: budget.category, currency: budget.currency, limit: fromMinor(limit, budget.currency), spent: fromMinor(spent, budget.currency), remaining: fromMinor(remaining, budget.currency), utilization: Number(spent * 10000n / limit) / 100, exceeded: remaining < 0n };
  }).sort((a, b) => Number(Boolean(b.category)) - Number(Boolean(a.category)));
}

export function financialInsights(store, options = {}) {
  const month = options.month || localMonth(store);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('Insight month must use YYYY-MM.');
  const previousSix = Array.from({ length: 6 }, (_, index) => shiftMonth(month, -(index + 1)));
  const previousThree = previousSix.slice(0, 3);
  const currentIncome = store.incomes.filter(item => item.date.startsWith(month));
  const currentExpenses = store.expenses.filter(item => item.date.startsWith(month));
  const currencies = [...new Set([...currentIncome, ...currentExpenses, ...store.budgets.filter(item => item.month === month), ...store.schedules.filter(item => item.status === 'active')].map(item => item.currency))].sort();
  const byCurrency = {};
  for (const code of currencies) {
    const incomes = currentIncome.filter(item => item.currency === code), expenses = currentExpenses.filter(item => item.currency === code);
    const incomeMinor = sumMinor(incomes), expenseMinor = sumMinor(expenses), netMinor = incomeMinor - expenseMinor;
    const categoryMinor = new Map();
    for (const expense of expenses) categoryMinor.set(expense.category || 'other', (categoryMinor.get(expense.category || 'other') || 0n) + BigInt(expense.amount_minor));
    const categories = Object.fromEntries([...categoryMinor].sort((a, b) => a[1] === b[1] ? 0 : a[1] > b[1] ? -1 : 1).map(([category, amount]) => [category, fromMinor(amount, code)]));
    const budgetRows = budgetSummary(store, month).budgets.filter(item => item.currency === code).map(item => ({ category: item.category, limit: fromMinor(item.limit_minor, code), spent: item.spent, remaining: item.remaining, remaining_minor: item.remaining_minor, utilization: item.utilization }));
    const alerts = budgetRows.filter(item => item.utilization >= 80).map(item => ({ severity: item.utilization >= 100 ? 'exceeded' : 'approaching', category: item.category || 'overall', utilization: item.utilization, amount: item.utilization >= 100 ? fromMinor(-BigInt(item.remaining_minor), code) : item.remaining }));
    const budgets = budgetRows.map(({ remaining_minor, ...item }) => item);
    const observedPriorMonths = previousThree.filter(value => store.incomes.some(item => item.date.startsWith(value) && item.currency === code) || store.expenses.some(item => item.date.startsWith(value) && item.currency === code));
    const priorCategory = new Map();
    for (const expense of store.expenses.filter(item => previousThree.includes(item.date.slice(0, 7)) && item.currency === code)) {
      const key = expense.category || 'other'; priorCategory.set(key, (priorCategory.get(key) || 0n) + BigInt(expense.amount_minor));
    }
    const trends = [...categoryMinor].map(([category, amount]) => {
      const average = observedPriorMonths.length ? (priorCategory.get(category) || 0n) / BigInt(observedPriorMonths.length) : 0n;
      return { category, current: fromMinor(amount, code), prior_three_month_average: observedPriorMonths.length === 3 ? fromMinor(average, code) : null, change_percent: observedPriorMonths.length === 3 && average > 0n ? Number((amount - average) * 10000n / average) / 100 : null };
    }).filter(item => item.change_percent == null || item.change_percent >= 20).sort((a, b) => (b.change_percent ?? Infinity) - (a.change_percent ?? Infinity));
    const history = previousSix.map(value => ({ month: value, income: fromMinor(sumMinor(store.incomes.filter(item => item.date.startsWith(value) && item.currency === code)), code), expenses: fromMinor(sumMinor(store.expenses.filter(item => item.date.startsWith(value) && item.currency === code)), code) }));
    const relevantSchedule = item => item.status === 'active' && item.frequency === 'monthly' && item.amount_mode === 'fixed' && item.currency === code && item.start_date <= `${month}-31` && (!item.end_date || item.end_date >= `${month}-01`);
    const fixedExpenses = store.schedules.filter(item => relevantSchedule(item) && item.record_type === 'expense');
    const fixedInvestments = store.schedules.filter(item => relevantSchedule(item) && item.record_type === 'investment');
    const largest = [...expenses].sort((a, b) => BigInt(a.amount_minor) === BigInt(b.amount_minor) ? 0 : BigInt(a.amount_minor) > BigInt(b.amount_minor) ? -1 : 1).slice(0, 5).map(item => ({ id: item.id, description: item.description, category: item.category, amount: fromMinor(item.amount_minor, code), date: item.date }));
    const suggestions = [];
    for (const alert of alerts.filter(item => item.severity === 'exceeded')) suggestions.push(`Review ${alert.category.replaceAll('_', ' ')} spending; it is over its ${month} budget.`);
    if (incomeMinor > 0n && netMinor < 0n) suggestions.push('Expenses currently exceed recorded income for this month; review large and discretionary categories.');
    else if (incomeMinor > 0n && netMinor * 100n / incomeMinor < 10n) suggestions.push('The recorded savings rate is below 10% this month; review whether fixed commitments or flexible spending can be adjusted.');
    byCurrency[code] = {
      income: fromMinor(incomeMinor, code), expenses: fromMinor(expenseMinor, code), net: fromMinor(netMinor, code),
      savings_rate: incomeMinor > 0n ? Number(netMinor * 10000n / incomeMinor) / 100 : null,
      history_complete_months: observedPriorMonths.length,
      categories, budgets, alerts, trends, history, largest_expenses: largest,
      fixed_monthly_expenses: fromMinor(sumMinor(fixedExpenses), code), fixed_monthly_investments: fromMinor(sumMinor(fixedInvestments), code), suggestions
    };
  }
  const awaitingBills = store.schedule_occurrences.filter(item => item.status === 'awaiting_amount').map(item => {
    const schedule = store.schedules.find(value => value.id === item.schedule_id);
    return { schedule_id: item.schedule_id, name: schedule?.name || 'Scheduled bill', due_date: item.due_date, currency: schedule?.currency || null };
  });
  return { kind: 'insights', month, comparison_note: 'Current-month totals may be partial; trend baselines use the previous three complete calendar months.', currencies: byCurrency, awaiting_bills: awaitingBills };
}

export function summarize(store, kind = 'overview', options = {}) {
  const { from, to, month } = summaryRange(options), period = { from, to, month };
  if (kind === 'income') {
    const records = store.incomes.filter(item => inRange(item.date, from, to)); return { kind, period, totals: totals(records), records, by_month: periodTotals(records, 7), by_year: periodTotals(records, 4), by_source: groupTotals(records, 'source'), by_category: groupTotals(records, 'category') };
  }
  if (kind === 'expenses') {
    const category = normalizeCategory(options.category);
    const records = store.expenses.filter(item => inRange(item.date, from, to) && (!category || (item.category || 'other') === category));
    const budgets = budgetsForPeriod(store, period).filter(item => !category || item.category === category);
    return { kind, period, category, totals: totals(records), records, budgets, by_day: periodTotals(records, 10), by_week: periodTotals(records, isoWeek), by_month: periodTotals(records, 7), by_year: periodTotals(records, 4), by_category: groupTotals(records, 'category') };
  }
  if (kind === 'goals') return { kind, goals: store.goals.map(goal => { const allocated = goal.allocations.reduce((sum, item) => sum + BigInt(item.amount_minor), 0n); return { ...goal, allocated_minor: allocated.toString(), allocated: fromMinor(allocated, goal.currency), remaining_minor: (BigInt(goal.target_minor) - allocated).toString(), remaining: fromMinor(BigInt(goal.target_minor) - allocated, goal.currency), utilization: Number(allocated * 10000n / BigInt(goal.target_minor)) / 100 }; }) };
  if (kind === 'budgets') return budgetSummary(store, options.month);
  if (kind === 'investments') return investmentSummary(store);
  if (kind === 'schedules') return { kind, schedules: store.schedules.map(item => ({ ...item, amount: item.amount_minor == null ? null : fromMinor(item.amount_minor, item.currency) })) };
  if (kind === 'insights') return financialInsights(store, options);
  if (kind === 'preferences') return { kind, preferences: store.preferences };
  const expenseDetails = summarize(store, 'expenses', options);
  const investmentRecords = store.investments.filter(item => inRange(item.date, from, to));
  return { kind: 'overview', period, income: totals(store.incomes.filter(item => inRange(item.date, from, to))), expenses: expenseDetails.totals, expense_details: expenseDetails, goals: summarize(store, 'goals').goals, budgets: expenseDetails.budgets, investments: investmentSummary({ investments: investmentRecords }).assets };
}

export function processDueAutomations(store, todayValue) {
  const today = dateOnly(todayValue);
  const created = [], awaiting = [];
  for (const schedule of store.schedules.filter(item => item.status === 'active')) {
    const start = schedule.active_from > schedule.start_date ? schedule.active_from : schedule.start_date;
    const startYear = Number(start.slice(0, 4)), startMonth = Number(start.slice(5, 7));
    const endYear = Number(today.slice(0, 4)), endMonth = Number(today.slice(5, 7));
    const candidates = [];
    if (schedule.frequency === 'monthly') {
      for (let cursor = startYear * 12 + startMonth - 1; cursor <= endYear * 12 + endMonth - 1; cursor++) candidates.push(occurrenceDueDate(schedule, Math.floor(cursor / 12), cursor % 12 + 1));
    } else {
      for (let year = startYear; year <= endYear; year++) candidates.push(occurrenceDueDate(schedule, year, schedule.yearly_month));
    }
    for (const dueDate of candidates) {
      if (dueDate < start || dueDate > today || (schedule.end_date && dueDate > schedule.end_date)) continue;
      const period = dueDate.slice(0, schedule.frequency === 'monthly' ? 7 : 4), key = `${schedule.id}:${period}`;
      if (store.schedule_occurrences.some(item => item.key === key)) continue;
      if (schedule.amount_mode === 'variable') {
        store.schedule_occurrences.push({ key, schedule_id: schedule.id, due_date: dueDate, status: 'awaiting_amount', record_id: null, created_at: now() });
        const text = `${schedule.name} is due for ${period}. Reply with the amount to record it. Schedule ID: ${schedule.id.slice(0, 8)}.`;
        enqueue(store, `schedule:${key}:due`, schedule.notification_channels, text, { schedule_id: schedule.id, due_date: dueDate });
        awaiting.push({ schedule_id: schedule.id, due_date: dueDate });
      } else {
        const amount = fromMinor(schedule.amount_minor, schedule.currency), record = createScheduledRecord(store, schedule, dueDate, amount);
        store.schedule_occurrences.push({ key, schedule_id: schedule.id, due_date: dueDate, status: 'posted', record_id: record.id, posted_at: now() });
        const impacts = schedule.record_type === 'expense' ? budgetImpact(store, record) : [];
        const budgetText = impacts.length ? ` ${impacts.map(item => item.exceeded ? `${item.category || 'overall'} budget is over by ${String(item.remaining).replace(/^-/, '')} ${item.currency}` : `${item.category || 'overall'} budget has ${item.remaining} ${item.currency} remaining`).join('; ')}.` : '';
        const text = `Added ${schedule.name}: ${amount} ${schedule.currency} for ${period}. Record ID: ${record.id.slice(0, 8)}. Schedule ID: ${schedule.id.slice(0, 8)}.${budgetText}`;
        enqueue(store, `schedule:${key}:posted`, schedule.notification_channels, text, { schedule_id: schedule.id, record_id: record.id });
        created.push(record);
      }
    }
  }

  const month = today.slice(0, 7);
  if (!store.budget_rollovers.some(item => item.month === month)) {
    const current = store.budgets.filter(item => item.month === month);
    const earlierMonths = [...new Set(store.budgets.map(item => item.month).filter(value => value < month))].sort().reverse();
    const sourceMonth = earlierMonths[0] || null;
    if (!current.length && sourceMonth) {
      for (const budget of store.budgets.filter(item => item.month === sourceMonth)) store.budgets.push({ ...budget, ...metadata(), month });
    }
    const assigned = store.budgets.filter(item => item.month === month);
    if (assigned.length) {
      const lines = assigned.map(item => `${item.category || 'overall'}: ${fromMinor(item.limit_minor, item.currency)} ${item.currency}`).join('\n');
      enqueue(store, `budget:${month}:rollover`, NOTIFICATION_CHANNELS, `${month} budgets are assigned${sourceMonth && !current.length ? ` from ${sourceMonth}` : ''}:\n${lines}\nTell me any category you want to update; all others will stay the same.`, { month, source_month: sourceMonth });
    }
    store.budget_rollovers.push({ month, source_month: sourceMonth, processed_at: now() });
  }
  return { created, awaiting, month };
}

function groupTotals(records, key) {
  const groups = new Map();
  for (const item of records) {
    const label = item[key] || 'other';
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(item);
  }
  return Object.fromEntries([...groups].map(([label, entries]) => [label, totals(entries)]));
}
function periodTotals(records, length) {
  const copy = records.map(item => ({ ...item, period: typeof length === 'function' ? length(item.date) : item.date.slice(0, length) }));
  return groupTotals(copy, 'period');
}
function isoWeek(date) {
  const value = new Date(`${date}T00:00:00Z`), day = value.getUTCDay() || 7;
  value.setUTCDate(value.getUTCDate() + 4 - day);
  const year = value.getUTCFullYear(), first = new Date(Date.UTC(year, 0, 1));
  return `${year}-W${String(Math.ceil((((value - first) / 86400000) + 1) / 7)).padStart(2, '0')}`;
}
function budgetsForPeriod(store, period) {
  if (!period.from && !period.to) return [];
  const months = [...new Set(store.budgets.map(item => item.month))].filter(month => inRange(month, period.from?.slice(0, 7), period.to?.slice(0, 7))).sort();
  return months.flatMap(month => budgetSummary(store, month, period.to).budgets);
}

function budgetSummary(store, requestedMonth, through) {
  const month = requestedMonth || localMonth(store);
  const budgets = store.budgets.filter(item => item.month === month).map(budget => {
    const spent = sumMinor(store.expenses.filter(item => item.date.startsWith(month) && (!through || item.date <= through) && item.currency === budget.currency && (!budget.category || item.category === budget.category)));
    const limit = BigInt(budget.limit_minor); return { ...budget, spent_minor: spent.toString(), spent: fromMinor(spent, budget.currency), remaining_minor: (limit - spent).toString(), remaining: fromMinor(limit - spent, budget.currency), utilization: Number(spent * 10000n / limit) / 100 };
  });
  return { kind: 'budgets', month, budgets };
}
function investmentSummary(store) {
  const names = [...new Set(store.investments.map(item => `${item.asset}\0${item.currency}`))];
  const assets = names.map(key => {
    const [asset, code] = key.split('\0'), records = store.investments.filter(item => item.asset === asset && item.currency === code);
    const sum = action => records.filter(item => item.action === action).reduce((n, item) => n + BigInt(item.amount_minor), 0n);
    const contributions = sum('contribution'), purchases = sum('purchase'), sales = sum('sale'), withdrawals = sum('withdrawal'), dividends = sum('dividend');
    const valuationRecord = records.filter(item => item.action === 'valuation').sort((a, b) => b.date.localeCompare(a.date))[0];
    const targetRecord = records.filter(item => item.action === 'target').sort((a, b) => b.date.localeCompare(a.date))[0];
    const invested = contributions || purchases, valuation = valuationRecord ? BigInt(valuationRecord.amount_minor) : null;
    const profit = valuation === null || invested === 0n ? null : valuation + sales + withdrawals + dividends - invested;
    return { asset, currency: code, contributions: fromMinor(contributions, code), purchases: fromMinor(purchases, code), sales: fromMinor(sales, code), withdrawals: fromMinor(withdrawals, code), dividends: fromMinor(dividends, code), current_value: valuation === null ? null : fromMinor(valuation, code), target: targetRecord ? fromMinor(targetRecord.amount_minor, code) : null, profit_loss: profit === null ? null : fromMinor(profit, code), profit_basis: profit === null ? 'insufficient data' : contributions ? 'current value + returns - contributions' : 'current value + returns - purchases' };
  });
  return { kind: 'investments', assets, note: 'Profit/loss is only shown when a current valuation and contribution or purchase basis exist.' };
}

export function listRecords(store, type) { return collection(store, type).map(item => ({ ...item })); }
