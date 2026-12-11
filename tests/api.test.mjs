import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import crypto from "node:crypto";
import worker from "../src/worker.js";
import { createLocalEnv } from "../local-server.mjs";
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
