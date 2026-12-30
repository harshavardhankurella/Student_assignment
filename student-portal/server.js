const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

try { process.loadEnvFile(path.join(__dirname, '.env')); } catch { /* no .env file */ }

const { sendMail } = require('./mailer');
const BANK = require('./questions');

const PORT = process.env.PORT || 3000;
const DELAY_MS = Number(process.env.RESULT_DELAY_HOURS || 5) * 3600 * 1000;
const PER_DAY = 10;
const TEACHER_EMAIL = (process.env.TEACHER_EMAIL || 'teacher@school.com').toLowerCase();
const TEACHER_PASSWORD = process.env.TEACHER_PASSWORD || crypto.randomBytes(9).toString('base64url');
const EMAIL_ON = Boolean(process.env.SMTP_USER && process.env.SMTP_PASS);

/* ---------- storage (a JSON file) ---------- */
const DB_FILE = path.join(__dirname, 'data.json');
let db = { students: {}, papers: {}, alerts: [] };
if (fs.existsSync(DB_FILE)) db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
function save() {
  fs.writeFileSync(DB_FILE + '.tmp', JSON.stringify(db, null, 2));
  fs.renameSync(DB_FILE + '.tmp', DB_FILE);
}

/* ---------- helpers ---------- */
const sessions = new Map();   // token -> { email, role, expires }
const pending = new Map();    // email -> { salt, hash, code, expires, tries }
const attempts = new Map();   // key -> { count, until }

class Fail extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
const today = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD, server time
const hashPassword = (password, salt) => crypto.scryptSync(password, salt, 64).toString('hex');
const sameText = (a, b) => crypto.timingSafeEqual(
  crypto.createHash('sha256').update(a).digest(), crypto.createHash('sha256').update(b).digest());

function limit(key, max = 8, minutes = 10) {
  const now = Date.now();
  let a = attempts.get(key);
  if (!a || a.until < now) a = { count: 0, until: now + minutes * 60000 };
  a.count++;
  attempts.set(key, a);
  if (a.count > max) throw new Fail('Too many attempts. Please wait a few minutes.', 429);
}

function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/* Each student gets their own set of questions, order and option order. */
function getPaper(email, student) {
  const key = `${email}|${today()}`;
  if (db.papers[key]) return db.papers[key];
  const course = student.profile.course;
  const used = new Set(Object.values(db.papers)
    .filter((p) => p.date === today() && p.course === course)
    .map((p) => p.signature));
  let picked, signature, tries = 0;
  do {
    picked = shuffle(BANK[course].map((_, i) => i)).slice(0, PER_DAY);
    signature = [...picked].sort((a, b) => a - b).join(',');
  } while (used.has(signature) && ++tries < 50);
  const questions = picked.map((i) => {
    const [text, answer, ...wrong] = BANK[course][i];
    return { text, options: shuffle([answer, ...wrong]), answer };
  });
  db.papers[key] = { email, date: today(), course, signature, questions, submittedAt: null };
  save();
  return db.papers[key];
}

/* What a student is allowed to see (never the answers before release). */
function studentView(paper) {
  const releaseAt = paper.submittedAt ? paper.submittedAt + DELAY_MS : null;
  const released = releaseAt !== null && Date.now() >= releaseAt;
  return {
    date: paper.date,
    course: paper.course,
    submitted: Boolean(paper.submittedAt),
    releaseAt,
    released,
    score: released ? paper.score : null,
    total: paper.questions.length,
    questions: paper.questions.map((q, i) => ({
      text: q.text,
      options: q.options,
      yours: paper.submittedAt ? paper.chosen[i] : paper.draft?.[i] ?? null,
      correct: released ? q.answer : null,
    })),
  };
}

function needUser(req, role) {
  const token = /(?:^|;\s*)sid=([a-f0-9]+)/.exec(req.headers.cookie || '')?.[1];
  const s = sessions.get(token);
  if (!s || s.expires < Date.now()) throw new Fail('Please log in.', 401);
  if (role && s.role !== role) throw new Fail('Not allowed.', 403);
  return { ...s, token };
}

function startSession(res, email, role) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { email, role, expires: Date.now() + 8 * 3600 * 1000 });
  res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800`);
}

function me(email, role) {
  if (role === 'teacher') return { role, email };
  return { role, email, profile: db.students[email].profile, courses: Object.keys(BANK) };
}

/* ---------- API ---------- */
const routes = {
  async 'POST /api/signup'(req, res, body) {
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email)) throw new Fail('Enter a valid email address.');
    if (password.length < 8 || password.length > 100 || !/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/\d/.test(password) || !/[^A-Za-z0-9]/.test(password))
      throw new Fail('Password needs 8+ characters with a capital letter, small letter, number and symbol.');
    if (db.students[email] || email === TEACHER_EMAIL) throw new Fail('This email is already registered. Please log in.');
    limit('signup:' + email, 5);
    const salt = crypto.randomBytes(16).toString('hex');
    const code = String(crypto.randomInt(100000, 1000000));
    pending.set(email, { salt, hash: hashPassword(password, salt), code, expires: Date.now() + 10 * 60000, tries: 0 });
    if (EMAIL_ON) {
      try {
        await sendMail(email, 'Your verification code', `Your code is ${code}. It works for 10 minutes.`);
      } catch (err) {
        console.error('Email error:', err.message);
        throw new Fail('Could not send the email. Check the SMTP settings.', 502);
      }
    } else {
      console.log(`\n  Verification code for ${email}: ${code}\n`);
    }
    return { message: EMAIL_ON ? 'Code sent to your email.' : 'Test mode: the code is printed in the server terminal.' };
  },

  'POST /api/verify'(req, res, body) {
    const email = String(body.email || '').trim().toLowerCase();
    const p = pending.get(email);
    if (!p || p.expires < Date.now()) throw new Fail('Code expired. Sign up again.');
    if (++p.tries > 5) { pending.delete(email); throw new Fail('Too many wrong codes. Sign up again.'); }
    if (!sameText(String(body.code || '').trim(), p.code)) throw new Fail('Wrong code.');
    pending.delete(email);
    db.students[email] = { salt: p.salt, hash: p.hash, profile: null, joined: Date.now(), lastLogin: Date.now() };
    save();
    startSession(res, email, 'student');
    return me(email, 'student');
  },

  'POST /api/login'(req, res, body) {
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '').slice(0, 100);
    limit('login:' + email);
    if (email === TEACHER_EMAIL) {
      if (!sameText(password, TEACHER_PASSWORD)) throw new Fail('Wrong email or password.', 401);
      attempts.delete('login:' + email);
      startSession(res, email, 'teacher');
      return me(email, 'teacher');
    }
    const s = db.students[email];
    if (!s || !sameText(hashPassword(password, s.salt), s.hash)) throw new Fail('Wrong email or password.', 401);
    attempts.delete('login:' + email);
    s.lastLogin = Date.now();
    save();
    startSession(res, email, 'student');
    return me(email, 'student');
  },

  'POST /api/logout'(req, res) {
    sessions.delete(needUser(req).token);
    res.setHeader('Set-Cookie', 'sid=; Path=/; Max-Age=0');
    return {};
  },

  'GET /api/me'(req) {
    const u = needUser(req);
    return me(u.email, u.role);
  },

  'POST /api/profile'(req, res, body) {
    const u = needUser(req, 'student');
    const s = db.students[u.email];
    if (s.profile) throw new Fail('Your profile is already saved.');
    const clean = (v) => String(v || '').trim().slice(0, 40);
    const firstName = clean(body.firstName), surname = clean(body.surname);
    const dob = String(body.dob || ''), course = String(body.course || '');
    if (!/^[\p{L}\p{M} .'-]+$/u.test(firstName) || !/^[\p{L}\p{M} .'-]+$/u.test(surname)) throw new Fail('Enter your name and surname using letters.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dob) || Number.isNaN(Date.parse(dob)) || dob >= today() || dob < '1940-01-01') throw new Fail('Enter a valid date of birth.');
    if (!Object.hasOwn(BANK, course)) throw new Fail('Choose a course from the list.');
    s.profile = { firstName, surname, dob, course };
    save();
    return me(u.email, 'student');
  },

  'GET /api/assignment'(req) {
    const u = needUser(req, 'student');
    const s = db.students[u.email];
    if (!s.profile) throw new Fail('Create your profile first.');
    return studentView(getPaper(u.email, s));
  },

  'GET /api/results'(req) {
    const u = needUser(req, 'student');
    return Object.values(db.papers)
      .filter((p) => p.email === u.email && p.submittedAt)
      .sort((a, b) => b.date.localeCompare(a.date))
      .map(studentView);
  },

  // Saves half finished answers so they are still there after logout
  'POST /api/draft'(req, res, body) {
    const u = needUser(req, 'student');
    const paper = db.papers[`${u.email}|${body.date}`];
    if (!paper || body.date !== today() || paper.submittedAt || !Array.isArray(body.answers)) return {};
    paper.draft = paper.questions.map((q, i) => (q.options.includes(body.answers[i]) ? body.answers[i] : null));
    save();
    return {};
  },

  'POST /api/submit'(req, res, body) {
    const u = needUser(req, 'student');
    const paper = db.papers[`${u.email}|${body.date}`];
    if (!paper || body.date !== today()) throw new Fail('This assignment has closed. Refresh the page.');
    if (paper.submittedAt) throw new Fail('You already submitted today.');
    const chosen = body.answers;
    if (!Array.isArray(chosen) || chosen.length !== paper.questions.length ||
        !paper.questions.every((q, i) => q.options.includes(chosen[i])))
      throw new Fail(`Please answer all ${paper.questions.length} questions.`);
    paper.chosen = chosen;
    paper.score = paper.questions.filter((q, i) => q.answer === chosen[i]).length;
    paper.submittedAt = Date.now();
    save();
    return studentView(paper);
  },

  'POST /api/alert'(req, res, body) {
    const u = needUser(req, 'student');
    const paper = db.papers[`${u.email}|${today()}`];
    if (!paper || paper.submittedAt) return {};   // only during an open assignment
    const problems = {
      tab: 'Switched tab or minimised the window',
      blur: 'Clicked outside the assignment window',
      copy: 'Tried to copy question text',
      paste: 'Tried to paste',
    };
    if (!Object.hasOwn(problems, body.type)) throw new Fail('Unknown alert.');
    db.alerts.push({ email: u.email, problem: problems[body.type], time: Date.now(), date: today() });
    db.alerts = db.alerts.slice(-1000);
    save();
    return {};
  },

  'GET /api/teacher'(req) {
    needUser(req, 'teacher');
    const day = today();
    const nameOf = (email) => {
      const p = db.students[email]?.profile;
      return p ? `${p.firstName} ${p.surname}` : email;
    };
    const students = Object.entries(db.students).map(([email, s]) => {
      const paper = db.papers[`${email}|${day}`];
      const history = Object.values(db.papers)
        .filter((p) => p.email === email && p.submittedAt)
        .sort((a, b) => a.date.localeCompare(b.date))
        .map((p) => ({ date: p.date, course: p.course, score: p.score, total: p.questions.length,
          alerts: db.alerts.filter((a) => a.email === email && a.date === p.date).length }));
      const marks = history.reduce((n, h) => n + h.score, 0);
      const outOf = history.reduce((n, h) => n + h.total, 0);
      return {
        history,
        marks,
        outOf,
        average: outOf ? Math.round((marks / outOf) * 100) : null,
        email,
        name: s.profile ? nameOf(email) : '',
        dob: s.profile?.dob || '',
        course: s.profile?.course || '',
        loggedInToday: new Date(s.lastLogin).toLocaleDateString('en-CA') === day,
        status: paper?.submittedAt ? 'Submitted' : paper ? 'In progress' : 'Not started',
        score: paper?.submittedAt ? `${paper.score}/${paper.questions.length}` : '',
        alerts: db.alerts.filter((a) => a.email === email && a.date === day).length,
      };
    });
    return {
      counts: {
        registered: students.length,
        loggedIn: students.filter((s) => s.loggedInToday).length,
        profiles: students.filter((s) => s.name).length,
        submitted: students.filter((s) => s.status === 'Submitted').length,
      },
      students,
      alerts: db.alerts.filter((a) => a.date === day).reverse().slice(0, 100)
        .map((a) => ({ name: nameOf(a.email), problem: a.problem, time: a.time })),
    };
  },
};

/* ---------- server ---------- */
const FILES = {
  '/': ['index.html', 'text/html'],
  '/style.css': ['style.css', 'text/css'],
  '/app.js': ['app.js', 'text/javascript'],
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    if (!(req.headers['content-type'] || '').startsWith('application/json')) return reject(new Fail('JSON only.', 415));
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 20000) { reject(new Fail('Request too large.', 413)); req.destroy(); }
    });
    req.on('end', () => {
      try { resolve(JSON.parse(data || '{}') || {}); } catch { reject(new Fail('Bad request.')); }
    });
    req.on('error', reject);
  });
}

http.createServer(async (req, res) => {
  const url = req.url.split('?')[0];
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method === 'GET' && Object.hasOwn(FILES, url)) {
      const [file, type] = FILES[url];
      res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' });
      return res.end(fs.readFileSync(path.join(__dirname, 'public', file)));
    }
    const route = `${req.method} ${url}`;
    if (!Object.hasOwn(routes, route)) throw new Fail('Not found.', 404);
    const body = req.method === 'POST' ? await readBody(req) : {};
    const result = await routes[route](req, res, body);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  } catch (err) {
    if (!(err instanceof Fail)) console.error(err);
    if (res.writableEnded || res.destroyed) return;
    res.writeHead(err.status || 500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err instanceof Fail ? err.message : 'Server error.' }));
  }
}).listen(PORT, () => {
  console.log(`\nStudent portal running at  http://localhost:${PORT}`);
  console.log(`Teacher login: ${TEACHER_EMAIL}`);
  if (!process.env.TEACHER_PASSWORD) console.log(`Teacher password (this run only): ${TEACHER_PASSWORD}`);
  console.log(EMAIL_ON ? 'Email sending: ON' : 'Email sending: OFF (codes are printed here)');
});
