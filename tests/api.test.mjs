import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/worker.js";
import { createD1Adapter, createLocalEnv } from "../local-server.mjs";
import { DEFAULT_RH124_TEST, DEFAULT_RH124_QUESTIONS } from "../src/rh124-data.js";
import "../public/js/rh124-seed.js";

async function req(env, path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const request = new Request(`http://localhost:8787${path}`, {
    method: options.method || "GET",
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  const res = await worker.fetch(request, env);
  const json = await res.json().catch(() => null);
  return { status: res.status, headers: res.headers, json };
}

test("seed parity: 30 exact RH124 questions match across Worker seed, browser seed, and offline digest", () => {
  assert.equal(DEFAULT_RH124_QUESTIONS.length, 30);
  assert.equal(globalThis.REDHAT_SEED_DATA.questions.length, 30);
  assert.deepEqual(globalThis.REDHAT_SEED_DATA.test, DEFAULT_RH124_TEST);
  assert.deepEqual(globalThis.REDHAT_SEED_DATA.questions, DEFAULT_RH124_QUESTIONS);

  // Verify offline SHA-256 digest in api-client.js matches "teacher:RedHat@124"
  const apiClientSrc = fs.readFileSync("public/js/api-client.js", "utf8");
  const m = apiClientSrc.match(/DEFAULT_CREDENTIAL_DIGEST\s*=\s*"([a-f0-9]+)"/);
  assert.ok(m, "DEFAULT_CREDENTIAL_DIGEST should exist");
  const expectedDigest = crypto.createHash("sha256").update("teacher:RedHat@124").digest("hex");
  assert.equal(m[1], expectedDigest);
});

test("student direct login flow: lists published RH124 paper, hides answers before submit, grades accurately", async () => {
  const { env, sqliteDb } = createLocalEnv({ dbPath: ":memory:" });
  try {
    const health = await req(env, "/api/health");
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);

    const list = await req(env, "/api/tests");
    assert.equal(list.status, 200);
    assert.equal(list.json.tests.length, 1);
    assert.equal(list.json.tests[0].id, "rh124-book-1");
    assert.equal(list.json.tests[0].question_count, 30);

    const take = await req(env, "/api/tests/rh124-book-1/take");
    assert.equal(take.status, 200);
    assert.equal(take.json.questions.length, 30);
    // Crucial security assertion: correct_option MUST NOT be exposed to students before submit!
    for (const q of take.json.questions) {
      assert.equal(q.correct_option, undefined);
      assert.equal(q.correct, undefined);
    }

    // Submit answers: Q1 correct (B), Q2 wrong (A instead of C), rest unanswered
    const answers = {
      [take.json.questions[0].id]: "B",
      [take.json.questions[1].id]: "A"
    };
    const sub = await req(env, "/api/tests/rh124-book-1/submit", {
      method: "POST",
      body: {
        studentName: "Rohan Sharma",
        studentIdentifier: "RH124-BATCH-01",
        testDate: "2026-12-11",
        elapsedSeconds: 95,
        answers
      }
    });

    assert.equal(sub.status, 200);
    assert.equal(sub.json.correctCount, 1);
    assert.equal(sub.json.incorrectCount, 1);
    assert.equal(sub.json.unansweredCount, 28);
    assert.equal(sub.json.score, 1);
    assert.equal(sub.json.totalMarks, 30);
    assert.equal(sub.json.review.length, 30);
    assert.equal(sub.json.review[0].correctOption, "B");
  } finally {
    sqliteDb.close();
  }
});

test("teacher auth, paper design, bulk import, edit, reorder, and student results review", async () => {
  const { env, sqliteDb } = createLocalEnv({ dbPath: ":memory:" });
  try {
    // Unauthenticated admin access blocked
    const unauth = await req(env, "/api/admin/tests");
    assert.equal(unauth.status, 401);

    // Wrong password rejected
    const badLogin = await req(env, "/api/auth/login", {
      method: "POST",
      body: { teacherId: "teacher", password: "wrong-password" }
    });
    assert.equal(badLogin.status, 401);

    // Valid teacher login
    const login = await req(env, "/api/auth/login", {
      method: "POST",
      body: { teacherId: "teacher", password: "RedHat@124" }
    });
    assert.equal(login.status, 200);
    assert.equal(login.json.authenticated, true);
    assert.ok(login.json.token);

    const authHeaders = { Authorization: `Bearer ${login.json.token}` };

    // Create future RH134 test paper
    const createdTest = await req(env, "/api/admin/tests", {
      method: "POST",
      headers: authHeaders,
      body: {
        title: "Red Hat System Administration II (RH134 — Mock 1)",
        subtitle: "SELinux, Stratis, Firewalld & Automation",
        track: "RH134",
        marks_per_question: 2,
        duration_minutes: 30,
        status: "published",
        show_answers_immediately: false
      }
    });
    assert.equal(createdTest.status, 201);
    const newTestId = createdTest.json.test.id;

    // Bulk import 2 questions
    const bulk = await req(env, `/api/admin/tests/${newTestId}/questions/bulk`, {
      method: "POST",
      headers: authHeaders,
      body: {
        questions: [
          {
            question_text: "Which command reloads firewalld permanently?",
            option_a: "firewall-cmd --reload",
            option_b: "iptables -F",
            option_c: "nmcli reload",
            option_d: "ufw reload",
            correct_option: "A",
            is_command_options: true,
            topic: "Firewalld"
          },
          {
            question_text: "Which command sets SELinux permissive mode immediately?",
            option_a: "setenforce 1",
            option_b: "setenforce 0",
            option_c: "sestatus -p",
            option_d: "restorecon -R /",
            correct_option: "B",
            is_command_options: true,
            topic: "SELinux"
          }
        ]
      }
    });
    assert.equal(bulk.status, 201);
    assert.equal(bulk.json.questions.length, 2);

    // Add 1 manual question
    const added = await req(env, `/api/admin/tests/${newTestId}/questions`, {
      method: "POST",
      headers: authHeaders,
      body: {
        question_text: "Which tool manages Stratis pools?",
        option_a: "lvm",
        option_b: "stratis",
        option_c: "btrfs",
        option_d: "parted",
        correct_option: "B",
        is_command_options: true
      }
    });
    assert.equal(added.status, 201);

    // Student takes the new RH134 test
    const publicList = await req(env, "/api/tests");
    assert.equal(publicList.json.tests.length, 2);

    const takeNew = await req(env, `/api/tests/${newTestId}/take`);
    assert.equal(takeNew.json.questions.length, 3);

    const subNew = await req(env, `/api/tests/${newTestId}/submit`, {
      method: "POST",
      body: {
        studentName: "Priya Verma",
        studentIdentifier: "RH134-09",
        testDate: "2026-12-11",
        elapsedSeconds: 120,
        answers: {
          [takeNew.json.questions[0].id]: "A",
          [takeNew.json.questions[1].id]: "B",
          [takeNew.json.questions[2].id]: "B"
        }
      }
    });
    assert.equal(subNew.status, 200);
    assert.equal(subNew.json.score, 6);
    assert.equal(subNew.json.totalMarks, 6);
    assert.equal(subNew.json.percentage, 100);
    // show_answers_immediately was false, so review is held
    assert.equal(subNew.json.review, null);

    // Teacher inspects attempts & detailed review sheet
    const attemptsRes = await req(env, `/api/admin/attempts?testId=${newTestId}`, { headers: authHeaders });
    assert.equal(attemptsRes.status, 200);
    assert.equal(attemptsRes.json.attempts.length, 1);
    const aid = attemptsRes.json.attempts[0].id;

    const attemptDetail = await req(env, `/api/admin/attempts/${aid}`, { headers: authHeaders });
    assert.equal(attemptDetail.status, 200);
    assert.equal(attemptDetail.json.review.length, 3);

    // Teacher changes password and logs in with new password
    const pwRes = await req(env, "/api/admin/password", {
      method: "POST",
      headers: authHeaders,
      body: { currentPassword: "RedHat@124", newPassword: "NewRedHatPassword!99" }
    });
    assert.equal(pwRes.status, 200);

    const oldLoginAfterChange = await req(env, "/api/auth/login", {
      method: "POST",
      body: { teacherId: "teacher", password: "RedHat@124" }
    });
    assert.equal(oldLoginAfterChange.status, 401);

    const newLogin = await req(env, "/api/auth/login", {
      method: "POST",
      body: { teacherId: "teacher", password: "NewRedHatPassword!99" }
    });
    assert.equal(newLogin.status, 200);
    assert.equal(newLogin.json.usingDefaultPassword, false);
  } finally {
    sqliteDb.close();
  }
});

test("supports single_choice, multi_select, and written questions with teacher manual checking", async () => {
  const { env, sqliteDb } = createLocalEnv({ dbPath: ":memory:" });
  try {
    const login = await req(env, "/api/auth/login", {
      method: "POST",
      body: { teacherId: "teacher", password: "RedHat@124" }
    });
    const authHeaders = { Authorization: `Bearer ${login.json.token}` };

    const createdTest = await req(env, "/api/admin/tests", {
      method: "POST",
      headers: authHeaders,
      body: {
        title: "RHCSA Mixed Assessment (Objective + Written)",
        track: "EX200",
        marks_per_question: 1,
        status: "published",
        show_answers_immediately: true
      }
    });
    assert.equal(createdTest.status, 201);
    const tid = createdTest.json.test.id;

    // 1. Single Choice (1 mark)
    const q1 = await req(env, `/api/admin/tests/${tid}/questions`, {
      method: "POST",
      headers: authHeaders,
      body: {
        question_type: "single_choice",
        question_text: "Which command checks SELinux mode?",
        option_a: "getenforce",
        option_b: "setenforce",
        option_c: "ls -a",
        option_d: "chmod",
        correct_option: "A",
        correct_options: ["A"],
        marks: 1
      }
    });
    assert.equal(q1.status, 201);

    // 2. Multiple Answers (2 marks)
    const q2 = await req(env, `/api/admin/tests/${tid}/questions`, {
      method: "POST",
      headers: authHeaders,
      body: {
        question_type: "multi_select",
        question_text: "Which TWO commands show disk usage?",
        option_a: "df -h",
        option_b: "free -m",
        option_c: "du -sh /var",
        option_d: "uptime",
        correct_options: ["A", "C"],
        marks: 2
      }
    });
    assert.equal(q2.status, 201);
    assert.deepEqual(q2.json.question.correct_options, ["A", "C"]);

    // 3. Written Question (5 marks) with Model Answer
    const q3 = await req(env, `/api/admin/tests/${tid}/questions`, {
      method: "POST",
      headers: authHeaders,
      body: {
        question_type: "written",
        question_text: "Write the firewalld command to allow HTTP permanently and reload.",
        model_answer: "firewall-cmd --permanent --add-service=http && firewall-cmd --reload",
        marks: 5
      }
    });
    assert.equal(q3.status, 201);
    assert.equal(q3.json.question.question_type, "written");
    assert.equal(q3.json.question.marks, 5);

    // Verify public test summary shows total_marks = 8 and written_count = 1
    const pubList = await req(env, "/api/tests");
    const mixedMeta = pubList.json.tests.find((t) => t.id === tid);
    assert.equal(mixedMeta.total_marks, 8);
    assert.equal(mixedMeta.written_count, 1);
    assert.equal(mixedMeta.multi_count, 1);

    // Student fetches test — ensure answers & model_answer are NOT leaked
    const take = await req(env, `/api/tests/${tid}/take`);
    assert.equal(take.status, 200);
    assert.equal(take.json.questions.length, 3);
    for (const q of take.json.questions) {
      assert.equal(q.model_answer, undefined);
      assert.equal(q.correct_options, undefined);
    }
    assert.equal(take.json.questions[2].questionType, "written");
    assert.equal(take.json.questions[2].options.length, 0);

    // Student submits: Q1 correct (1 mark), Q2 correct ["A","C"] (2 marks), Q3 written
    const submit = await req(env, `/api/tests/${tid}/submit`, {
      method: "POST",
      body: {
        studentName: "Amit Kumar",
        studentIdentifier: "EX200-12",
        testDate: "2026-12-11",
        elapsedSeconds: 180,
        answers: {
          [q1.json.question.id]: "A",
          [q2.json.question.id]: ["A", "C"]
        },
        writtenAnswers: {
          [q3.json.question.id]: "firewall-cmd --add-service=http --permanent\nfirewall-cmd --reload"
        }
      }
    });
    assert.equal(submit.status, 200);
    assert.equal(submit.json.autoScore, 3);
    assert.equal(submit.json.score, 3);
    assert.equal(submit.json.totalMarks, 8);
    assert.equal(submit.json.gradingStatus, "pending_review");
    assert.equal(submit.json.pendingWrittenCount, 1);

    const aid = submit.json.attemptId;

    // Out-of-bounds manual marks rejected
    const badGrade = await req(env, `/api/admin/attempts/${aid}/grade`, {
      method: "POST",
      headers: authHeaders,
      body: {
        grades: {
          [q3.json.question.id]: { awardedMarks: 10, feedback: "Too high" }
        }
      }
    });
    assert.equal(badGrade.status, 400);

    // Teacher marks written question (4.5 / 5)
    const graded = await req(env, `/api/admin/attempts/${aid}/grade`, {
      method: "POST",
      headers: authHeaders,
      body: {
        grades: {
          [q3.json.question.id]: { awardedMarks: 4.5, feedback: "Great answer!" }
        }
      }
    });
    assert.equal(graded.status, 200);
    assert.equal(graded.json.attempt.score, 7.5);
    assert.equal(graded.json.attempt.manual_score, 4.5);
    assert.equal(graded.json.attempt.grading_status, "graded");
    assert.equal(graded.json.attempt.pending_written_count, 0);
    assert.equal(graded.json.attempt.percentage, 94);

    // Student checks receipt later and sees finalized marks + remark
    const receipt = await req(env, `/api/attempts/${aid}`);
    assert.equal(receipt.status, 200);
    assert.equal(receipt.json.score, 7.5);
    assert.equal(receipt.json.gradingStatus, "graded");
    assert.equal(receipt.json.review[2].teacherFeedback, "Great answer!");
  } finally {
    sqliteDb.close();
  }
});

test("sequential SQL migrations 0001 -> 0002 -> 0003 upgrade cleanly and preserve existing RH124 questions", async () => {
  const sqliteDb = new DatabaseSync(":memory:");
  try {
    sqliteDb.exec(fs.readFileSync("migrations/0001_init.sql", "utf8"));
    sqliteDb.exec(fs.readFileSync("migrations/0002_seed_rh124.sql", "utf8"));
    sqliteDb.exec(fs.readFileSync("migrations/0003_question_types_and_grading.sql", "utf8"));

    const env = { DB: createD1Adapter(sqliteDb), TEACHER_ID: "teacher", __LOCAL_SQLITE: true };
    const list = await req(env, "/api/tests");
    assert.equal(list.status, 200);
    assert.equal(list.json.tests[0].question_count, 30);
    assert.equal(list.json.tests[0].total_marks, 30);
  } finally {
    sqliteDb.close();
  }
});
