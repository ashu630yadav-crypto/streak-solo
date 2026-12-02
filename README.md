# 🔥 Streak Solo — Growth Dashboard

**Track your habits. Measure your growth. Become better every day.**

Streak Solo is a private daily habit tracker and personal growth dashboard for
one person. It runs on your own computer with plain Python, or for free on
Render so you can open it from any device. All data is still plain JSON.

**Live copy:** <https://streak-solo.onrender.com>

The upgrade in this version applies to **Streak Solo only**. The separate
**Streak Duo** app, its data, and its public link are untouched.

---

## What's new

### Growth dashboard

The homepage now opens on **Overview**, with four cards:

- **Tasks Completed** — all-time completed ticks, compared with the previous week.
- **Completion Rate** — completed ÷ marked tasks, compared with the previous week.
- **Current Streak** — your best active streak across all tasks.
- **Productive Days** — all-time days with at least one completed task.

The “previous week” comparison uses this week so far versus the same days last
week, so Monday is compared with last Monday, Tuesday with last Tuesday, and so on.

### Productivity trend

A **Chart.js** line chart shows completed tasks per day. Use the **7 D / 30 D /
90 D / 1 Y** filters to change the range. A dashed line shows the daily average
for the selected period.

### Personal Growth Score

The score is out of **100** and is recalculated from your recent activity:

| Part | Weight |
|---|---:|
| Task completion | 30% |
| Consistency | 25% |
| Learning (journal) | 20% |
| Habit completion | 15% |
| Goal progress | 10% |

The dashboard also shows the score change compared with the previous week and a
small breakdown for each part. The score is a compass, not a judgment.

### Full-year activity calendar

The Analytics page includes a GitHub-style **365-day heatmap**:

- Darker green means more tasks completed that day.
- Hover over a day to see the date, completed tasks, missed tasks, and daily
  completion percentage.
- Today is outlined in orange.

### Task categories

Every task can belong to one of six categories:

- Programming
- Academics
- Fitness
- Reading
- Personal Growth
- Other

Older tasks are given a sensible starting category based on their emoji/title.
You can change any task's category when editing it. A doughnut chart shows where
your completed effort went over the last 30 days, and a bar chart compares
completed and missed tasks over the last six months.

### Weekly performance report

The Reports page shows:

- Total tasks completed and missed
- Completion rate
- Most productive day
- Least productive day
- Best streak within the week
- A calculated weekly insight that compares this week with last week
- A monthly summary for the current month

### Daily journal

The Journal page asks five reflection prompts:

1. What did I accomplish today?
2. What new thing did I learn?
3. What was my biggest distraction?
4. What could I improve tomorrow?
5. What is one thing I'm grateful for today?

You also give the day a **1–10 rating**. One entry is saved per date. Recent
reflections appear in a sidebar and can be opened again for editing. Journal
entries count toward the **Learning** part of your Growth Score.

### Goal management

The Goals page supports goals with:

- Title and category
- Current progress, target, and unit
- Start date and deadline
- Optional related tasks
- Progress bar and completion status
- Quick **+1**, **Mark done**, **Edit**, and **Delete** actions

Goal progress is part of your Personal Growth Score. Goals are marked
**Completed** automatically when progress reaches the target, and **Overdue**
when the deadline passes without completion.

### Navigation and achievements

Use the navigation bar to switch between:

**Overview · Daily Tracker · Analytics · Goals · Habits · Journal · Achievements · Reports**

The Achievements page tracks milestones such as your first completed task,
7-day and 30-day streaks, perfect days, journal entries, goals, and 100 total
completed tasks.

The original task tracker, tick/cross marks, streaks, weekly recap, editable
name, auto-sync, and JSON backup all still work.

---

## How to run

### Easiest way

Double-click **`Start Streak Solo.bat`**.

A window opens and the site loads at:

```text
http://localhost:8100
```

Keep the window open while you use the site. To stop, press `Ctrl + C` or close
the window.

### From a terminal

```bash
python server.py
```

Options:

```bash
python server.py --port 8200
python server.py --no-browser
```

If the site is already running, starting the server again opens the existing
instance instead of creating a second copy.

---

## Open it on your phone

1. Start the server.
2. Use the **“On your phone”** link printed in the server window, or the link at
   the bottom of the site.
3. Open it on your phone while both devices are on the same Wi-Fi.
4. If Windows Firewall asks for permission, click **Allow access**.

The footer has a **Copy** button for the link.

---

## Temporary public link

Use **`Start Public Link.bat`** to create a temporary Cloudflare quick tunnel to
port **8100**.

- The address changes whenever the tunnel restarts.
- It only works while the computer, local server, and tunnel are running.
- There is no login. Anyone with the link can view and edit the data, so keep it
  private.
- Your data still stays in `data.json` on your computer.
- A permanent address requires a hosting account or a named Cloudflare tunnel.

---

## Live on Render (free)

The project can run as a free Render web service, independent of your computer.
This is the hosted setup used by this repository:

| Item | Value |
|---|---|
| Live app | `https://streak-solo.onrender.com` |
| Code repository | `ashu630yadav-crypto/streak-solo` |
| Private data repository | `ashu630yadav-crypto/streak-solo-data` |
| Runtime | Python |
| Build command | `pip install -r requirements.txt` |
| Start command | `python server.py --no-browser` |
| Health check | `/api/health` |
| Compute plan | Free |

The code repository is public, but it contains **no personal data**. Your live
`data.json` is stored in the **private** data repository instead. The included
`render.yaml` describes the service, so it can also be deployed as a Render
Blueprint.

Set these environment variables on the Render service:

```text
STREAK_DATA_REPO=ashu630yadav-crypto/streak-solo-data
STREAK_GITHUB_TOKEN=<token with Contents read/write access to the data repo>
STREAK_DATA_BRANCH=main
STREAK_DATA_PATH=data.json
```

Notes:

- The GitHub token is a secret. Set it only in Render's Environment settings;
  never commit it.
- The free Render service spins down after 15 minutes of inactivity. The next
  visit wakes it up, which can take about a minute.
- Render's free filesystem is temporary, so the private GitHub data repository
  is what makes your data survive restarts and redeploys.
- If you replace the token, update `STREAK_GITHUB_TOKEN` in Render and redeploy.
- `data.json` and local backups are intentionally excluded from the public code
  repository by `.gitignore`.

---

## Where the data lives

In local mode, `streak-solo/data.json` is the live database. In hosted mode, the
same JSON is stored in the private `streak-solo-data` GitHub repository and
cached locally on the running service. The schema is **version 2**:

```json
{
  "version": 2,
  "names": { "me": "Your name" },
  "tasks": [],
  "records": {},
  "journal": {},
  "goals": []
}
```

- `tasks` contains `id`, `title`, `emoji`, `category`, and `created`.
- `records` stores each task's daily `done` / `missed` marks.
- `journal` stores one reflection per date.
- `goals` stores goal progress, dates, category, and related task IDs.

Writes are atomic (temporary file, then replace) and retry briefly if Windows,
antivirus, or OneDrive locks the file. A temporary read/write lock will not be
treated as corrupted data. If `data.json` is genuinely unreadable, the server
keeps a `.broken-*` copy before starting fresh.

In hosted mode, the server keeps the JSON in memory after the first load, sends
each change to the private GitHub repository, and keeps a local copy as a
recovery fallback. This keeps the free Render service fast without losing data
when it restarts.

Existing solo data was preserved during the upgrade. Pre-upgrade backups are in
the project folder:

- `data.backup-before-growth-20261202-120103.json`
- `server.backup-before-growth-20261202-120103.py`

To make a fresh backup, use the **⬇ Backup** link in the footer or open:

```text
http://localhost:8100/api/export
```

To restore, stop the server, replace `data.json` with a backup, and start the
server again. To reset everything, delete `data.json` and restart; fresh default
data will be created.

---

## Charts and internet access

The charts use **Chart.js** from the jsDelivr CDN:

```text
https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js
```

The tracker, goals, journal, and reports still work without internet access.
If Chart.js cannot load, the chart areas show a short fallback message instead
of breaking the page.

---

## Files

```text
streak-solo/
├── server.py                     # zero-dependency Python server + remote storage
├── requirements.txt              # intentionally empty (no third-party packages)
├── render.yaml                   # Render Blueprint for the free web service
├── Procfile                      # fallback start command for hosts that use Procfile
├── Start Streak Solo.bat         # local launcher
├── Start Public Link.bat         # temporary public tunnel
├── data.json                     # local live data (excluded from the public repo)
├── data.backup-before-growth-*.json
├── server.backup-before-growth-*.py
├── README.md
└── public/
    ├── index.html                # dashboard layout and dialogs
    ├── style.css                 # dark theme, orange accent, responsive layout
    └── app.js                    # stats, charts, goals, journal, reports
```

---

## API endpoints

The frontend uses these local endpoints:

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/data` | Read the current data snapshot |
| POST | `/api/mark` | Set or clear a task mark |
| POST | `/api/tasks` | Add a task with category |
| POST | `/api/tasks/update` | Edit a task |
| POST | `/api/tasks/delete` | Delete a task and its history |
| POST | `/api/names` | Update the display name |
| POST | `/api/journal` | Save or clear a journal entry |
| POST | `/api/goals/save` | Add or update a goal |
| POST | `/api/goals/delete` | Delete a goal |
| GET | `/api/export` | Download a JSON backup |
| GET | `/api/health` | Health check |

---

## Troubleshooting

**The site won't open**

- Make sure the server window is still open.
- Open `http://localhost:8100`.
- If port 8100 is busy, the server uses the next free port and prints the link.

**The public link doesn't work**

- Start the local server first, then the public-link window.
- Keep both windows open.
- Restarting the tunnel creates a new address.

**Charts are missing**

- Check your internet connection; Chart.js loads from a CDN.
- The rest of the app still works without charts.

**I lost my data**

- Check that `data.json` is still in `streak-solo/`.
- Restore the latest `data.backup-before-growth-*.json` if needed.

---

Made for one person — a little progress, every day. 🔥
