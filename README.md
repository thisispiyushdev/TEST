# Red Hat CBT Assessment Portal (Cloudflare Workers + D1)

Dynamic Computer-Based Testing (CBT) portal built exclusively for **Red Hat** training & certification tracks (**RH124, RH134, EX200 / RHCSA, RH294**).

## Features
- **Student Direct Login**: Students enter their name (and optional Batch / Roll No.), select an active Red Hat test paper, and start immediately — no student registration required.
- **Pre-loaded RH124 Test**: All 30 original **Red Hat System Administration I (RH124 — Book 1)** questions and answers are preserved and published out of the box.
- **Teacher Studio (ID/Password Protected)**:
  - **One-by-One Question Composer (All 3 Question Types)**:
    - **Single Choice (MCQ)**: 4 options (`A–D`), 1 correct option, auto-graded.
    - **Multiple Answers**: 4 options (`A–D`), multiple correct checkboxes, auto-graded.
    - **Written / Subjective**: Students type commands or text answers; teacher mentions the expected/model answer right below when creating the question and checks/marks submissions manually.
  - **Smart Paste Auto-Detector**: Paste raw MCQs in any common format (`1. ... A) ... Answer: B`, `Answer: A, C`, `Q1.`, `(A) ...`, `*` markers, bolded answers, horizontal options, bottom Answer Key, or JSON) — automatically parses questions, options `A–D`, command monospace formatting, and single/multi answers for 1-click import.
  - **Manual Checking & Grading**: Review written answers side-by-side with the teacher's expected answer, award marks (`0` to max marks), add remarks, and finalize scores.
  - **Multi-Test Paper Designer**: Create future Draft or Published Red Hat exams (`RH124 Book 2`, `RH134`, `RHCSA Mock`), configure time limits, marks per question, shuffling, duplicate papers, reorder questions, or export JSON.
  - **Student Submissions & CSV Export**: Inspect every student's attempt, view full graded answer sheets, and export results as CSV.
- **Cloudflare Workers + D1 Ready**: Runs with Cloudflare Workers Static Assets + D1 SQLite database in production, and includes a zero-dependency Node.js local SQLite server (`npm run dev`) for immediate testing.

## Default Teacher Credentials
- **Teacher ID**: `teacher`
- **Password**: `RedHat@124`

> Change this in **Teacher Studio → Account & Cloudflare** or via Cloudflare Worker Secrets (`TEACHER_PASSWORD`, `AUTH_SECRET`).

## Run Locally Right Now (Zero Extra Installs)
Requires Node.js 22+:
```bash
npm run dev
```
Then open `http://localhost:8787`. (For Cloudflare Wrangler local simulation after `npm install`, use `npm run cf:dev`.)

## Deploy to Cloudflare (Workers + D1)
1. Install Wrangler CLI devDependency (if deploying from this machine):
   ```bash
   npm install
   npx wrangler login
   ```
2. Create a Cloudflare D1 database and paste its `database_id` into `wrangler.jsonc`:
   ```bash
   npx wrangler d1 create redhat-cbt-db
   ```
3. Apply the schema and RH124 Book 1 seed to remote D1:
   ```bash
   npm run db:migrate:remote
   ```
4. Set production secrets (recommended before sharing publicly):
   ```bash
   npx wrangler secret put TEACHER_PASSWORD
   npx wrangler secret put AUTH_SECRET
   ```
5. Deploy to Cloudflare:
   ```bash
   npm run deploy
   ```

## Run Automated Tests
```bash
npm test
```
