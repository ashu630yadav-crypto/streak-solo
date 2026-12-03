/* Streak Solo — growth dashboard frontend */
'use strict';

const EMOJIS = [
  '📚', '📖', '🏃', '💪', '🧘', '🥗', '💧', '😴',
  '🧠', '✍️', '🎯', '💻', '🎸', '🌅', '🚭', '🧹',
  '🙏', '🎨', '🗣️', '🧑‍💻'
];

const CATEGORIES = [
  { id: 'programming', label: 'Programming', emoji: '💻', color: '#4dabf7' },
  { id: 'academics', label: 'Academics', emoji: '📚', color: '#ffd43b' },
  { id: 'fitness', label: 'Fitness', emoji: '🏃', color: '#2dd4a7' },
  { id: 'reading', label: 'Reading', emoji: '📖', color: '#a78bfa' },
  { id: 'growth', label: 'Personal Growth', emoji: '🧠', color: '#ff9a4d' },
  { id: 'other', label: 'Other', emoji: '✨', color: '#9aa3b5' },
];

const CATEGORY_MAP = Object.fromEntries(CATEGORIES.map((category) => [category.id, category]));
const VIEWS = ['overview', 'tracker', 'analytics', 'goals', 'habits', 'journal', 'achievements', 'reports'];
const USERS = ['me'];
const POLL_MS = 3500;

const state = {
  data: null,
  selected: todayLocal(),
  month: null,
  lastToday: null,
  scrolledMonth: null,
  flash: null,
  journalDate: todayLocal(),
  view: 'overview',
  chartRange: 30,
  editingId: null,
  deletingId: null,
  editingGoalId: null,
  loaded: false,
  offline: false,
};

let writeChain = Promise.resolve();
let opSeq = 0;
const pendingMarks = new Map();
let productivityChart = null;
let categoryChart = null;
let monthlyChart = null;

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

/* Send writes one at a time so two responses can't race each other. */
function enqueueWrite(fn) {
  const next = writeChain.then(fn, fn);
  writeChain = next.catch(() => {});
  return next;
}

/* Take fresh server data, then re-apply optimistic marks still waiting in the queue. */
function commitServerState(data) {
  state.data = data;
  if (!state.selected || state.selected > data.today) state.selected = data.today;
  if (!state.journalDate || state.journalDate > data.today) state.journalDate = data.today;
  for (const op of pendingMarks.values()) {
    if (state.data.tasks.some((task) => task.id === op.taskId)) {
      applyMarkLocal(op.taskId, op.user, op.day, op.status);
    }
  }
  render();
}

/* --------------------------------------------------------------------------
   Helpers
   -------------------------------------------------------------------------- */

const esc = (value = '') => String(value).replace(/[&<>"']/g, (ch) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[ch]));

function pad(n) { return String(n).padStart(2, '0'); }

function isoOf(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function dateFrom(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d, 12, 0, 0);
}

function todayLocal() { return isoOf(new Date()); }

function isoAdd(iso, delta) {
  const d = dateFrom(iso);
  d.setDate(d.getDate() + delta);
  return isoOf(d);
}

function daysBetween(a, b) {
  return Math.round((dateFrom(b) - dateFrom(a)) / 86400000);
}

function daysInRange(start, end) {
  if (!start || !end || start > end) return [];
  const days = [];
  let cursor = start;
  while (cursor <= end && days.length < 4000) {
    days.push(cursor);
    cursor = isoAdd(cursor, 1);
  }
  return days;
}

function lastNDaysEnding(end, n) {
  return Array.from({ length: n }, (_, i) => isoAdd(end, i - (n - 1)));
}

function lastNDays(n) {
  return lastNDaysEnding(state.data ? state.data.today : todayLocal(), n);
}

function startOfWeek(iso) {
  const d = dateFrom(iso);
  return isoAdd(iso, -((d.getDay() + 6) % 7));
}

function monthStart(iso) {
  const d = dateFrom(iso);
  return isoOf(new Date(d.getFullYear(), d.getMonth(), 1, 12));
}

function monthEnd(iso) {
  const d = dateFrom(iso);
  return isoOf(new Date(d.getFullYear(), d.getMonth() + 1, 0, 12));
}

const fmtLong = (iso) => new Intl.DateTimeFormat('en-GB', {
  weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
}).format(dateFrom(iso));

const fmtMedium = (iso) => new Intl.DateTimeFormat('en-GB', {
  weekday: 'short', day: 'numeric', month: 'short', year: 'numeric',
}).format(dateFrom(iso));

const fmtShort = (iso) => new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'short',
}).format(dateFrom(iso));

const fmtWeekday = (iso) => new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
}).format(dateFrom(iso));

const fmtMonthShort = (iso) => new Intl.DateTimeFormat('en-GB', {
  month: 'short',
}).format(dateFrom(iso));

const fmtMonthYear = (iso) => new Intl.DateTimeFormat('en-GB', {
  month: 'short', year: '2-digit',
}).format(dateFrom(iso));

function initialOf(name) {
  return (name || '?').trim().charAt(0).toUpperCase() || '?';
}

function categoryOf(task) {
  return CATEGORY_MAP[task && task.category] || CATEGORY_MAP.other;
}

/* --------------------------------------------------------------------------
   API
   -------------------------------------------------------------------------- */

async function request(url, body) {
  const options = body
    ? {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }
    : {};
  const response = await fetch(url, options);
  let payload = null;
  try { payload = await response.json(); } catch (_) { /* ignore */ }
  if (!response.ok) {
    throw new Error(payload && payload.error ? payload.error : `Request failed (${response.status})`);
  }
  return payload;
}

const API = {
  data: () => request('/api/data'),
  mark: (payload) => request('/api/mark', payload),
  addTask: (payload) => request('/api/tasks', payload),
  updateTask: (payload) => request('/api/tasks/update', payload),
  deleteTask: (payload) => request('/api/tasks/delete', payload),
  names: (payload) => request('/api/names', payload),
  journal: (payload) => request('/api/journal', payload),
  saveGoal: (payload) => request('/api/goals/save', payload),
  deleteGoal: (payload) => request('/api/goals/delete', payload),
};

/* --------------------------------------------------------------------------
   Data helpers
   -------------------------------------------------------------------------- */

function recOf(taskId, user = 'me') {
  return state.data?.records?.[taskId]?.[user] || {};
}

function statusOf(taskId, user, day) {
  return state.data?.records?.[taskId]?.[user]?.[day] || null;
}

function applyMarkLocal(taskId, user, day, status) {
  const records = state.data.records;
  if (!records[taskId]) records[taskId] = {};
  if (!records[taskId][user]) records[taskId][user] = {};
  const rec = records[taskId][user];
  if (status) rec[day] = status;
  else delete rec[day];
  if (!Object.keys(rec).length) delete records[taskId][user];
  if (!Object.keys(records[taskId]).length) delete records[taskId];
}

function currentStreakAt(taskId, user, asOf) {
  const rec = recOf(taskId, user);
  if (rec[asOf] === 'missed') return 0;
  let cursor = rec[asOf] === 'done' ? asOf : isoAdd(asOf, -1);
  let count = 0;
  while (rec[cursor] === 'done' && count < 4000) {
    count += 1;
    cursor = isoAdd(cursor, -1);
  }
  return count;
}

function currentStreak(taskId, user = 'me') {
  return currentStreakAt(taskId, user, state.data.today);
}

function bestCurrentStreakAt(user, asOf) {
  return state.data.tasks.reduce((best, task) => Math.max(best, currentStreakAt(task.id, user, asOf)), 0);
}

function bestCurrentStreak(user = 'me') {
  return bestCurrentStreakAt(user, state.data.today);
}

function bestStreakForTask(taskId, user = 'me') {
  const rec = recOf(taskId, user);
  const days = Object.keys(rec).filter((day) => rec[day] === 'done').sort();
  let best = 0;
  let run = 0;
  let previous = null;
  for (const day of days) {
    run = previous && daysBetween(previous, day) === 1 ? run + 1 : 1;
    best = Math.max(best, run);
    previous = day;
  }
  return best;
}

function bestStreakEver(user = 'me') {
  return state.data.tasks.reduce((best, task) => Math.max(best, bestStreakForTask(task.id, user)), 0);
}

function taskDoneTotal(taskId, user = 'me') {
  return Object.values(recOf(taskId, user)).filter((value) => value === 'done').length;
}

function totalDone(user = 'me') {
  return state.data.tasks.reduce((sum, task) => sum + taskDoneTotal(task.id, user), 0);
}

function allTimeCounts(user = 'me') {
  let done = 0;
  let missed = 0;
  for (const task of state.data.tasks) {
    for (const value of Object.values(recOf(task.id, user))) {
      if (value === 'done') done += 1;
      else if (value === 'missed') missed += 1;
    }
  }
  return { done, missed, marks: done + missed };
}

function productiveDaysAllTime(user = 'me') {
  const days = new Set();
  for (const task of state.data.tasks) {
    const rec = recOf(task.id, user);
    for (const [day, value] of Object.entries(rec)) {
      if (value === 'done') days.add(day);
    }
  }
  return days.size;
}

function weekCount(user = 'me') {
  const days = new Set(lastNDays(7));
  return state.data.tasks.reduce((sum, task) => {
    const rec = recOf(task.id, user);
    return sum + Object.entries(rec).filter(([day, value]) => value === 'done' && days.has(day)).length;
  }, 0);
}

function statsFor(user, day) {
  const tasks = state.data.tasks;
  const done = tasks.filter((task) => statusOf(task.id, user, day) === 'done').length;
  const missed = tasks.filter((task) => statusOf(task.id, user, day) === 'missed').length;
  return { done, missed, total: tasks.length };
}

function dayStats(day, user = 'me') {
  const tasks = state.data.tasks;
  const done = tasks.filter((task) => statusOf(task.id, user, day) === 'done').length;
  const missed = tasks.filter((task) => statusOf(task.id, user, day) === 'missed').length;
  const marks = done + missed;
  return {
    done,
    missed,
    marks,
    total: tasks.length,
    rate: marks ? done / marks : 0,
    ratePct: marks ? Math.round((done / marks) * 100) : 0,
  };
}

function allDone(user, day) {
  const tasks = state.data.tasks;
  return tasks.length > 0 && tasks.every((task) => statusOf(task.id, user, day) === 'done');
}

function rangeStats(days, user = 'me') {
  let done = 0;
  let missed = 0;
  let productiveDays = 0;
  for (const day of days) {
    const stats = dayStats(day, user);
    done += stats.done;
    missed += stats.missed;
    if (stats.done > 0) productiveDays += 1;
  }
  const marks = done + missed;
  return {
    done,
    missed,
    marks,
    productiveDays,
    rate: marks ? done / marks : 0,
    ratePct: marks ? Math.round((done / marks) * 100) : 0,
  };
}

function longestProductiveRun(days) {
  let best = 0;
  let run = 0;
  for (const day of days) {
    if (dayStats(day).done > 0) {
      run += 1;
      best = Math.max(best, run);
    } else {
      run = 0;
    }
  }
  return best;
}

function bestStreakForDays(days) {
  return longestProductiveRun(days);
}

function perfectDayCount(user = 'me') {
  const days = new Set();
  for (const task of state.data.tasks) {
    for (const [day, value] of Object.entries(recOf(task.id, user))) {
      if (value === 'done') days.add(day);
    }
  }
  return Array.from(days).filter((day) => allDone(user, day)).length;
}

function averageHabitCompletion(days, user = 'me') {
  const rates = [];
  for (const task of state.data.tasks) {
    let done = 0;
    let marks = 0;
    for (const day of days) {
      const status = statusOf(task.id, user, day);
      if (status) {
        marks += 1;
        if (status === 'done') done += 1;
      }
    }
    if (marks > 0) rates.push(done / marks);
  }
  return rates.length ? rates.reduce((sum, rate) => sum + rate, 0) / rates.length : 0;
}

function weekWindows() {
  const today = state.data.today;
  const currentStart = startOfWeek(today);
  const offset = daysBetween(currentStart, today);
  const previousStart = isoAdd(currentStart, -7);
  const previousEnd = isoAdd(previousStart, offset);
  return {
    today,
    currentStart,
    previousStart,
    previousEnd,
    currentDays: daysInRange(currentStart, today),
    previousDays: daysInRange(previousStart, previousEnd),
  };
}

function percentChange(current, previous) {
  if (previous === 0) {
    return current === 0
      ? { text: 'No change vs previous week', cls: 'flat' }
      : { text: 'New this week', cls: 'up' };
  }
  const pct = Math.round(((current - previous) / previous) * 100);
  if (pct > 0) return { text: `↑ ${pct}% vs previous week`, cls: 'up' };
  if (pct < 0) return { text: `↓ ${Math.abs(pct)}% vs previous week`, cls: 'down' };
  return { text: 'No change vs previous week', cls: 'flat' };
}

function rateChangeText(current, previous) {
  if (current.marks === 0 && previous.marks === 0) return { text: 'No data yet', cls: 'flat' };
  if (previous.marks === 0) return { text: 'New this week', cls: 'up' };
  if (current.marks === 0) return { text: 'No tasks marked yet', cls: 'flat' };
  const diff = Math.round((current.rate - previous.rate) * 100);
  if (diff > 0) return { text: `↑ ${diff} pts vs previous week`, cls: 'up' };
  if (diff < 0) return { text: `↓ ${Math.abs(diff)} pts vs previous week`, cls: 'down' };
  return { text: 'Same rate as previous week', cls: 'flat' };
}

/* --------------------------------------------------------------------------
   Render core
   -------------------------------------------------------------------------- */

function render() {
  if (!state.data) return;
  if (!state.selected || state.selected > state.data.today) state.selected = state.data.today;
  if (!state.journalDate || state.journalDate > state.data.today) state.journalDate = state.data.today;
  const todayMonth = monthStart(state.data.today);
  if (!state.month) state.month = todayMonth;
  // Follow the calendar into the new month, unless the user is browsing history.
  if (state.lastToday) {
    const lastMonth = monthStart(state.lastToday);
    if (lastMonth !== todayMonth && state.month === lastMonth) {
      state.month = todayMonth;
      state.scrolledMonth = null;
    }
  }
  state.lastToday = state.data.today;
  if (state.month > todayMonth) state.month = todayMonth;

  renderNav();
  if (state.view === 'overview') {
    renderStatCards();
    renderGrowthScore();
    renderProductivityChart();
    renderPlayers();
    renderOverviewToday();
  } else if (state.view === 'tracker') {
    renderMonthbar();
    renderGrid();
    renderWeek();
  } else if (state.view === 'analytics') {
    renderAnalytics();
  } else if (state.view === 'goals') {
    renderGoals();
  } else if (state.view === 'habits') {
    renderHabits();
  } else if (state.view === 'journal') {
    renderJournal();
  } else if (state.view === 'achievements') {
    renderAchievements();
  } else if (state.view === 'reports') {
    renderReports();
  }
  renderFooter();
}

function renderNav() {
  $$('.nav-btn').forEach((button) => {
    const active = button.dataset.view === state.view;
    button.classList.toggle('active', active);
    if (active) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
}

function applyView(view, options = {}) {
  const next = VIEWS.includes(view) ? view : 'overview';
  state.view = next;
  $$('.nav-btn').forEach((button) => button.classList.toggle('active', button.dataset.view === next));
  $$('[data-view-panel]').forEach((panel) => {
    panel.hidden = panel.dataset.viewPanel !== next;
  });
  try { localStorage.setItem('streakSoloView', next); } catch (_) { /* ignore */ }
  render();
  if (options.scroll !== false) window.scrollTo({ top: 0, behavior: 'smooth' });
}

/* --------------------------------------------------------------------------
   Overview: statistics and growth score
   -------------------------------------------------------------------------- */

function setDelta(id, value, cls) {
  const el = $(id);
  if (!el) return;
  el.textContent = value;
  el.className = `stat-delta ${cls || 'flat'}`;
}

function renderStatCards() {
  const counts = allTimeCounts('me');
  const allRate = counts.marks ? Math.round((counts.done / counts.marks) * 100) : 0;
  const streak = bestCurrentStreak('me');
  const productive = productiveDaysAllTime('me');
  const windows = weekWindows();
  const current = rangeStats(windows.currentDays);
  const previous = rangeStats(windows.previousDays);

  $('#statCompleted').textContent = counts.done;
  $('#statRate').textContent = `${allRate}%`;
  $('#statStreak').textContent = `${streak} day${streak === 1 ? '' : 's'}`;
  $('#statDays').textContent = productive;

  const taskChange = percentChange(current.done, previous.done);
  setDelta('#statCompletedDelta', taskChange.text, taskChange.cls);

  const rateChange = rateChangeText(current, previous);
  setDelta('#statRateDelta', rateChange.text, rateChange.cls);

  const previousStreak = bestCurrentStreakAt('me', windows.previousEnd);
  const streakDiff = streak - previousStreak;
  if (streak === 0 && previousStreak === 0) setDelta('#statStreakDelta', 'No streak yet', 'flat');
  else if (streakDiff > 0) setDelta('#statStreakDelta', `↑ ${streakDiff} day${streakDiff === 1 ? '' : 's'} vs previous week`, 'up');
  else if (streakDiff < 0) setDelta('#statStreakDelta', `↓ ${Math.abs(streakDiff)} day${Math.abs(streakDiff) === 1 ? '' : 's'} vs previous week`, 'down');
  else setDelta('#statStreakDelta', 'Same as previous week', 'flat');

  const daysChange = percentChange(current.productiveDays, previous.productiveDays);
  setDelta('#statDaysDelta', daysChange.text, daysChange.cls);
}

function computeGrowthScore(asOf, windowDays = 30) {
  const days = lastNDaysEnding(asOf, windowDays);
  const stats = rangeStats(days);
  const taskRate = stats.rate;
  const consistency = stats.productiveDays / windowDays;

  const entries = days
    .map((day) => state.data.journal?.[day])
    .filter((entry) => entry && (entry.rating > 0 || entry.accomplished || entry.learned || entry.distraction || entry.improve || entry.gratitude));
  const rated = entries.filter((entry) => entry.rating > 0);
  const avgRating = rated.length ? rated.reduce((sum, entry) => sum + entry.rating, 0) / rated.length : 0;
  const learning = entries.length
    ? (entries.length / windowDays) * 0.75 + (avgRating / 10) * 0.25
    : 0;

  const habitRate = averageHabitCompletion(days);
  const goals = state.data.goals || [];
  const goalRate = goals.length
    ? goals.reduce((sum, goal) => sum + Math.min(1, goal.current / Math.max(1, goal.target)), 0) / goals.length
    : 0;

  const parts = [
    { label: 'Task completion', weight: 30, ratio: taskRate },
    { label: 'Consistency', weight: 25, ratio: consistency },
    { label: 'Learning', weight: 20, ratio: learning },
    { label: 'Habit completion', weight: 15, ratio: habitRate },
    { label: 'Goal progress', weight: 10, ratio: goalRate },
  ].map((part) => ({ ...part, points: part.weight * part.ratio }));

  return {
    score: Math.round(parts.reduce((sum, part) => sum + part.points, 0)),
    parts,
  };
}

function renderGrowthScore() {
  const windows = weekWindows();
  const current = computeGrowthScore(state.data.today, 30);
  const previous = computeGrowthScore(windows.previousEnd, 30);

  $('#growthScore').textContent = current.score;
  $('#growthRing').style.setProperty('--score', current.score);

  const diff = current.score - previous.score;
  const delta = $('#growthDelta');
  delta.className = 'growth-delta';
  if (diff > 0) {
    delta.classList.add('up');
    delta.textContent = `↑ ${diff} point${diff === 1 ? '' : 's'} compared to last week`;
  } else if (diff < 0) {
    delta.classList.add('down');
    delta.textContent = `↓ ${Math.abs(diff)} point${Math.abs(diff) === 1 ? '' : 's'} compared to last week`;
  } else {
    delta.textContent = 'Same as last week';
  }

  $('#growthBreakdown').innerHTML = current.parts.map((part) => `
    <div class="growth-part">
      <div class="growth-part-head">
        <span>${esc(part.label)} <small>${part.weight}%</small></span>
        <b>${Math.round(part.points)} / ${part.weight}</b>
      </div>
      <div class="growth-part-bar"><span style="width:${Math.max(0, Math.min(100, part.ratio * 100))}%"></span></div>
    </div>
  `).join('');
}

/* --------------------------------------------------------------------------
   Charts
   -------------------------------------------------------------------------- */

function setupChartDefaults() {
  if (!window.Chart) return;
  window.Chart.defaults.color = '#9aa3b5';
  window.Chart.defaults.borderColor = 'rgba(255, 255, 255, 0.08)';
  window.Chart.defaults.font.family = '"Plus Jakarta Sans", system-ui, sans-serif';
  window.Chart.defaults.font.size = 11;
}

function renderProductivityChart() {
  const canvas = $('#productivityChart');
  const fallback = $('#chartFallback');
  if (!canvas) return;
  const range = state.chartRange;
  const days = lastNDays(range);
  const values = days.map((day) => dayStats(day).done);
  const average = values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
  const averageValues = days.map(() => average);
  $('#productivitySub').textContent = `Tasks completed per day · last ${range} day${range === 1 ? '' : 's'}`;
  $$('.range-btn').forEach((button) => button.classList.toggle('active', Number(button.dataset.range) === range));

  if (!window.Chart) {
    if (fallback) fallback.hidden = false;
    canvas.hidden = true;
    if (productivityChart) { productivityChart.destroy(); productivityChart = null; }
    return;
  }
  canvas.hidden = false;
  if (fallback) fallback.hidden = true;
  if (productivityChart) { productivityChart.destroy(); productivityChart = null; }

  productivityChart = new window.Chart(canvas, {
    type: 'line',
    data: {
      labels: days.map((day) => fmtShort(day)),
      datasets: [
        {
          label: 'Completed',
          data: values,
          borderColor: '#ff9a4d',
          backgroundColor: (context) => {
            const chart = context.chart;
            const { ctx, chartArea } = chart;
            if (!chartArea) return 'rgba(255, 154, 77, 0.15)';
            const gradient = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
            gradient.addColorStop(0, 'rgba(255, 154, 77, 0.28)');
            gradient.addColorStop(1, 'rgba(255, 154, 77, 0.01)');
            return gradient;
          },
          borderWidth: 2.4,
          fill: true,
          tension: 0.34,
          pointRadius: range <= 30 ? 2 : 0,
          pointHoverRadius: 4,
          pointBackgroundColor: '#ff9a4d',
        },
        {
          label: 'Daily average',
          data: averageValues,
          borderColor: '#2dd4a7',
          borderWidth: 1.5,
          borderDash: [5, 5],
          pointRadius: 0,
          fill: false,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 350 },
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: {
          display: true,
          labels: { color: '#9aa3b5', usePointStyle: true, boxWidth: 8, boxHeight: 8, padding: 16 },
        },
        tooltip: {
          backgroundColor: 'rgba(21, 26, 37, 0.98)',
          borderColor: 'rgba(255, 255, 255, 0.14)',
          borderWidth: 1,
          padding: 10,
          callbacks: {
            title: (items) => items.length ? fmtMedium(days[items[0].dataIndex]) : '',
            label: (context) => `${context.dataset.label}: ${context.parsed.y} task${context.parsed.y === 1 ? '' : 's'}`,
          },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: { color: '#6c768c', maxTicksLimit: range === 7 ? 7 : 10, maxRotation: 0, autoSkip: true },
        },
        y: {
          beginAtZero: true,
          suggestedMax: Math.max(1, Math.max(...values, average)),
          grid: { color: 'rgba(255, 255, 255, 0.06)' },
          ticks: { color: '#6c768c', precision: 0, maxTicksLimit: 5 },
        },
      },
    },
  });
}

/* --------------------------------------------------------------------------
   Overview: player card and today's list
   -------------------------------------------------------------------------- */

function renderPlayers() {
  const data = state.data;
  const day = data.today;
  const name = data.names.me;
  const stats = statsFor('me', day);
  const pct = stats.total ? Math.round((stats.done / stats.total) * 100) : 0;
  const best = bestCurrentStreak('me');
  const weekly = weekCount('me');

  $('#players').innerHTML = `
    <article class="player me">
      <div class="avatar" aria-hidden="true">${esc(initialOf(name))}</div>
      <div class="player-main">
        <div class="player-top">
          <button class="player-name" type="button" data-edit-name="me" title="Edit name">
            <span>${esc(name)}</span><span class="pencil" aria-hidden="true">✎</span>
          </button>
        </div>
        <div class="player-meta">
          <span title="Best current streak">🔥 ${best}-day streak</span>
          <span title="Total ticks so far">✅ ${totalDone('me')} total</span>
          <span title="Ticks in the last 7 days">📅 ${weekly} this week</span>
        </div>
        <div class="progress"><span style="width:${pct}%"></span></div>
        <div class="player-foot">
          <span>${stats.done}/${stats.total} today</span>
          <span>${pct}%</span>
        </div>
      </div>
    </article>
  `;
}

function renderOverviewToday() {
  const data = state.data;
  const today = data.today;
  const tasks = data.tasks;
  const stats = dayStats(today);
  $('#overviewTodaySub').textContent = tasks.length
    ? `${stats.done} of ${tasks.length} tasks done today${stats.missed ? ` · ${stats.missed} missed` : ''}.`
    : 'Add a task to start tracking.';

  if (!tasks.length) {
    $('#overviewToday').innerHTML = `
      <div class="overview-empty">
        No tasks yet. <button class="btn ghost tiny" type="button" data-go-to="tracker">Add your first task →</button>
      </div>
    `;
    return;
  }

  $('#overviewToday').innerHTML = tasks.map((task) => {
    const status = statusOf(task.id, 'me', today);
    const category = categoryOf(task);
    const stateText = status === 'done' ? 'Done ✓' : (status === 'missed' ? 'Missed ✗' : 'Not marked');
    return `
      <div class="today-item">
        <div class="task-emoji" aria-hidden="true">${esc(task.emoji)}</div>
        <div class="task-info">
          <div class="task-title">${esc(task.title)}</div>
          <div class="task-sub">${category.emoji} ${esc(category.label)}</div>
        </div>
        <span class="today-state ${status || ''}">${stateText}</span>
      </div>
    `;
  }).join('');
}

/* --------------------------------------------------------------------------
   Daily Tracker
   -------------------------------------------------------------------------- */

function monthDays(monthIso) {
  const start = monthStart(monthIso);
  return daysInRange(start, monthEnd(start));
}

const fmtMonthLong = (iso) => new Intl.DateTimeFormat('en-GB', {
  month: 'long', year: 'numeric',
}).format(dateFrom(iso));

function monthMarkCounts(monthIso, user = 'me') {
  const days = monthDays(monthIso);
  let done = 0;
  let missed = 0;
  for (const task of state.data.tasks) {
    const rec = recOf(task.id, user);
    for (const day of days) {
      if (rec[day] === 'done') done += 1;
      else if (rec[day] === 'missed') missed += 1;
    }
  }
  return { done, missed };
}

function setMonth(iso) {
  if (!state.data || !iso) return;
  const first = monthStart(iso);
  const cap = monthStart(state.data.today);
  state.month = first > cap ? cap : first;
  state.scrolledMonth = null;
  render();
}

function shiftMonth(delta) {
  if (!state.data) return;
  const base = dateFrom(monthStart(state.month || state.data.today));
  setMonth(isoOf(new Date(base.getFullYear(), base.getMonth() + delta, 1, 12)));
}

function renderMonthbar() {
  const data = state.data;
  const month = state.month || monthStart(data.today);
  const today = data.today;
  const isCurrent = month.slice(0, 7) === today.slice(0, 7);
  const { done, missed } = monthMarkCounts(month);
  const taskCount = data.tasks.length;

  $('#monthLabel').textContent = fmtMonthLong(month);
  const parts = [`${taskCount} task${taskCount === 1 ? '' : 's'}`, `${done} done`];
  if (missed) parts.push(`${missed} missed`);
  if (isCurrent) parts.push(`today is day ${dateFrom(today).getDate()}`);
  $('#monthSub').textContent = parts.join(' · ');

  const picker = $('#monthPicker');
  picker.value = month.slice(0, 7);
  picker.max = today.slice(0, 7);
  $('#nextMonth').disabled = month.slice(0, 7) >= today.slice(0, 7);
  $('#todayBtn').disabled = false;
  $('#monthSummary').textContent = `${done}✓${missed ? ` · ${missed}✗` : ''} this month`;
}

function renderGrid() {
  const data = state.data;
  const tasks = data.tasks;
  const month = state.month || monthStart(data.today);
  const days = monthDays(month);
  const today = data.today;
  const table = $('#habitGrid');
  const empty = $('#emptyState');

  $('#tableTitle').textContent = `${fmtMonthLong(month)} habit tracker`;
  $('#tableSub').textContent = 'Click a cell to cycle: empty → ✓ done → ✗ missed → empty.';

  table.hidden = tasks.length === 0;
  empty.hidden = tasks.length !== 0;
  $('#gridHint').hidden = tasks.length === 0;

  if (!tasks.length) {
    $('#gridHead').innerHTML = '';
    $('#gridBody').innerHTML = '';
    return;
  }

  table.style.setProperty('--days', String(days.length));

  const dow = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
  $('#gridHead').innerHTML = '<th class="h-task" scope="col">Task</th>' + days.map((day) => {
    const date = dateFrom(day);
    const classes = ['h-day'];
    if (day === today) classes.push('is-today');
    if (day > today) classes.push('is-future');
    if (date.getDay() === 0 || date.getDay() === 6) classes.push('is-weekend');
    return `<th scope="col" class="${classes.join(' ')}" data-date="${day}" title="${esc(fmtLong(day))}">
      <span class="h-dow">${dow[date.getDay()]}</span>
      <span class="h-num">${date.getDate()}</span>
    </th>`;
  }).join('');

  const flash = state.flash;
  $('#gridBody').innerHTML = tasks.map((task) => {
    const category = categoryOf(task);
    const rec = recOf(task.id);
    let done = 0;
    let missed = 0;
    for (const day of days) {
      if (rec[day] === 'done') done += 1;
      else if (rec[day] === 'missed') missed += 1;
    }

    const cells = days.map((day) => {
      const status = rec[day] || '';
      const future = day > today;
      const classes = ['habit-cell'];
      if (status) classes.push(status);
      if (day === today) classes.push('is-today');
      if (future) classes.push('is-future');
      if (flash && flash.taskId === task.id && flash.day === day && Date.now() - flash.at < 800) classes.push('pop');
      const glyph = status === 'done' ? '✓' : (status === 'missed' ? '✗' : '');
      const stateText = status === 'done' ? 'done' : (status === 'missed' ? 'missed' : 'not marked');
      const label = `${task.title} — ${fmtShort(day)} — ${stateText}`;
      return `<td class="h-cell${day === today ? ' is-today' : ''}">
        <button class="${classes.join(' ')}" type="button" data-action="cell" data-date="${day}" data-status="${status}"
          aria-label="${esc(label)}" title="${esc(label)}"${future ? ' disabled' : ''}>${glyph}</button>
      </td>`;
    }).join('');

    return `<tr data-task="${esc(task.id)}">
      <th scope="row" class="h-task">
        <span class="h-task-row">
          <span class="h-emoji" aria-hidden="true">${esc(task.emoji)}</span>
          <span class="h-info">
            <span class="h-name" title="${esc(task.title)}">${esc(task.title)}</span>
            <span class="h-meta" title="${esc(category.label)} · ${done} done, ${missed} missed">${category.emoji} ${esc(category.label)} · ${done}✓${missed ? ` ${missed}✗` : ''}</span>
          </span>
          <span class="h-actions">
            <button class="ghost-btn" type="button" data-action="edit-task" title="Edit task" aria-label="Edit task">✎</button>
            <button class="ghost-btn danger" type="button" data-action="delete-task" title="Delete task" aria-label="Delete task">🗑</button>
          </span>
        </span>
      </th>
      ${cells}
    </tr>`;
  }).join('');

  if (state.scrolledMonth !== month) {
    state.scrolledMonth = month;
    const scroller = $('#habitScroll');
    const target = $('#gridHead .h-day.is-today');
    if (scroller) {
      if (!target) {
        scroller.scrollLeft = 0;
      } else {
        const sRect = scroller.getBoundingClientRect();
        const tRect = target.getBoundingClientRect();
        const stickyW = $('#gridBody .h-task')?.getBoundingClientRect().width || 204;
        const fullyVisible = tRect.left >= sRect.left + stickyW && tRect.right <= sRect.right;
        if (!fullyVisible) {
          const desired = sRect.left + Math.min(scroller.clientWidth * 0.45, 260);
          scroller.scrollLeft = Math.max(0, scroller.scrollLeft + (tRect.left - desired));
        }
      }
    }
  }
}

function renderWeek() {
  const data = state.data;
  const tasks = data.tasks;
  const days = lastNDays(7);

  const head = `
    <div class="heat-head" aria-hidden="true">
      <span></span>
      <div class="heat-days">
        ${days.map((day) => `
          <span class="${day === data.today ? 'is-today' : ''}">
            ${fmtWeekday(day)}<b>${dateFrom(day).getDate()}</b>
          </span>
        `).join('')}
      </div>
      <span class="heat-total-head">7d</span>
    </div>
  `;

  const rows = USERS.map((user) => {
    let total = 0;
    const cells = days.map((day) => {
      const done = tasks.filter((task) => statusOf(task.id, user, day) === 'done').length;
      total += done;
      const ratio = tasks.length ? done / tasks.length : 0;
      const alpha = tasks.length ? (0.08 + 0.72 * ratio) : 0.04;
      return `<div class="heat-cell ${day === data.today ? 'is-today' : ''}"
        style="--alpha:${alpha.toFixed(2)}"
        title="${fmtShort(day)}: ${done}/${tasks.length} done">${tasks.length ? `<span>${done}</span>` : ''}</div>`;
    }).join('');

    return `
      <div class="heat-row ${user}">
        <span class="heat-name" title="${esc(data.names[user])}">${esc(initialOf(data.names[user]))}</span>
        <div class="heat-cells">${cells}</div>
        <span class="heat-total" title="Total ticks in the last 7 days">${total}</span>
      </div>
    `;
  }).join('');

  $('#weekGrid').innerHTML = head + rows;
  $('#weekTotal').textContent = `🔥 ${weekCount('me')} ticks this week`;
}

/* --------------------------------------------------------------------------
   Analytics
   -------------------------------------------------------------------------- */

function renderAnalytics() {
  renderYearHeatmap();
  renderCategoryChart();
  renderMonthlyChart();
}

function renderYearHeatmap() {
  const wrap = $('#yearHeatmap');
  if (!wrap) return;
  const today = state.data.today;
  let start = isoAdd(today, -364);
  const startDow = dateFrom(start).getDay();
  start = isoAdd(start, -startDow);

  const weeks = [];
  let cursor = start;
  while (cursor <= today) {
    const week = [];
    for (let i = 0; i < 7; i += 1) {
      week.push(cursor);
      cursor = isoAdd(cursor, 1);
    }
    weeks.push(week);
  }

  const labels = [];
  let lastMonth = '';
  weeks.forEach((week, index) => {
    const firstOfMonth = week.find((day) => day <= today && dateFrom(day).getDate() === 1);
    if (!firstOfMonth) return;
    const monthKey = firstOfMonth.slice(0, 7);
    if (monthKey !== lastMonth) {
      labels.push({ index, label: fmtMonthShort(firstOfMonth) });
      lastMonth = monthKey;
    }
  });
  if (!labels.length || labels[0].index > 1) {
    const firstVisible = weeks[0].find((day) => day <= today) || weeks[0][0];
    if (!labels.some((entry) => entry.label === fmtMonthShort(firstVisible))) {
      labels.unshift({ index: 0, label: fmtMonthShort(firstVisible) });
    }
  }

  const monthHtml = `
    <div class="year-months" style="grid-template-columns:repeat(${weeks.length}, var(--year-cell, 14px));gap:var(--year-gap, 4px);">
      ${labels.map((entry) => `
        <span class="year-month" style="grid-column:${entry.index + 1} / span ${Math.min(3, weeks.length - entry.index)}">${esc(entry.label)}</span>
      `).join('')}
    </div>
  `;

  const weekdayLabels = ['', 'Mon', '', 'Wed', '', 'Fri', ''];
  const weekdaysHtml = `<div class="year-weekdays">${weekdayLabels.map((label) => `<span>${label}</span>`).join('')}</div>`;

  const weeksHtml = weeks.map((week) => `
    <div class="year-week">
      ${week.map((day) => {
        const future = day > today;
        const stats = future ? { done: 0, missed: 0 } : dayStats(day);
        const total = state.data.tasks.length;
        const ratio = total ? stats.done / total : 0;
        const pct = total ? Math.round((stats.done / total) * 100) : 0;
        let level = 0;
        if (!future && stats.done > 0) {
          if (ratio <= 0.33) level = 1;
          else if (ratio <= 0.66) level = 2;
          else if (ratio < 1) level = 3;
          else level = 4;
        }
        const title = `${fmtMedium(day)} — ${stats.done} completed, ${stats.missed} missed, ${pct}% completion`;
        return `
          <button type="button"
            class="year-day level-${level} ${future ? 'future' : ''} ${day === today ? 'is-today' : ''}"
            data-date="${day}" data-done="${stats.done}" data-missed="${stats.missed}" data-rate="${pct}"
            title="${esc(title)}" aria-label="${esc(title)}"></button>
        `;
      }).join('')}
    </div>
  `).join('');

  wrap.innerHTML = `
    <div class="year-scroll">
      ${monthHtml}
      <div class="year-main">
        ${weekdaysHtml}
        <div class="year-weeks">${weeksHtml}</div>
      </div>
    </div>
  `;
}

function categoryDoneCounts(days) {
  const counts = Object.fromEntries(CATEGORIES.map((category) => [category.id, 0]));
  const daySet = new Set(days);
  for (const task of state.data.tasks) {
    const category = categoryOf(task).id;
    for (const [day, value] of Object.entries(recOf(task.id, 'me'))) {
      if (value === 'done' && daySet.has(day)) counts[category] += 1;
    }
  }
  return counts;
}

function renderCategoryChart() {
  const canvas = $('#categoryChart');
  const fallback = $('#categoryFallback');
  const legend = $('#categoryLegend');
  if (!canvas || !legend) return;

  const counts = categoryDoneCounts(lastNDays(30));
  const total = Object.values(counts).reduce((sum, value) => sum + value, 0);

  if (total === 0) {
    if (categoryChart) { categoryChart.destroy(); categoryChart = null; }
    canvas.hidden = true;
    if (fallback) fallback.hidden = true;
    legend.innerHTML = '<div class="category-empty">No completed tasks in the last 30 days yet. Tick a task and this graph will fill in.</div>';
    return;
  }

  legend.innerHTML = CATEGORIES.map((category) => {
    const pct = Math.round((counts[category.id] / total) * 100);
    return `
      <div class="category-legend-item">
        <i class="cat-dot" style="background:${category.color}"></i>
        <span>${category.emoji} ${esc(category.label)}</span>
        <b>${pct}%</b>
      </div>
    `;
  }).join('');

  if (!window.Chart) {
    canvas.hidden = true;
    if (fallback) fallback.hidden = false;
    if (categoryChart) { categoryChart.destroy(); categoryChart = null; }
    return;
  }

  canvas.hidden = false;
  if (fallback) fallback.hidden = true;
  if (categoryChart) { categoryChart.destroy(); categoryChart = null; }

  categoryChart = new window.Chart(canvas, {
    type: 'doughnut',
    data: {
      labels: CATEGORIES.map((category) => category.label),
      datasets: [{
        data: CATEGORIES.map((category) => counts[category.id]),
        backgroundColor: CATEGORIES.map((category) => category.color),
        borderColor: '#121620',
        borderWidth: 2,
        hoverOffset: 4,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '64%',
      animation: { duration: 350 },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: 'rgba(21, 26, 37, 0.98)',
          borderColor: 'rgba(255, 255, 255, 0.14)',
          borderWidth: 1,
          padding: 10,
          callbacks: {
            label: (context) => {
              const value = context.parsed || 0;
              const pct = total ? Math.round((value / total) * 100) : 0;
              return `${context.label}: ${value} task${value === 1 ? '' : 's'} (${pct}%)`;
            },
          },
        },
      },
    },
  });
}

function monthWindows(months = 6) {
  const todayDate = dateFrom(state.data.today);
  const result = [];
  for (let i = months - 1; i >= 0; i -= 1) {
    const d = new Date(todayDate.getFullYear(), todayDate.getMonth() - i, 1, 12);
    const start = isoOf(d);
    const end = i === 0 ? state.data.today : isoOf(new Date(d.getFullYear(), d.getMonth() + 1, 0, 12));
    result.push({ start, end, label: fmtMonthYear(start), days: daysInRange(start, end) });
  }
  return result;
}

function renderMonthlyChart() {
  const canvas = $('#monthlyChart');
  const fallback = $('#monthlyFallback');
  if (!canvas) return;
  const windows = monthWindows(6);
  const done = windows.map((month) => rangeStats(month.days).done);
  const missed = windows.map((month) => rangeStats(month.days).missed);

  if (!window.Chart) {
    canvas.hidden = true;
    if (fallback) fallback.hidden = false;
    if (monthlyChart) { monthlyChart.destroy(); monthlyChart = null; }
    return;
  }

  canvas.hidden = false;
  if (fallback) fallback.hidden = true;
  if (monthlyChart) { monthlyChart.destroy(); monthlyChart = null; }

  monthlyChart = new window.Chart(canvas, {
    type: 'bar',
    data: {
      labels: windows.map((month) => month.label),
      datasets: [
        {
          label: 'Completed',
          data: done,
          backgroundColor: 'rgba(45, 212, 167, 0.78)',
          borderColor: '#2dd4a7',
          borderWidth: 1,
          borderRadius: 5,
          maxBarThickness: 26,
        },
        {
          label: 'Missed',
          data: missed,
          backgroundColor: 'rgba(255, 107, 107, 0.55)',
          borderColor: 'rgba(255, 107, 107, 0.9)',
          borderWidth: 1,
          borderRadius: 5,
          maxBarThickness: 26,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 350 },
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: {
          labels: { color: '#9aa3b5', usePointStyle: true, boxWidth: 8, boxHeight: 8, padding: 16 },
        },
        tooltip: {
          backgroundColor: 'rgba(21, 26, 37, 0.98)',
          borderColor: 'rgba(255, 255, 255, 0.14)',
          borderWidth: 1,
          padding: 10,
        },
      },
      scales: {
        x: { grid: { display: false }, ticks: { color: '#6c768c' } },
        y: { beginAtZero: true, grid: { color: 'rgba(255, 255, 255, 0.06)' }, ticks: { color: '#6c768c', precision: 0 } },
      },
    },
  });
}

/* --------------------------------------------------------------------------
   Goals
   -------------------------------------------------------------------------- */

function goalRelatedTasks(goal) {
  return (goal.taskIds || [])
    .map((id) => state.data.tasks.find((task) => task.id === id))
    .filter(Boolean);
}

function renderGoals() {
  const goals = state.data.goals || [];
  const list = $('#goalsList');
  if (!goals.length) {
    list.innerHTML = `
      <div class="card">
        <div class="empty">
          <div class="empty-emoji">🎯</div>
          <h3>No goals yet</h3>
          <p>Turn a big ambition into a target you can move forward every week.</p>
          <button class="btn primary" type="button" data-add-goal style="margin-top:16px;">＋ Add your first goal</button>
        </div>
      </div>
    `;
    return;
  }

  list.innerHTML = goals.map((goal) => {
    const category = CATEGORY_MAP[goal.category] || CATEGORY_MAP.other;
    const pct = Math.min(100, Math.round((goal.current / Math.max(1, goal.target)) * 100));
    const done = goal.current >= goal.target;
    const overdue = !done && goal.deadline < state.data.today;
    const status = done ? 'Completed' : (overdue ? 'Overdue' : 'Active');
    const related = goalRelatedTasks(goal);

    return `
      <article class="goal-card ${done ? 'is-done' : ''}" data-goal="${esc(goal.id)}">
        <div class="goal-top">
          <span class="goal-cat">${category.emoji} ${esc(category.label)}</span>
          <span class="goal-status ${overdue ? 'overdue' : ''}">${status}</span>
        </div>
        <h3>${esc(goal.title)}</h3>
        <div class="goal-progress-line">
          <span><b>${goal.current}</b> / ${goal.target} ${esc(goal.unit)}</span>
          <span>${pct}%</span>
        </div>
        <div class="goal-bar"><span style="width:${pct}%"></span></div>
        <div class="goal-meta">
          <span>Start ${fmtShort(goal.start)}</span>
          <span>Deadline ${fmtShort(goal.deadline)}</span>
        </div>
        ${related.length ? `<div class="goal-related">${related.map((task) => `<span>${esc(task.emoji)} ${esc(task.title)}</span>`).join('')}</div>` : ''}
        <div class="goal-actions">
          <button class="btn ghost small" type="button" data-goal-action="inc" ${done ? 'disabled' : ''}>＋1</button>
          <button class="btn ghost small" type="button" data-goal-action="complete" ${done ? 'hidden' : ''}>✓ Done</button>
          <button class="btn ghost small" type="button" data-goal-action="edit">✎ Edit</button>
          <button class="btn ghost small danger" type="button" data-goal-action="delete">🗑</button>
        </div>
      </article>
    `;
  }).join('');
}

function openGoalDialog(goalId = null) {
  if (!state.data) return;
  const goal = goalId ? (state.data.goals || []).find((item) => item.id === goalId) : null;
  state.editingGoalId = goal ? goal.id : null;
  $('#goalDialogTitle').textContent = goal ? 'Edit goal' : 'Add goal';
  $('#goalTitle').value = goal ? goal.title : '';
  $('#goalCurrent').value = goal ? goal.current : 0;
  $('#goalTarget').value = goal ? goal.target : 10;
  $('#goalUnit').value = goal ? goal.unit : 'units';
  $('#goalCategory').value = goal ? goal.category : 'growth';
  $('#goalStart').value = goal ? goal.start : state.data.today;
  $('#goalDeadline').value = goal ? goal.deadline : isoAdd(state.data.today, 30);
  renderGoalTaskPicker(goal ? goal.taskIds : []);
  openDialog($('#goalDialog'));
  setTimeout(() => $('#goalTitle').focus(), 40);
}

function renderGoalTaskPicker(selectedIds = []) {
  const picker = $('#goalTaskPicker');
  if (!picker) return;
  const selected = new Set(selectedIds || []);
  if (!state.data.tasks.length) {
    picker.innerHTML = '<p class="table-sub">No tasks yet. Add a task first if you want to link one.</p>';
    return;
  }
  picker.innerHTML = state.data.tasks.map((task) => `
    <label class="goal-task-option">
      <input type="checkbox" value="${esc(task.id)}" ${selected.has(task.id) ? 'checked' : ''} />
      <span>${esc(task.emoji)} ${esc(task.title)}</span>
    </label>
  `).join('');
}

async function saveGoal(event) {
  event.preventDefault();
  if (!state.data) return;
  const title = $('#goalTitle').value.trim();
  if (!title) {
    $('#goalTitle').focus();
    return;
  }
  const payload = {
    title,
    current: Number($('#goalCurrent').value || 0),
    target: Number($('#goalTarget').value || 1),
    unit: $('#goalUnit').value.trim() || 'units',
    category: $('#goalCategory').value,
    start: $('#goalStart').value,
    deadline: $('#goalDeadline').value,
    taskIds: $$('#goalTaskPicker input:checked').map((input) => input.value),
  };
  if (state.editingGoalId) payload.id = state.editingGoalId;
  const before = state.editingGoalId
    ? (state.data.goals || []).find((goal) => goal.id === state.editingGoalId)
    : null;
  const wasDone = Boolean(before && before.status === 'done');
  const reached = payload.current >= payload.target;

  try {
    const data = await enqueueWrite(() => API.saveGoal(payload));
    commitServerState(data);
    setSync('ok');
    $('#goalDialog').close();
    state.editingGoalId = null;
    if (reached && !wasDone) {
      celebrate(true);
      toast('Goal completed! 🎉', 'success');
    } else {
      toast('Goal saved ✅', 'success');
    }
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function handleGoalAction(goalId, action, button) {
  const goal = (state.data.goals || []).find((item) => item.id === goalId);
  if (!goal) return;

  if (action === 'edit') {
    openGoalDialog(goalId);
    return;
  }
  if (action === 'delete') {
    if (!window.confirm(`Delete "${goal.title}"? This can't be undone.`)) return;
    try {
      const data = await enqueueWrite(() => API.deleteGoal({ id: goalId }));
      commitServerState(data);
      setSync('ok');
      toast('Goal deleted.', 'success');
    } catch (error) {
      toast(error.message, 'error');
    }
    return;
  }

  const wasDone = goal.status === 'done';
  const nextCurrent = action === 'complete' ? goal.target : Math.min(goal.target, goal.current + 1);
  if (nextCurrent === goal.current) return;
  if (button) button.disabled = true;

  try {
    const data = await enqueueWrite(() => API.saveGoal({
      id: goal.id,
      title: goal.title,
      current: nextCurrent,
      target: goal.target,
      unit: goal.unit,
      category: goal.category,
      start: goal.start,
      deadline: goal.deadline,
      taskIds: goal.taskIds || [],
    }));
    commitServerState(data);
    setSync('ok');
    if (!wasDone && nextCurrent >= goal.target) {
      celebrate(true);
      toast('Goal completed! 🎉', 'success');
    } else {
      toast('Progress updated ✅', 'success');
    }
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    if (button) button.disabled = false;
  }
}

/* --------------------------------------------------------------------------
   Habits
   -------------------------------------------------------------------------- */

function renderHabits() {
  const days = lastNDays(30);
  const thirtyDayRate = Math.round(averageHabitCompletion(days) * 100);
  const stats = [
    ['Current streak', `${bestCurrentStreak('me')} days`],
    ['Productive days', productiveDaysAllTime('me')],
    ['Perfect days', perfectDayCount('me')],
    ['30-day completion', `${thirtyDayRate}%`],
  ];
  $('#habitStats').innerHTML = stats.map(([label, value]) => `
    <div class="mini-stat"><span>${esc(label)}</span><strong>${esc(String(value))}</strong></div>
  `).join('');

  const tasks = state.data.tasks;
  if (!tasks.length) {
    $('#habitList').innerHTML = `
      <div class="empty">
        <div class="empty-emoji">🔥</div>
        <h3>No habits yet</h3>
        <p>Add a task and start building your first streak.</p>
      </div>
    `;
    return;
  }

  $('#habitList').innerHTML = tasks.map((task) => {
    const category = categoryOf(task);
    let done = 0;
    let marks = 0;
    for (const day of days) {
      const status = statusOf(task.id, 'me', day);
      if (status) {
        marks += 1;
        if (status === 'done') done += 1;
      }
    }
    const rate = marks ? Math.round((done / marks) * 100) : 0;
    return `
      <div class="habit-row">
        <div class="habit-icon" aria-hidden="true">${esc(task.emoji)}</div>
        <div class="habit-info">
          <div class="habit-title">${esc(task.title)}</div>
          <div class="habit-sub">${category.emoji} ${esc(category.label)} · ${done}/${marks} marks in 30 days · ${rate}%</div>
          <div class="habit-bar"><span style="width:${rate}%"></span></div>
        </div>
        <div class="habit-stats">
          <span class="${currentStreak(task.id, 'me') > 0 ? 'hot' : ''}">🔥 ${currentStreak(task.id, 'me')}</span>
          <span>Best ${bestStreakForTask(task.id, 'me')}</span>
        </div>
      </div>
    `;
  }).join('');
}

/* --------------------------------------------------------------------------
   Journal
   -------------------------------------------------------------------------- */

function renderJournal() {
  const date = state.journalDate || state.data.today;
  const entry = state.data.journal?.[date] || {};
  const rating = entry.rating || 7;
  const hasEntry = Boolean(entry.updated || entry.accomplished || entry.learned || entry.distraction || entry.improve || entry.gratitude || entry.rating);

  $('#journalDate').value = date;
  $('#journalDate').min = '2000-01-01';
  $('#journalDate').max = state.data.today;
  $('#journalDateSub').textContent = `Reflecting on ${fmtLong(date)}.`;
  $('#journalAccomplished').value = entry.accomplished || '';
  $('#journalLearned').value = entry.learned || '';
  $('#journalDistraction').value = entry.distraction || '';
  $('#journalImprove').value = entry.improve || '';
  $('#journalGratitude').value = entry.gratitude || '';
  $('#journalRating').value = rating;
  $('#journalRatingOut').textContent = `${rating} / 10`;
  $('#journalStatus').textContent = hasEntry ? 'Saved for this day.' : 'Not saved yet.';
  $('#journalStatus').classList.toggle('saved', hasEntry);
  $('#journalTodayBtn').disabled = date === state.data.today;
  renderJournalRecent();
}

function renderJournalRecent() {
  const entries = Object.entries(state.data.journal || {})
    .sort((a, b) => b[0].localeCompare(a[0]))
    .slice(0, 8);
  const container = $('#journalRecent');
  if (!entries.length) {
    container.innerHTML = '<div class="category-empty">No reflections yet. Today is a good day to start.</div>';
    return;
  }
  container.innerHTML = entries.map(([date, entry]) => {
    const snippet = entry.accomplished || entry.learned || entry.improve || entry.gratitude || entry.distraction || 'Rated this day.';
    return `
      <button class="journal-recent-item" type="button" data-journal-date="${date}">
        <div class="jr-top">
          <span class="jr-date">${fmtShort(date)}</span>
          <span class="jr-rating">${entry.rating ? `${entry.rating}/10` : '—'}</span>
        </div>
        <div class="jr-snippet">${esc(snippet)}</div>
      </button>
    `;
  }).join('');
}

function setJournalDate(iso) {
  if (!state.data || !iso) return;
  let next = iso;
  if (next > state.data.today) next = state.data.today;
  if (next < '2000-01-01') next = '2000-01-01';
  state.journalDate = next;
  renderJournal();
}

async function saveJournal(event) {
  event.preventDefault();
  if (!state.data) return;
  const payload = {
    date: state.journalDate,
    accomplished: $('#journalAccomplished').value,
    learned: $('#journalLearned').value,
    distraction: $('#journalDistraction').value,
    improve: $('#journalImprove').value,
    gratitude: $('#journalGratitude').value,
    rating: Number($('#journalRating').value || 0),
  };
  const button = $('#journalSaveBtn');
  button.disabled = true;
  try {
    const data = await enqueueWrite(() => API.journal(payload));
    commitServerState(data);
    setSync('ok');
    $('#journalStatus').textContent = 'Saved for this day.';
    $('#journalStatus').classList.add('saved');
    toast('Reflection saved 🧠', 'success');
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    button.disabled = false;
  }
}

/* --------------------------------------------------------------------------
   Achievements
   -------------------------------------------------------------------------- */

function renderAchievements() {
  const total = totalDone('me');
  const best = bestStreakEver('me');
  const productive = productiveDaysAllTime('me');
  const perfect = perfectDayCount('me');
  const journalEntries = Object.keys(state.data.journal || {}).length;
  const goals = state.data.goals || [];
  const completedGoals = goals.filter((goal) => goal.status === 'done').length;

  const achievements = [
    { icon: '🌱', title: 'First Step', desc: 'Complete your first task.', unlocked: total >= 1, progress: `${Math.min(total, 1)} / 1` },
    { icon: '✅', title: 'Getting Started', desc: 'Complete 10 tasks.', unlocked: total >= 10, progress: `${Math.min(total, 10)} / 10` },
    { icon: '🔥', title: 'Week Warrior', desc: 'Reach a 7-day streak.', unlocked: best >= 7, progress: `${Math.min(best, 7)} / 7` },
    { icon: '⚡', title: 'Unstoppable', desc: 'Reach a 30-day streak.', unlocked: best >= 30, progress: `${Math.min(best, 30)} / 30` },
    { icon: '📅', title: 'Productive Month', desc: 'Have 20 productive days.', unlocked: productive >= 20, progress: `${Math.min(productive, 20)} / 20` },
    { icon: '🌟', title: 'Perfect Day', desc: 'Complete every task in a day.', unlocked: perfect >= 1, progress: `${Math.min(perfect, 1)} / 1` },
    { icon: '🧠', title: 'Reflective', desc: 'Write 7 journal entries.', unlocked: journalEntries >= 7, progress: `${Math.min(journalEntries, 7)} / 7` },
    { icon: '🎯', title: 'Goal Setter', desc: 'Create your first goal.', unlocked: goals.length >= 1, progress: `${Math.min(goals.length, 1)} / 1` },
    { icon: '🏁', title: 'Goal Crusher', desc: 'Complete a goal.', unlocked: completedGoals >= 1, progress: `${Math.min(completedGoals, 1)} / 1` },
    { icon: '💯', title: 'Century', desc: 'Complete 100 tasks.', unlocked: total >= 100, progress: `${Math.min(total, 100)} / 100` },
  ];

  const unlocked = achievements.filter((achievement) => achievement.unlocked).length;
  $('#achievementCount').textContent = `${unlocked} unlocked`;
  $('#achievementsGrid').innerHTML = achievements.map((achievement) => `
    <article class="achievement ${achievement.unlocked ? 'unlocked' : 'locked'}">
      <div class="achievement-icon" aria-hidden="true">${achievement.unlocked ? achievement.icon : '🔒'}</div>
      <h3>${esc(achievement.title)}</h3>
      <p>${esc(achievement.desc)}</p>
      <div class="achievement-progress">${achievement.unlocked ? 'Unlocked ✓' : achievement.progress}</div>
    </article>
  `).join('');
}

/* --------------------------------------------------------------------------
   Reports
   -------------------------------------------------------------------------- */

function mostProductiveDay(days) {
  let best = null;
  for (const day of days) {
    const stats = dayStats(day);
    if (stats.done > 0 && (!best || stats.done >= best.done)) {
      best = { day, ...stats };
    }
  }
  return best;
}

function leastProductiveDay(days) {
  let least = null;
  for (const day of days) {
    const stats = dayStats(day);
    if (stats.marks > 0 && (!least || stats.done < least.done)) {
      least = { day, ...stats };
    }
  }
  return least;
}

function metricRow(label, value, cls = '') {
  return `<div class="report-metric"><span>${esc(label)}</span><b class="${cls}">${esc(value)}</b></div>`;
}

function renderReports() {
  const windows = weekWindows();
  const current = rangeStats(windows.currentDays);
  const previous = rangeStats(windows.previousDays);
  const most = mostProductiveDay(windows.currentDays);
  const least = leastProductiveDay(windows.currentDays);
  const streak = longestProductiveRun(windows.currentDays);

  $('#weeklyRangeLabel').textContent = `${fmtShort(windows.currentStart)} – ${fmtShort(windows.today)} · compared with ${fmtShort(windows.previousStart)} – ${fmtShort(windows.previousEnd)}`;

  const rateClass = current.marks ? (current.ratePct >= 70 ? 'good' : (current.ratePct < 40 ? 'bad' : '')) : '';
  $('#weeklyMetrics').innerHTML = [
    metricRow('Total tasks completed', String(current.done)),
    metricRow('Tasks missed', String(current.missed)),
    metricRow('Completion rate', current.marks ? `${current.ratePct}%` : '—', rateClass),
    metricRow('Most productive day', most ? `${fmtWeekday(most.day)} · ${most.done} task${most.done === 1 ? '' : 's'}` : '—'),
    metricRow('Least productive day', least ? `${fmtWeekday(least.day)} · ${least.done} task${least.done === 1 ? '' : 's'}` : '—'),
    metricRow('Best streak', `${streak} day${streak === 1 ? '' : 's'}`),
  ].join('');

  const sentences = [];
  if (current.marks === 0) {
    sentences.push('No tasks marked yet this week. One small tick is enough to start.');
  } else if (previous.marks === 0) {
    sentences.push(`You completed ${current.done} task${current.done === 1 ? '' : 's'} this week — a fresh start after a quiet previous week.`);
  } else {
    const diff = current.done - previous.done;
    if (diff > 0) sentences.push(`You completed ${diff} more task${diff === 1 ? '' : 's'} than last week.`);
    else if (diff < 0) sentences.push(`You completed ${Math.abs(diff)} fewer task${Math.abs(diff) === 1 ? '' : 's'} than last week — tomorrow is a fresh page.`);
    else sentences.push('You matched last week\'s completed tasks.');
    const rateDiff = Math.round((current.rate - previous.rate) * 100);
    if (rateDiff > 0) sentences.push(`Your completion rate improved by ${rateDiff} point${rateDiff === 1 ? '' : 's'}.`);
    else if (rateDiff < 0) sentences.push(`Your completion rate dipped by ${Math.abs(rateDiff)} point${Math.abs(rateDiff) === 1 ? '' : 's'}.`);
  }

  if (least) {
    const weekdayDays = windows.currentDays.filter((day) => {
      const weekday = dateFrom(day).getDay();
      return weekday >= 1 && weekday <= 5;
    });
    const weekdayAverage = weekdayDays.length
      ? weekdayDays.reduce((sum, day) => sum + dayStats(day).done, 0) / weekdayDays.length
      : 0;
    const weekday = dateFrom(least.day).getDay();
    if ((weekday === 0 || weekday === 6) && least.done < weekdayAverage) {
      sentences.push(`Your ${fmtWeekday(least.day)} productivity was lower than your weekday average.`);
    } else {
      sentences.push(`Your least productive day was ${fmtWeekday(least.day)} with ${least.done} task${least.done === 1 ? '' : 's'}.`);
    }
  }

  const journalDays = windows.currentDays.filter((day) => state.data.journal?.[day]).length;
  if (journalDays > 0) {
    sentences.push(`You reflected on ${journalDays} day${journalDays === 1 ? '' : 's'} this week — that self-awareness compounds.`);
  }

  const insight = $('#weeklyInsight');
  insight.className = `insight${current.marks ? '' : ' muted'}`;
  insight.textContent = sentences.join(' ');

  const monthBegin = monthStart(windows.today);
  const monthDays = daysInRange(monthBegin, windows.today);
  const monthStats = rangeStats(monthDays);
  const monthMost = mostProductiveDay(monthDays);
  const monthJournalDays = monthDays.filter((day) => state.data.journal?.[day]).length;
  const monthClass = monthStats.marks ? (monthStats.ratePct >= 70 ? 'good' : (monthStats.ratePct < 40 ? 'bad' : '')) : '';
  const monthLabel = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' }).format(dateFrom(windows.today));
  $('#monthlyRangeLabel').textContent = `${monthLabel} · ${fmtShort(monthBegin)} – ${fmtShort(windows.today)}`;
  $('#monthlySummary').innerHTML = [
    metricRow('Total tasks completed', String(monthStats.done)),
    metricRow('Tasks missed', String(monthStats.missed)),
    metricRow('Completion rate', monthStats.marks ? `${monthStats.ratePct}%` : '—', monthClass),
    metricRow('Productive days', String(monthStats.productiveDays)),
    metricRow('Most productive day', monthMost ? `${fmtWeekday(monthMost.day)} · ${monthMost.done} task${monthMost.done === 1 ? '' : 's'}` : '—'),
    metricRow('Reflections written', String(monthJournalDays)),
  ].join('');
}

/* --------------------------------------------------------------------------
   Footer
   -------------------------------------------------------------------------- */

function renderFooter() {
  const data = state.data;
  const origin = location.origin;
  const isLocalhost = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
  const share = isLocalhost ? (data.lanUrl || origin) : origin;
  $('#shareUrl').textContent = share;
  $('#shareUrl').title = share;
}

/* --------------------------------------------------------------------------
   Sync indicator, toasts, confetti
   -------------------------------------------------------------------------- */

function setSync(kind) {
  const el = $('#sync');
  el.classList.remove('ok', 'error');
  if (kind === 'ok') {
    el.classList.add('ok');
    $('#syncText').textContent = 'Live';
    el.title = 'Auto-sync is on — your changes are saved automatically';
    state.offline = false;
  } else {
    el.classList.add('error');
    $('#syncText').textContent = 'Offline';
    el.title = "Can't connect to the server";
    state.offline = true;
  }
}

function toast(message, type = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  $('#toasts').appendChild(el);
  setTimeout(() => el.classList.add('out'), 2800);
  setTimeout(() => el.remove(), 3200);
}

function celebrate(big) {
  const colors = ['#ff9a4d', '#2dd4a7', '#a78bfa', '#ffd43b', '#ff8787', '#4dabf7'];
  const count = big ? 64 : 30;
  for (let i = 0; i < count; i += 1) {
    const piece = document.createElement('i');
    piece.className = 'confetti-piece';
    piece.style.left = `${Math.random() * 100}vw`;
    piece.style.background = colors[Math.floor(Math.random() * colors.length)];
    piece.style.width = `${6 + Math.random() * 6}px`;
    piece.style.height = `${8 + Math.random() * 10}px`;
    piece.style.setProperty('--dx', `${Math.random() * 220 - 110}px`);
    piece.style.setProperty('--rot', `${Math.random() * 720 - 360}deg`);
    piece.style.setProperty('--dur', `${1.6 + Math.random() * 1.4}s`);
    piece.style.animationDelay = `${Math.random() * 0.25}s`;
    document.body.appendChild(piece);
    setTimeout(() => piece.remove(), 3800);
  }
}

/* --------------------------------------------------------------------------
   Actions
   -------------------------------------------------------------------------- */

async function setMark(taskId, user, day, status) {
  if (!state.data) return;

  const previous = statusOf(taskId, user, day);
  const before = allDone('me', day);
  const opId = ++opSeq;
  pendingMarks.set(opId, { taskId, user, day, status });
  applyMarkLocal(taskId, user, day, status);
  state.flash = { taskId, day, at: Date.now() };
  render();

  try {
    const data = await enqueueWrite(() => API.mark({ taskId, user, date: day, status }));
    pendingMarks.delete(opId);
    commitServerState(data);
    setSync('ok');

    if (status === 'done') {
      const after = allDone('me', day);
      if (!before && after) {
        celebrate(true);
        toast('All tasks complete! 🎉', 'success');
      }
    }
  } catch (error) {
    pendingMarks.delete(opId);
    applyMarkLocal(taskId, user, day, previous);
    for (const op of pendingMarks.values()) {
      if (state.data.tasks.some((task) => task.id === op.taskId)) {
        applyMarkLocal(op.taskId, op.user, op.day, op.status);
      }
    }
    render();
    setSync('error');
    toast(error.message, 'error');
  }
}

async function poll() {
  if (!state.loaded || document.hidden || pendingMarks.size > 0) return;
  try {
    const data = await API.data();
    const pick = (value) => JSON.stringify({
      names: value.names,
      tasks: value.tasks,
      records: value.records,
      journal: value.journal,
      goals: value.goals,
      today: value.today,
      lanUrl: value.lanUrl,
    });
    if (pick(data) !== pick(state.data)) {
      state.data = data;
      if (!state.selected || state.selected > data.today) state.selected = data.today;
      if (!state.journalDate || state.journalDate > data.today) state.journalDate = data.today;
      render();
    }
    if (state.offline) setSync('ok');
  } catch (_) {
    if (!state.offline) setSync('error');
  }
}

function setSelected(iso) {
  if (!state.data || !iso) return;
  let next = iso;
  if (next > state.data.today) next = state.data.today;
  if (next < '2000-01-01') next = '2000-01-01';
  state.selected = next;
  render();
}

/* --------------------------------------------------------------------------
   Dialogs and form helpers
   -------------------------------------------------------------------------- */

function openDialog(dialog) {
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
}

function fillEmojiSelect(select) {
  select.innerHTML = EMOJIS.map((emoji) => `<option value="${emoji}">${emoji}</option>`).join('');
}

function setEmojiValue(select, emoji) {
  if (!Array.from(select.options).some((option) => option.value === emoji)) {
    const option = document.createElement('option');
    option.value = emoji;
    option.textContent = emoji;
    select.appendChild(option);
  }
  select.value = emoji;
}

function fillCategorySelect(select, selected = 'other') {
  select.innerHTML = CATEGORIES.map((category) => (
    `<option value="${category.id}">${category.emoji} ${category.label}</option>`
  )).join('');
  select.value = CATEGORY_MAP[selected] ? selected : 'other';
}

function openNameDialog() {
  if (!state.data) return;
  $('#nameMe').value = state.data.names.me;
  openDialog($('#nameDialog'));
}

function openEditTask(taskId) {
  const task = state.data?.tasks.find((item) => item.id === taskId);
  if (!task) return;
  state.editingId = taskId;
  setEmojiValue($('#editEmoji'), task.emoji);
  $('#editTitle').value = task.title;
  $('#editCategory').value = categoryOf(task).id;
  openDialog($('#editDialog'));
  setTimeout(() => $('#editTitle').select(), 40);
}

function openDeleteTask(taskId) {
  const task = state.data?.tasks.find((item) => item.id === taskId);
  if (!task) return;
  state.deletingId = taskId;
  $('#confirmText').textContent = `"${task.title}" and its entire history will be deleted. This can't be undone.`;
  openDialog($('#confirmDialog'));
}

/* --------------------------------------------------------------------------
   Events
   -------------------------------------------------------------------------- */

function showHeatTooltip(cell, x, y) {
  const tip = $('#heatTooltip');
  if (!tip) return;
  const date = cell.dataset.date;
  const done = Number(cell.dataset.done || 0);
  const missed = Number(cell.dataset.missed || 0);
  const rate = Number(cell.dataset.rate || 0);
  tip.innerHTML = `
    <strong>${esc(fmtMedium(date))}</strong>
    <span>✅ ${done} completed</span>
    <span>✗ ${missed} missed</span>
    <span>${rate}% completion</span>
  `;
  tip.hidden = false;
  positionHeatTooltip(x, y);
}

function positionHeatTooltip(x, y) {
  const tip = $('#heatTooltip');
  if (!tip || tip.hidden) return;
  const rect = tip.getBoundingClientRect();
  let left = x + 14;
  let top = y + 14;
  if (left + rect.width > window.innerWidth - 8) left = x - rect.width - 14;
  if (top + rect.height > window.innerHeight - 8) top = y - rect.height - 14;
  tip.style.left = `${Math.max(8, left)}px`;
  tip.style.top = `${Math.max(8, top)}px`;
}

function bindEvents() {
  fillEmojiSelect($('#taskEmoji'));
  fillEmojiSelect($('#editEmoji'));
  fillCategorySelect($('#taskCategory'), 'academics');
  fillCategorySelect($('#editCategory'), 'other');
  fillCategorySelect($('#goalCategory'), 'growth');
  $('#taskEmoji').value = '📚';
  $('#editEmoji').value = '🎯';

  $('#settingsBtn').addEventListener('click', openNameDialog);
  $('#players').addEventListener('click', (event) => {
    if (event.target.closest('[data-edit-name]')) openNameDialog();
  });

  $('#mainNav').addEventListener('click', (event) => {
    const button = event.target.closest('[data-view]');
    if (button) applyView(button.dataset.view);
  });

  document.addEventListener('click', (event) => {
    const go = event.target.closest('[data-go-to]');
    if (go) {
      event.preventDefault();
      applyView(go.dataset.goTo);
    }
  });

  $('#prevMonth').addEventListener('click', () => shiftMonth(-1));
  $('#nextMonth').addEventListener('click', () => shiftMonth(1));
  $('#todayBtn').addEventListener('click', () => setMonth(state.data.today));
  $('#monthPicker').addEventListener('change', (event) => {
    if (event.target.value) setMonth(`${event.target.value}-01`);
  });

  $('#gridBody').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const row = button.closest('tr[data-task]');
    if (!row) return;
    const taskId = row.dataset.task;

    if (button.dataset.action === 'cell') {
      const day = button.dataset.date;
      if (!day || day > state.data.today) return;
      const current = statusOf(taskId, 'me', day);
      const next = current === 'done' ? 'missed' : (current === 'missed' ? null : 'done');
      setMark(taskId, 'me', day, next);
    } else if (button.dataset.action === 'edit-task') {
      openEditTask(taskId);
    } else if (button.dataset.action === 'delete-task') {
      openDeleteTask(taskId);
    }
  });

  $('#addForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = $('#taskTitle');
    const title = input.value.trim();
    if (!title) {
      input.focus();
      return;
    }
    const button = $('#addBtn');
    button.disabled = true;
    try {
      const data = await enqueueWrite(() => API.addTask({
        title,
        emoji: $('#taskEmoji').value,
        category: $('#taskCategory').value,
      }));
      commitServerState(data);
      input.value = '';
      setSync('ok');
      toast(`"${title}" added — keep the streak alive 😎`, 'success');
      input.focus();
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      button.disabled = false;
    }
  });

  $('#nameForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const me = $('#nameMe').value.trim();
    if (!me) {
      toast('Enter your name.', 'error');
      return;
    }
    try {
      const data = await enqueueWrite(() => API.names({ me }));
      commitServerState(data);
      setSync('ok');
      $('#nameDialog').close();
      toast('Name saved ✅', 'success');
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  $('#editForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const title = $('#editTitle').value.trim();
    if (!title) return;
    try {
      const data = await enqueueWrite(() => API.updateTask({
        taskId: state.editingId,
        title,
        emoji: $('#editEmoji').value,
        category: $('#editCategory').value,
      }));
      commitServerState(data);
      setSync('ok');
      $('#editDialog').close();
      toast('Task updated ✅', 'success');
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  $('#confirmDelete').addEventListener('click', async () => {
    if (!state.deletingId) return;
    try {
      const data = await enqueueWrite(() => API.deleteTask({ taskId: state.deletingId }));
      commitServerState(data);
      setSync('ok');
      $('#confirmDialog').close();
      toast('Task deleted.', 'success');
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  $('#rangeTabs').addEventListener('click', (event) => {
    const button = event.target.closest('[data-range]');
    if (!button) return;
    state.chartRange = Number(button.dataset.range);
    renderProductivityChart();
  });

  $('#addGoalBtn').addEventListener('click', () => openGoalDialog());
  $('#goalsList').addEventListener('click', (event) => {
    const add = event.target.closest('[data-add-goal]');
    if (add) {
      openGoalDialog();
      return;
    }
    const action = event.target.closest('[data-goal-action]');
    const card = event.target.closest('[data-goal]');
    if (action && card) handleGoalAction(card.dataset.goal, action.dataset.goalAction, action);
  });
  $('#goalForm').addEventListener('submit', saveGoal);

  $('#journalDate').addEventListener('change', (event) => {
    if (event.target.value) setJournalDate(event.target.value);
  });
  $('#journalTodayBtn').addEventListener('click', () => setJournalDate(state.data.today));
  $('#journalRating').addEventListener('input', (event) => {
    $('#journalRatingOut').textContent = `${event.target.value} / 10`;
  });
  $('#journalForm').addEventListener('submit', saveJournal);
  $('#journalRecent').addEventListener('click', (event) => {
    const button = event.target.closest('[data-journal-date]');
    if (button) setJournalDate(button.dataset.journalDate);
  });

  const heatWrap = $('#yearHeatmap');
  if (heatWrap) {
    heatWrap.addEventListener('mouseover', (event) => {
      const cell = event.target.closest('.year-day[data-date]');
      if (cell) showHeatTooltip(cell, event.clientX, event.clientY);
    });
    heatWrap.addEventListener('mousemove', (event) => {
      const tip = $('#heatTooltip');
      if (tip && !tip.hidden) positionHeatTooltip(event.clientX, event.clientY);
    });
    heatWrap.addEventListener('mouseout', (event) => {
      const cell = event.target.closest('.year-day');
      if (!cell) return;
      const next = event.relatedTarget;
      if (next && next.closest && next.closest('.year-day')) return;
      const tip = $('#heatTooltip');
      if (tip) tip.hidden = true;
    });
  }

  $('#copyBtn').addEventListener('click', async () => {
    const text = $('#shareUrl').textContent;
    try {
      await navigator.clipboard.writeText(text);
      toast('Link copied 📋', 'success');
    } catch (_) {
      const range = document.createRange();
      range.selectNodeContents($('#shareUrl'));
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      toast('Link selected — press Ctrl+C.', 'info');
    }
  });

  $$('dialog').forEach((dialog) => {
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
      if (event.target.closest('[data-close]')) dialog.close();
    });
  });

  document.addEventListener('keydown', (event) => {
    const typing = event.target.matches('input, select, textarea');
    const dialogOpen = $$('dialog[open]').length > 0;
    if (typing || dialogOpen) return;

    if (state.view === 'tracker') {
      if (event.key === 'ArrowLeft') shiftMonth(-1);
      else if (event.key === 'ArrowRight') shiftMonth(1);
    }
    if (event.key === '/') {
      event.preventDefault();
      applyView('tracker');
      setTimeout(() => $('#taskTitle').focus(), 80);
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) poll();
  });

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (state.data) render();
    }, 150);
  });
}

/* --------------------------------------------------------------------------
   Boot
   -------------------------------------------------------------------------- */

async function loadInitial() {
  try {
    const data = await API.data();
    state.data = data;
    state.selected = data.today;
    state.month = monthStart(data.today);
    state.journalDate = data.today;
    state.loaded = true;
    setSync('ok');
    applyView(state.view, { scroll: false });
  } catch (_) {
    setSync('error');
    if (!state.offline) toast("Couldn't connect to the server. Is it running?", 'error');
    setTimeout(loadInitial, 2500);
  }
}

async function boot() {
  setupChartDefaults();
  bindEvents();
  try {
    const savedView = localStorage.getItem('streakSoloView');
    if (VIEWS.includes(savedView)) state.view = savedView;
  } catch (_) { /* ignore */ }
  await loadInitial();
  setInterval(poll, POLL_MS);
}

document.addEventListener('DOMContentLoaded', boot);
