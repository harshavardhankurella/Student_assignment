const app = document.getElementById('app');
const logoutBtn = document.getElementById('logout');
let user = null;
let watching = false;     // true while an assignment is open
let timer = null;         // teacher auto refresh

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function api(url, body) {
  const res = await fetch(url, body === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}

let toastTimer;
function toast(message, bad = false) {
  const t = document.getElementById('toast');
  t.textContent = message;
  t.className = bad ? 'bad' : '';
  t.style.display = 'block';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.style.display = 'none'), 4000);
}

function screen(html) {
  watching = false;
  clearInterval(timer);
  app.innerHTML = html;
  logoutBtn.hidden = !user;
}

function onSubmit(id, handler) {
  document.getElementById(id).addEventListener('submit', async (e) => {
    e.preventDefault();
    const button = e.target.querySelector('button[type=submit], button:not([type])');
    button.disabled = true;
    try { await handler(Object.fromEntries(new FormData(e.target)), e.target); }
    catch (err) { toast(err.message, true); }
    button.disabled = false;
  });
}

/* ---------- login and signup ---------- */
function showLogin(email = '') {
  user = null;
  const known = typeof email === 'string' ? email : '';
  screen(`
    <div class="card narrow">
      <h1>Log in</h1>
      <form id="f">
        <label>Email <input name="email" type="email" value="${esc(known)}" required autocomplete="username"></label>
        <label>Password <input name="password" type="password" required autocomplete="current-password"></label>
        <button>Log in</button>
      </form>
      <p class="muted">New student? <button class="link" id="go">Create an account</button></p>
    </div>`);
  document.getElementById('go').onclick = showSignup;
  onSubmit('f', async (d) => enter(await api('/api/login', d)));
}

function showSignup() {
  screen(`
    <div class="card narrow">
      <h1>Sign up</h1>
      <form id="f">
        <label>Email <input name="email" type="email" required></label>
        <label>Password <input name="password" id="pw" type="password" required autocomplete="new-password"></label>
        <p class="muted">8+ characters with capital, small, number and symbol.
          <button type="button" class="link" id="gen">Suggest a unique one</button></p>
        <button type="submit">Send verification code</button>
      </form>
      <p class="muted">Already registered? <button class="link" id="go">Log in</button></p>
    </div>`);
  document.getElementById('go').onclick = () => showLogin();
  document.getElementById('gen').onclick = () => {
    const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
    const random = [...crypto.getRandomValues(new Uint32Array(10))].map((n) => chars[n % chars.length]).join('');
    const pw = document.getElementById('pw');
    pw.type = 'text';
    pw.value = 'Gl@7' + random;
    toast('Write this password down before you continue.');
  };
  onSubmit('f', async (d) => {
    try {
      const r = await api('/api/signup', d);
      showVerify(d.email, r.message);
    } catch (err) {
      // Already registered: go to login with the email filled in
      if (err.message.includes('already registered')) showLogin(d.email);
      throw err;
    }
  });
}

function showVerify(email, message) {
  screen(`
    <div class="card narrow">
      <h1>Check your email</h1>
      <p>${esc(message)}</p>
      <form id="f">
        <label>6 digit code <input name="code" inputmode="numeric" maxlength="6" required></label>
        <button>Verify</button>
      </form>
      <p><button class="link" id="go">Start again</button></p>
    </div>`);
  document.getElementById('go').onclick = showSignup;
  onSubmit('f', async (d) => enter(await api('/api/verify', { email, code: d.code })));
}

function enter(u) {
  user = u;
  if (u.role === 'teacher') return showTeacher();
  if (!u.profile) return showProfile();
  showHome();
}

/* ---------- student ---------- */
function showProfile() {
  screen(`
    <div class="card narrow">
      <h1>Create your profile</h1>
      <form id="f">
        <label>First name <input name="firstName" required maxlength="40"></label>
        <label>Surname <input name="surname" required maxlength="40"></label>
        <label>Date of birth <input name="dob" type="date" required min="1940-01-01"></label>
        <label>Course <select name="course" required>
          <option value="">Select a course</option>
          ${user.courses.map((c) => `<option>${esc(c)}</option>`).join('')}
        </select></label>
        <button>Save profile</button>
      </form>
    </div>`);
  onSubmit('f', async (d) => enter(await api('/api/profile', d)));
}

function profileCard() {
  const p = user.profile;
  return `<div class="card">
    <h2>${esc(p.firstName)} ${esc(p.surname)}</h2>
    <div class="muted">${esc(p.course)} · Born ${esc(p.dob)} · ${esc(user.email)}</div>
    <button id="tabToday">Today's assignment</button>
    <button id="tabResults">My results</button>
  </div>`;
}

function bindTabs() {
  document.getElementById('tabToday').onclick = () => showHome().catch(fail);
  document.getElementById('tabResults').onclick = () => showResults().catch(fail);
}

const fail = (err) => toast(err.message, true);

/* ---------- graphs and performance ---------- */
const percent = (h) => Math.round((h.score / h.total) * 100);
const level = (avg) => avg === null ? 'No marks yet'
  : avg >= 80 ? 'Excellent' : avg >= 60 ? 'Good' : avg >= 40 ? 'Average' : 'Needs help';

// Bar graph drawn with SVG, no extra library. items: [{ label, value }] value = 0..100
function graph(items) {
  if (!items.length) return '<p class="muted">The graph appears after the first result.</p>';
  const step = 64, width = Math.max(320, items.length * step + 50);
  const y = (v) => 180 - v * 1.5;
  return `<div class="scroll"><svg class="graph" width="${width}" height="210" role="img" aria-label="Marks graph in percent">
    ${[0, 50, 100].map((v) => `<line x1="40" x2="${width}" y1="${y(v)}" y2="${y(v)}"/><text x="34" y="${y(v) + 4}" text-anchor="end">${v}%</text>`).join('')}
    ${items.map((it, i) => `<rect x="${52 + i * step}" y="${y(it.value)}" width="40" height="${it.value * 1.5}" rx="3"/>
      <text x="${72 + i * step}" y="${y(it.value) - 5}" text-anchor="middle">${it.value}%</text>
      <text x="${72 + i * step}" y="198" text-anchor="middle">${esc(it.label)}</text>`).join('')}
  </svg></div>`;
}
const dayGraph = (list) => graph(list.map((h) => ({ label: h.date.slice(5), value: percent(h) })));
const when = (ms) => new Date(ms).toLocaleString();

function resultBlock(p) {
  if (!p.released) {
    return `<div class="card"><h3>${esc(p.date)} · ${esc(p.course)}</h3>
      <p>Submitted. Your result will be released on <b>${esc(when(p.releaseAt))}</b>.</p></div>`;
  }
  return `<div class="card"><h3>${esc(p.date)} · ${esc(p.course)}</h3>
    <h2>Score: ${p.score} / ${p.total}</h2>
    ${p.questions.map((q, i) => `<div class="question"><p>${i + 1}. ${esc(q.text)}</p>
      <div class="${q.yours === q.correct ? 'right' : 'wrong'}">Your answer: ${esc(q.yours)}</div>
      ${q.yours === q.correct ? '' : `<div>Correct answer: ${esc(q.correct)}</div>`}</div>`).join('')}
  </div>`;
}

async function showHome() {
  const paper = await api('/api/assignment');
  if (paper.submitted) {
    screen(profileCard() + resultBlock(paper));
    bindTabs();
    return refreshAt([paper], showHome);
  }
  screen(profileCard() + `
    <div class="card">
      <h2>Assignment for ${esc(paper.date)}</h2>
      <div class="alert">Answer all ${paper.total} questions. Leaving this tab or window is reported to your teacher with your name.</div>
      <form id="f">
        ${paper.questions.map((q, i) => `<div class="question"><p>${i + 1}. ${esc(q.text)}</p>
          ${q.options.map((o) => `<label class="option"><input type="radio" name="q${i}" value="${esc(o)}" ${o === q.yours ? 'checked' : ''} required> ${esc(o)}</label>`).join('')}
        </div>`).join('')}
        <button>Submit assignment</button>
      </form>
    </div>`);
  bindTabs();
  watching = true;
  const form = document.getElementById('f');
  let queue = Promise.resolve();   // save one at a time, in order
  form.addEventListener('change', () => {
    const data = new FormData(form);
    const answers = paper.questions.map((_, i) => data.get('q' + i));
    queue = queue.then(() => api('/api/draft', { date: paper.date, answers }))
      .catch(() => toast('Could not save your answer. Check the server.', true));
  });
  onSubmit('f', async (d) => {
    const answers = paper.questions.map((_, i) => d['q' + i]);
    await api('/api/submit', { date: paper.date, answers });
    toast('Submitted');
    await showHome();
  });
}

async function showResults() {
  const list = await api('/api/results');   // newest first
  if (!list.length) {
    screen(profileCard() + '<div class="card">No submissions yet.</div>');
    return bindTabs();
  }
  const done = list.filter((p) => p.released);
  const marks = done.reduce((n, p) => n + p.score, 0);
  const outOf = done.reduce((n, p) => n + p.total, 0);
  const avg = outOf ? Math.round((marks / outOf) * 100) : null;
  screen(profileCard() + `
    <div class="card"><h2>My daily marks</h2>
      <p><b>Total: ${marks} / ${outOf}</b> · Average: ${avg === null ? '-' : avg + '%'} · Performance: <b>${level(avg)}</b></p>
      ${dayGraph([...done].reverse())}
      <div class="scroll"><table><tr><th>Date</th><th>Course</th><th>Marks</th><th>Percent</th><th>Performance</th></tr>
        ${list.map((p) => p.released
          ? `<tr><td>${esc(p.date)}</td><td>${esc(p.course)}</td><td>${p.score} / ${p.total}</td><td>${percent(p)}%</td><td>${level(percent(p))}</td></tr>`
          : `<tr><td>${esc(p.date)}</td><td>${esc(p.course)}</td><td colspan="3">Result on ${esc(when(p.releaseAt))}</td></tr>`).join('')}
      </table></div>
    </div>` + list.map(resultBlock).join(''));
  bindTabs();
  refreshAt(list, showResults);
}

// Shows the result by itself when the waiting time is over
function refreshAt(papers, page) {
  const waiting = papers.filter((p) => !p.released).map((p) => p.releaseAt);
  if (waiting.length) timer = setTimeout(() => page().catch(fail), Math.max(1000, Math.min(...waiting) - Date.now() + 1000));
}

/* ---------- tab switch detection ---------- */
let lastReport = 0;
function report(type) {
  if (!watching || Date.now() - lastReport < 1500) return;
  lastReport = Date.now();
  api('/api/alert', { type }).catch(() => {});
  toast('Warning: this action was reported to your teacher.', true);
}
document.addEventListener('visibilitychange', () => { if (document.hidden) report('tab'); });
window.addEventListener('blur', () => setTimeout(() => { if (!document.hidden) report('blur'); }, 200));
document.addEventListener('copy', (e) => { if (watching) { e.preventDefault(); report('copy'); } });
document.addEventListener('paste', () => report('paste'));

/* ---------- teacher ---------- */
async function showTeacher() {
  screen('<h1>Teacher dashboard</h1><div id="live">Loading…</div>');
  let data, lastText = '', seen = null, course = '', chosen = '';

  function draw() {
    const d = data;
    const live = document.getElementById('live');
    if (!live) return;
    const stat = (n, t) => `<div class="stat"><b>${n}</b>${t}</div>`;
    const inCourse = d.students.filter((s) => !course || s.course === course);
    // Rank: most total marks first, then higher average. Equal students share a rank.
    const ranked = inCourse.filter((s) => s.outOf)
      .sort((x, y) => y.marks - x.marks || y.average - x.average);
    const rankOf = (s) => ranked.findIndex((r) => r.marks === s.marks && r.average === s.average) + 1;
    const days = {};
    inCourse.forEach((s) => s.history.forEach((h) => {
      days[h.date] ??= { score: 0, total: 0 };
      days[h.date].score += h.score;
      days[h.date].total += h.total;
    }));
    const classDays = Object.keys(days).sort().map((date) => ({ date, ...days[date] }));
    const one = d.students.find((s) => s.email === chosen);
    const courses = [...new Set(d.students.map((s) => s.course).filter(Boolean))].sort();

    live.innerHTML = `
      <div class="stats">
        ${stat(d.counts.registered, 'Registered students')}
        ${stat(d.counts.loggedIn, 'Logged in today')}
        ${stat(d.counts.profiles, 'Profiles filled')}
        ${stat(d.counts.submitted, 'Submitted today')}
      </div>
      <div class="card"><h2>Red alerts today</h2>
        ${d.alerts.length ? d.alerts.map((a) => `<div class="alert"><b>${esc(a.name)}</b>: ${esc(a.problem)} <span class="muted">${esc(new Date(a.time).toLocaleTimeString())}</span></div>`).join('') : '<p class="muted">No alerts.</p>'}
      </div>
      <div class="card"><h2>Ranking</h2>
        <label>Course <select id="course"><option value="">All courses</option>
          ${courses.map((c) => `<option ${c === course ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
        <div class="scroll"><table><tr><th>Rank</th><th>Name</th><th>Total marks</th><th>Average</th><th>Days</th><th>Performance</th></tr>
          ${ranked.map((s) => `<tr><td>${rankOf(s)}</td><td>${esc(s.name || s.email)}</td><td>${s.marks} / ${s.outOf}</td>
            <td><div class="meter"><i style="width:${s.average}%"></i></div> ${s.average}%</td><td>${s.history.length}</td><td>${level(s.average)}</td></tr>`).join('')
          || '<tr><td colspan="6">No submissions yet.</td></tr>'}
        </table></div>
      </div>
      <div class="card"><h2>Class average by day</h2>${dayGraph(classDays)}</div>
      <div class="card"><h2>Student performance</h2>
        <label>Student <select id="student"><option value="">Select a student</option>
          ${d.students.map((s) => `<option value="${esc(s.email)}" ${s.email === chosen ? 'selected' : ''}>${esc(s.name || s.email)}</option>`).join('')}</select></label>
        ${one ? `<p><b>${esc(one.name || one.email)}</b> · Average: ${one.average === null ? '-' : one.average + '%'} · <b>${level(one.average)}</b></p>
          ${dayGraph(one.history)}
          <div class="scroll"><table><tr><th>Date</th><th>Course</th><th>Marks</th><th>Percent</th><th>Alerts</th></tr>
            ${[...one.history].reverse().map((h) => `<tr class="${h.alerts ? 'flag' : ''}"><td>${esc(h.date)}</td><td>${esc(h.course)}</td><td>${h.score} / ${h.total}</td><td>${percent(h)}%</td><td>${h.alerts}</td></tr>`).join('')}
          </table></div>` : ''}
      </div>
      <div class="card scroll"><h2>Today's status</h2>
        <table><tr><th>Name</th><th>Email</th><th>Date of birth</th><th>Course</th><th>Login today</th><th>Assignment</th><th>Score</th><th>Alerts</th></tr>
        ${d.students.map((s) => `<tr class="${s.alerts ? 'flag' : ''}"><td>${esc(s.name || '(no profile)')}</td><td>${esc(s.email)}</td><td>${esc(s.dob)}</td><td>${esc(s.course)}</td><td>${s.loggedInToday ? 'Yes' : 'No'}</td><td>${s.status}</td><td>${s.score}</td><td>${s.alerts}</td></tr>`).join('')}
        </table>
      </div>`;
    document.getElementById('course').onchange = (e) => { course = e.target.value; draw(); };
    document.getElementById('student').onchange = (e) => { chosen = e.target.value; draw(); };
  }

  async function refresh() {
    let d;
    try { d = await api('/api/teacher'); }
    catch (err) { clearInterval(timer); return fail(err); }
    if (seen !== null && d.alerts.length && d.alerts[0].time > seen) {
      toast(`RED ALERT: ${d.alerts[0].name}. ${d.alerts[0].problem}`, true);
    }
    seen = d.alerts[0]?.time || 0;
    const text = JSON.stringify(d);
    if (text === lastText) return;   // redraw only when something changed
    lastText = text;
    data = d;
    draw();
  }
  await refresh();
  timer = setInterval(refresh, 3000);
}

logoutBtn.onclick = async () => {
  watching = false;
  await api('/api/logout', {}).catch(() => {});
  showLogin();
};

api('/api/me').then(enter).catch(() => showLogin());
