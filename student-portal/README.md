# Green Leaf Student Portal

## Run it (step by step)
1. Install Node.js (LTS version) from https://nodejs.org
2. Unzip this folder and open it in VS Code (File > Open Folder).
3. Copy `.env.example`, rename the copy to `.env`, and change the teacher password.
4. Open the terminal (Terminal > New Terminal) and type:  `node server.js`
5. Open http://localhost:3000 in the browser. No `npm install` is needed.

## Try it
- Student: Create an account. In test mode the 6 digit code appears in the VS Code terminal.
- Teacher: log in on the same login page with TEACHER_EMAIL and TEACHER_PASSWORD.
- Use two different browsers (or one normal + one private window) to see both at once.

## Send real verification emails (Gmail)
1. Turn on 2-Step Verification in your Google account.
2. Create an "App password" in the Google account security settings.
3. Put your Gmail in SMTP_USER and the app password in SMTP_PASS, then restart.

## Files
- server.js      backend: signup, login, profile, assignments, results, alerts
- mailer.js      email sending
- questions.js   courses and questions (add your own here)
- public/        the pages, colours (style.css) and browser code
- data.json      created automatically; holds your data (delete it to reset)

## Good to know
- Tab switch alerts cannot detect a second phone or another person helping.
- Results show to the teacher at once, to students after RESULT_DELAY_HOURS.
  For quick testing set RESULT_DELAY_HOURS=0.01 (36 seconds).
- Before putting it on the internet: use HTTPS and a real database.
  Students' names and birth dates are private, so do not share data.json.
