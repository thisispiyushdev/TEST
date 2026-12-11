import { DEFAULT_RH124_TEST, DEFAULT_RH124_QUESTIONS } from "./rh124-data.js";

const VALID_TRACKS = new Set(["RH124", "RH134", "EX200", "RH294", "RHEL"]);
const VALID_STATUSES = new Set(["draft", "published", "archived"]);
const VALID_OPTIONS = new Set(["A", "B", "C", "D"]);

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS tests (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    subtitle TEXT NOT NULL DEFAULT '',
    track TEXT NOT NULL DEFAULT 'RH124',
    description TEXT NOT NULL DEFAULT '',
    marks_per_question INTEGER NOT NULL DEFAULT 1,
    duration_minutes INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('draft', 'published', 'archived')),
    is_featured INTEGER NOT NULL DEFAULT 0,
    show_answers_immediately INTEGER NOT NULL DEFAULT 1,
    shuffle_questions INTEGER NOT NULL DEFAULT 0,
    shuffle_options INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS questions (
    id TEXT PRIMARY KEY,
    test_id TEXT NOT NULL REFERENCES tests(id) ON DELETE CASCADE,
    sort_order INTEGER NOT NULL,
    question_text TEXT NOT NULL,
    option_a TEXT NOT NULL,
    option_b TEXT NOT NULL,
    option_c TEXT NOT NULL,
    option_d TEXT NOT NULL,
    correct_option TEXT NOT NULL CHECK (correct_option IN ('A', 'B', 'C', 'D')),
    is_command_options INTEGER NOT NULL DEFAULT 0,
    topic TEXT NOT NULL DEFAULT '',
    explanation TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_questions_test_order ON questions(test_id, sort_order)`,
  `CREATE TABLE IF NOT EXISTS attempts (
    id TEXT PRIMARY KEY,
    test_id TEXT NOT NULL REFERENCES tests(id) ON DELETE CASCADE,
    test_title TEXT NOT NULL,
    student_name TEXT NOT NULL,
    student_identifier TEXT NOT NULL DEFAULT '',
    test_date TEXT NOT NULL,
    total_questions INTEGER NOT NULL,
    marks_per_question INTEGER NOT NULL DEFAULT 1,
    correct_count INTEGER NOT NULL,
    incorrect_count INTEGER NOT NULL,
    unanswered_count INTEGER NOT NULL,
    score INTEGER NOT NULL,
    total_marks INTEGER NOT NULL,
    percentage INTEGER NOT NULL,
    elapsed_seconds INTEGER NOT NULL,
    answers_json TEXT NOT NULL,
    review_snapshot_json TEXT NOT NULL,
    submitted_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_attempts_test_submitted ON attempts(test_id, submitted_at DESC)`,
  `CREATE TABLE IF NOT EXISTS teacher_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`
];

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders
    }
  });
}

function errorJson(message, status = 400, details = undefined) {
  return json(details ? { error: message, details } : { error: message }, status);
}

function randomId(prefix = "id") {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${prefix}-${hex}`;
}

function slugify(input) {
  return String(input || "redhat-test")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "redhat-test";
}

function toBase64Url(bytes) {
  let binary = "";
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i++) {
    binary += String.fromCharCode(arr[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(str) {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((str.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function timingSafeEqualStr(a, b) {
  const enc = new TextEncoder();
  const ab = enc.encode(String(a || ""));
  const bb = enc.encode(String(b || ""));
  const len = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < len; i++) {
    diff |= (ab[i] || 0) ^ (bb[i] || 0);
  }
  return diff === 0;
}

async function hashPasswordPBKDF2(password, saltHex) {
  const enc = new TextEncoder();
  const saltBytes = saltHex
    ? Uint8Array.from(saltHex.match(/.{2}/g).map((h) => parseInt(h, 16)))
    : crypto.getRandomValues(new Uint8Array(16));
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    enc.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: saltBytes, iterations: 100000, hash: "SHA-256" },
    keyMaterial,
    256
  );
  const hashHex = Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, "0")).join("");
  const finalSaltHex = Array.from(saltBytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `pbkdf2$${finalSaltHex}$${hashHex}`;
}

async function verifyPasswordPBKDF2(password, stored) {
  const parts = String(stored || "").split("$");
  if (parts.length !== 3 || parts[0] !== "pbkdf2") return false;
  const derived = await hashPasswordPBKDF2(password, parts[1]);
  return timingSafeEqualStr(derived, stored);
}

async function getSigningSecret(env) {
  if (env.AUTH_SECRET && String(env.AUTH_SECRET).trim().length >= 16) {
    return String(env.AUTH_SECRET).trim();
  }
  const row = await env.DB.prepare("SELECT value FROM teacher_settings WHERE key = ?").bind("auth_secret").first();
  if (row && row.value) return row.value;

  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const generated = toBase64Url(bytes);
  const now = new Date().toISOString();
  await env.DB.prepare("INSERT OR IGNORE INTO teacher_settings (key, value, updated_at) VALUES (?, ?, ?)")
    .bind("auth_secret", generated, now)
    .run();
  const reread = await env.DB.prepare("SELECT value FROM teacher_settings WHERE key = ?").bind("auth_secret").first();
  return reread ? reread.value : generated;
}

async function signToken(payload, secret) {
  const enc = new TextEncoder();
  const body = toBase64Url(enc.encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(body));
  return `${body}.${toBase64Url(sig)}`;
}

async function verifyToken(token, secret) {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, sigB64] = parts;
  const enc = new TextEncoder();
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      enc.encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"]
    );
    const sigBytes = fromBase64Url(sigB64);
    const ok = await crypto.subtle.verify("HMAC", key, sigBytes, enc.encode(body));
    if (!ok) return null;
    const payload = JSON.parse(new TextDecoder().decode(fromBase64Url(body)));
    if (!payload || !payload.exp || Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

function parseCookies(cookieHeader) {
  const map = {};
  if (!cookieHeader) return map;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    map[k] = decodeURIComponent(v);
  }
  return map;
}

async function getTeacherSession(request, env) {
  const authHeader = request.headers.get("Authorization") || "";
  let token = "";
  if (authHeader.startsWith("Bearer ")) {
    token = authHeader.slice(7).trim();
  } else {
    const cookies = parseCookies(request.headers.get("Cookie"));
    token = cookies.rh_teacher_session || "";
  }
  if (!token) return null;
  const secret = await getSigningSecret(env);
  return verifyToken(token, secret);
}

async function verifyTeacherPassword(password, env) {
  const storedRow = await env.DB.prepare("SELECT value FROM teacher_settings WHERE key = ?")
    .bind("teacher_password_hash")
    .first();
  if (storedRow && storedRow.value) {
    const ok = await verifyPasswordPBKDF2(password, storedRow.value);
    return { ok, usingDefaultPassword: false };
  }
  const configured = env.TEACHER_PASSWORD ? String(env.TEACHER_PASSWORD) : "RedHat@124";
  const ok = timingSafeEqualStr(password, configured);
  return { ok, usingDefaultPassword: !env.TEACHER_PASSWORD };
}

async function isUsingDefaultPassword(env) {
  if (env.TEACHER_PASSWORD) return false;
  const storedRow = await env.DB.prepare("SELECT value FROM teacher_settings WHERE key = ?")
    .bind("teacher_password_hash")
    .first();
  return !storedRow;
}

// Idempotent DB schema bootstrap + RH124 Book 1 auto-seed
async function ensureInitialized(env) {
  if (!env.DB) {
    throw new Error("D1 database binding 'DB' is missing in wrangler configuration.");
  }
  await env.DB.batch(SCHEMA_STATEMENTS.map((sql) => env.DB.prepare(sql)));

  // Only auto-seed if database has zero tests AND wasn't explicitly seeded before
  const initRow = await env.DB.prepare("SELECT value FROM teacher_settings WHERE key = ?")
    .bind("rh124_seeded")
    .first();
  if (initRow) return;

  const existing = await env.DB.prepare("SELECT COUNT(*) AS cnt FROM tests").first();
  const now = new Date().toISOString();

  if (!existing || Number(existing.cnt) === 0) {
    const t = DEFAULT_RH124_TEST;
    const stmts = [
      env.DB.prepare(
        `INSERT OR IGNORE INTO tests
         (id, title, subtitle, track, description, marks_per_question, duration_minutes, status, is_featured, show_answers_immediately, shuffle_questions, shuffle_options, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        t.id,
        t.title,
        t.subtitle,
        t.track,
        t.description,
        t.marks_per_question,
        t.duration_minutes,
        t.status,
        t.is_featured,
        t.show_answers_immediately,
        t.shuffle_questions,
        t.shuffle_options,
        now,
        now
      )
    ];

    for (const q of DEFAULT_RH124_QUESTIONS) {
      stmts.push(
        env.DB.prepare(
          `INSERT OR IGNORE INTO questions
           (id, test_id, sort_order, question_text, option_a, option_b, option_c, option_d, correct_option, is_command_options, topic, explanation, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          q.id,
          t.id,
          q.sort_order,
          q.question_text,
          q.option_a,
          q.option_b,
          q.option_c,
          q.option_d,
          q.correct_option,
          q.is_command_options,
          q.topic || "",
          q.explanation || "",
          now
        )
      );
    }
    stmts.push(
      env.DB.prepare("INSERT OR IGNORE INTO teacher_settings (key, value, updated_at) VALUES (?, ?, ?)")
        .bind("rh124_seeded", "1", now)
    );
    await env.DB.batch(stmts);
  } else {
    await env.DB.prepare("INSERT OR IGNORE INTO teacher_settings (key, value, updated_at) VALUES (?, ?, ?)")
      .bind("rh124_seeded", "1", now)
      .run();
  }
}

async function readJsonBody(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function sanitizeQuestionInput(q) {
  const questionText = String(q.question_text || q.question || "").trim();
  const optA = String(q.option_a ?? q.options?.A ?? "").trim();
  const optB = String(q.option_b ?? q.options?.B ?? "").trim();
  const optC = String(q.option_c ?? q.options?.C ?? "").trim();
  const optD = String(q.option_d ?? q.options?.D ?? "").trim();
  const correct = String(q.correct_option ?? q.correct ?? "").trim().toUpperCase();
  const isCmd = q.is_command_options ?? q.isCommandOptions ? 1 : 0;
  const topic = String(q.topic || "").trim().slice(0, 80);
  const explanation = String(q.explanation || "").trim().slice(0, 1500);

  if (!questionText) return { error: "Question text is required." };
  if (!optA || !optB || !optC || !optD) return { error: "All four options (A, B, C, D) are required." };
  if (!VALID_OPTIONS.has(correct)) return { error: "Correct option must be A, B, C, or D." };

  return {
    data: {
      question_text: questionText,
      option_a: optA,
      option_b: optB,
      option_c: optC,
      option_d: optD,
      correct_option: correct,
      is_command_options: isCmd,
      topic,
      explanation
    }
  };
}

function sanitizeTestInput(body, partial = false) {
  const out = {};
  if (!partial || body.title !== undefined) {
    const title = String(body.title || "").trim();
    if (!title) return { error: "Test title is required." };
    out.title = title.slice(0, 160);
  }
  if (!partial || body.subtitle !== undefined) {
    out.subtitle = String(body.subtitle || "").trim().slice(0, 200);
  }
  if (!partial || body.track !== undefined) {
    const track = String(body.track || "RH124").trim().toUpperCase();
    out.track = VALID_TRACKS.has(track) ? track : "RHEL";
  }
  if (!partial || body.description !== undefined) {
    out.description = String(body.description || "").trim().slice(0, 1000);
  }
  if (!partial || body.marks_per_question !== undefined) {
    const m = Number(body.marks_per_question ?? 1);
    if (!Number.isInteger(m) || m < 1 || m > 20) return { error: "Marks per question must be between 1 and 20." };
    out.marks_per_question = m;
  }
  if (!partial || body.duration_minutes !== undefined) {
    const d = Number(body.duration_minutes ?? 0);
    if (!Number.isInteger(d) || d < 0 || d > 360) return { error: "Duration must be between 0 and 360 minutes." };
    out.duration_minutes = d;
  }
  if (!partial || body.status !== undefined) {
    const status = String(body.status || "published").trim().toLowerCase();
    if (!VALID_STATUSES.has(status)) return { error: "Status must be draft, published, or archived." };
    out.status = status;
  }
  if (!partial || body.is_featured !== undefined) {
    out.is_featured = body.is_featured ? 1 : 0;
  }
  if (!partial || body.show_answers_immediately !== undefined) {
    out.show_answers_immediately = body.show_answers_immediately === undefined ? 1 : body.show_answers_immediately ? 1 : 0;
  }
  if (!partial || body.shuffle_questions !== undefined) {
    out.shuffle_questions = body.shuffle_questions ? 1 : 0;
  }
  if (!partial || body.shuffle_options !== undefined) {
    out.shuffle_options = body.shuffle_options ? 1 : 0;
  }
  return { data: out };
}

function shuffleArray(items) {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

async function renumberQuestions(db, testId) {
  const { results } = await db
    .prepare("SELECT id FROM questions WHERE test_id = ? ORDER BY sort_order ASC, created_at ASC")
    .bind(testId)
    .all();
  if (!results || results.length === 0) return;
  const stmts = results.map((row, idx) =>
    db.prepare("UPDATE questions SET sort_order = ? WHERE id = ?").bind(idx + 1, row.id)
  );
  await db.batch(stmts);
}

async function handleApi(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  if (path === "/api/health" && method === "GET") {
    await ensureInitialized(env);
    return json({
      ok: true,
      mode: env.__LOCAL_SQLITE ? "local-sqlite" : "cloudflare-d1",
      portalTitle: env.PORTAL_TITLE || "Red Hat CBT Assessment Portal"
    });
  }

  await ensureInitialized(env);

  // =========================================================
  // AUTH ROUTES
  // =========================================================
  if (path === "/api/auth/login" && method === "POST") {
    const body = await readJsonBody(request);
    if (!body) return errorJson("Invalid JSON body.");

    const expectedId = String(env.TEACHER_ID || "teacher").trim();
    const providedId = String(body.teacherId || "").trim();
    const providedPw = String(body.password || "");

    if (!providedId || !providedPw) {
      return errorJson("Teacher ID and password are required.", 400);
    }

    const idMatch = timingSafeEqualStr(providedId.toLowerCase(), expectedId.toLowerCase());
    const pwResult = await verifyTeacherPassword(providedPw, env);

    if (!idMatch || !pwResult.ok) {
      return errorJson("Invalid Teacher ID or Password.", 401);
    }

    const secret = await getSigningSecret(env);
    const expiresAt = Date.now() + 7 * 24 * 60 * 60 * 1000;
    const token = await signToken({ sub: expectedId, role: "teacher", exp: expiresAt }, secret);
    const secureAttr = url.protocol === "https:" ? "; Secure" : "";
    const cookie = `rh_teacher_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${7 * 24 * 3600}${secureAttr}`;

    return json(
      {
        authenticated: true,
        teacherId: expectedId,
        token,
        expiresAt,
        usingDefaultPassword: pwResult.usingDefaultPassword
      },
      200,
      { "Set-Cookie": cookie }
    );
  }

  if (path === "/api/auth/logout" && method === "POST") {
    const secureAttr = url.protocol === "https:" ? "; Secure" : "";
    return json(
      { ok: true },
      200,
      { "Set-Cookie": `rh_teacher_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secureAttr}` }
    );
  }

  if (path === "/api/auth/me" && method === "GET") {
    const session = await getTeacherSession(request, env);
    if (!session) {
      return json({ authenticated: false });
    }
    const usingDefault = await isUsingDefaultPassword(env);
    return json({
      authenticated: true,
      teacherId: session.sub,
      expiresAt: session.exp,
      usingDefaultPassword: usingDefault
    });
  }

  // =========================================================
  // STUDENT PUBLIC TEST ROUTES
  // =========================================================
  if (path === "/api/tests" && method === "GET") {
    const { results } = await env.DB.prepare(
      `SELECT t.id, t.title, t.subtitle, t.track, t.description, t.marks_per_question,
              t.duration_minutes, t.status, t.is_featured, t.show_answers_immediately,
              t.shuffle_questions, t.shuffle_options, t.created_at, t.updated_at,
              COUNT(q.id) AS question_count
       FROM tests t
       LEFT JOIN questions q ON q.test_id = t.id
       WHERE t.status = 'published'
       GROUP BY t.id
       HAVING question_count > 0
       ORDER BY t.is_featured DESC, t.created_at DESC`
    ).all();

    return json({ tests: results || [] });
  }

  const takeMatch = path.match(/^\/api\/tests\/([^/]+)\/take$/);
  if (takeMatch && method === "GET") {
    const testId = decodeURIComponent(takeMatch[1]);
    const test = await env.DB.prepare(
      `SELECT id, title, subtitle, track, description, marks_per_question, duration_minutes,
              status, is_featured, show_answers_immediately, shuffle_questions, shuffle_options
       FROM tests WHERE id = ? AND status = 'published'`
    )
      .bind(testId)
      .first();

    if (!test) return errorJson("Test paper not found or not published.", 404);

    const { results } = await env.DB.prepare(
      `SELECT id, sort_order, question_text, option_a, option_b, option_c, option_d, is_command_options, topic
       FROM questions WHERE test_id = ? ORDER BY sort_order ASC`
    )
      .bind(testId)
      .all();

    if (!results || results.length === 0) {
      return errorJson("This test paper currently has no questions.", 400);
    }

    let ordered = results;
    if (test.shuffle_questions) {
      ordered = shuffleArray(results);
    }

    const questions = ordered.map((q, idx) => {
      const optionEntries = [
        { origKey: "A", text: q.option_a },
        { origKey: "B", text: q.option_b },
        { origKey: "C", text: q.option_c },
        { origKey: "D", text: q.option_d }
      ];
      const finalOptions = test.shuffle_options ? shuffleArray(optionEntries) : optionEntries;

      return {
        id: q.id,
        displayNumber: idx + 1,
        sortOrder: q.sort_order,
        question: q.question_text,
        isCommandOptions: Boolean(q.is_command_options),
        topic: q.topic || "",
        options: finalOptions.map((item, optIdx) => ({
          displayKey: ["A", "B", "C", "D"][optIdx],
          valueKey: item.origKey,
          text: item.text
        }))
      };
    });

    return json({ test, questions });
  }

  const submitMatch = path.match(/^\/api\/tests\/([^/]+)\/submit$/);
  if (submitMatch && method === "POST") {
    const testId = decodeURIComponent(submitMatch[1]);
    const body = await readJsonBody(request);
    if (!body) return errorJson("Invalid JSON body.");

    const studentName = String(body.studentName || "").trim();
    if (!studentName) return errorJson("Student name is required.");
    const studentIdentifier = String(body.studentIdentifier || "").trim().slice(0, 80);
    const testDate = String(body.testDate || new Date().toISOString().slice(0, 10)).slice(0, 20);
    const elapsedSeconds = Math.max(0, Math.round(Number(body.elapsedSeconds || 0)));
    const rawAnswers = body.answers && typeof body.answers === "object" ? body.answers : {};
    const questionOrder = Array.isArray(body.questionOrder) ? body.questionOrder : null;

    const test = await env.DB.prepare("SELECT * FROM tests WHERE id = ? AND status = 'published'")
      .bind(testId)
      .first();
    if (!test) return errorJson("Test paper not found or not published.", 404);

    const { results: dbQuestions } = await env.DB.prepare(
      `SELECT id, sort_order, question_text, option_a, option_b, option_c, option_d,
              correct_option, is_command_options, topic, explanation
       FROM questions WHERE test_id = ? ORDER BY sort_order ASC`
    )
      .bind(testId)
      .all();

    if (!dbQuestions || dbQuestions.length === 0) {
      return errorJson("Test has no questions to grade.", 400);
    }

    // Preserve student's display order if shuffled, else canonical sort_order
    const qMap = new Map(dbQuestions.map((q) => [q.id, q]));
    let orderedQuestions = dbQuestions;
    if (questionOrder && questionOrder.length === dbQuestions.length) {
      const mapped = questionOrder.map((qid) => qMap.get(qid)).filter(Boolean);
      if (mapped.length === dbQuestions.length) {
        orderedQuestions = mapped;
      }
    }

    let correctCount = 0;
    let incorrectCount = 0;
    let unansweredCount = 0;
    const cleanAnswers = {};

    const reviewItems = orderedQuestions.map((q, idx) => {
      const ans = rawAnswers[q.id] ? String(rawAnswers[q.id]).toUpperCase() : "";
      const validAns = VALID_OPTIONS.has(ans) ? ans : null;
      if (validAns) cleanAnswers[q.id] = validAns;

      let status = "unanswered";
      if (!validAns) {
        unansweredCount++;
      } else if (validAns === q.correct_option) {
        correctCount++;
        status = "correct";
      } else {
        incorrectCount++;
        status = "incorrect";
      }

      return {
        id: q.id,
        displayNumber: idx + 1,
        question: q.question_text,
        options: {
          A: q.option_a,
          B: q.option_b,
          C: q.option_c,
          D: q.option_d
        },
        userAnswer: validAns,
        correctOption: q.correct_option,
        status,
        isCommandOptions: Boolean(q.is_command_options),
        topic: q.topic || "",
        explanation: q.explanation || ""
      };
    });

    const totalQuestions = orderedQuestions.length;
    const marksPerQuestion = Number(test.marks_per_question || 1);
    const score = correctCount * marksPerQuestion;
    const totalMarks = totalQuestions * marksPerQuestion;
    const percentage = totalMarks > 0 ? Math.round((score / totalMarks) * 100) : 0;
    const attemptId = randomId("att");
    const submittedAt = new Date().toISOString();

    await env.DB.prepare(
      `INSERT INTO attempts
       (id, test_id, test_title, student_name, student_identifier, test_date, total_questions, marks_per_question,
        correct_count, incorrect_count, unanswered_count, score, total_marks, percentage, elapsed_seconds,
        answers_json, review_snapshot_json, submitted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        attemptId,
        test.id,
        test.title,
        studentName.slice(0, 120),
        studentIdentifier,
        testDate,
        totalQuestions,
        marksPerQuestion,
        correctCount,
        incorrectCount,
        unansweredCount,
        score,
        totalMarks,
        percentage,
        elapsedSeconds,
        JSON.stringify(cleanAnswers),
        JSON.stringify(reviewItems),
        submittedAt
      )
      .run();

    return json({
      attemptId,
      testId: test.id,
      testTitle: test.title,
      testSubtitle: test.subtitle,
      track: test.track,
      studentName,
      studentIdentifier,
      testDate,
      elapsedSeconds,
      totalQuestions,
      marksPerQuestion,
      correctCount,
      incorrectCount,
      unansweredCount,
      score,
      totalMarks,
      percentage,
      showAnswersImmediately: Boolean(test.show_answers_immediately),
      submittedAt,
      review: test.show_answers_immediately ? reviewItems : null
    });
  }

  // =========================================================
  // PROTECTED TEACHER ADMIN ROUTES
  // =========================================================
  if (path.startsWith("/api/admin/")) {
    const session = await getTeacherSession(request, env);
    if (!session) {
      return errorJson("Teacher authentication required.", 401);
    }

    // List all tests (including drafts & archived) with question & attempt counts
    if (path === "/api/admin/tests" && method === "GET") {
      const { results } = await env.DB.prepare(
        `SELECT t.*,
                (SELECT COUNT(*) FROM questions q WHERE q.test_id = t.id) AS question_count,
                (SELECT COUNT(*) FROM attempts a WHERE a.test_id = t.id) AS attempt_count
         FROM tests t
         ORDER BY t.is_featured DESC, t.updated_at DESC`
      ).all();
      return json({ tests: results || [] });
    }

    // Create a new test paper
    if (path === "/api/admin/tests" && method === "POST") {
      const body = await readJsonBody(request);
      if (!body) return errorJson("Invalid JSON body.");
      const parsed = sanitizeTestInput(body, false);
      if (parsed.error) return errorJson(parsed.error, 400);

      const d = parsed.data;
      const now = new Date().toISOString();
      const baseSlug = slugify(d.title);
      const id = `${baseSlug}-${randomId("").slice(1, 7)}`;

      const stmts = [];
      if (d.is_featured) {
        stmts.push(env.DB.prepare("UPDATE tests SET is_featured = 0"));
      }
      stmts.push(
        env.DB.prepare(
          `INSERT INTO tests
           (id, title, subtitle, track, description, marks_per_question, duration_minutes, status, is_featured,
            show_answers_immediately, shuffle_questions, shuffle_options, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          id,
          d.title,
          d.subtitle,
          d.track,
          d.description,
          d.marks_per_question,
          d.duration_minutes,
          d.status,
          d.is_featured,
          d.show_answers_immediately,
          d.shuffle_questions,
          d.shuffle_options,
          now,
          now
        )
      );
      await env.DB.batch(stmts);
      const created = await env.DB.prepare("SELECT * FROM tests WHERE id = ?").bind(id).first();
      return json({ test: { ...created, question_count: 0, attempt_count: 0 } }, 201);
    }

    // Single test detail + all questions (with answers)
    const adminTestMatch = path.match(/^\/api\/admin\/tests\/([^/]+)$/);
    if (adminTestMatch) {
      const testId = decodeURIComponent(adminTestMatch[1]);

      if (method === "GET") {
        const test = await env.DB.prepare("SELECT * FROM tests WHERE id = ?").bind(testId).first();
        if (!test) return errorJson("Test paper not found.", 404);
        const { results: questions } = await env.DB.prepare(
          "SELECT * FROM questions WHERE test_id = ? ORDER BY sort_order ASC"
        )
          .bind(testId)
          .all();
        return json({ test, questions: questions || [] });
      }

      if (method === "PUT") {
        const existing = await env.DB.prepare("SELECT * FROM tests WHERE id = ?").bind(testId).first();
        if (!existing) return errorJson("Test paper not found.", 404);

        const body = await readJsonBody(request);
        if (!body) return errorJson("Invalid JSON body.");
        const parsed = sanitizeTestInput(body, true);
        if (parsed.error) return errorJson(parsed.error, 400);

        const merged = { ...existing, ...parsed.data, updated_at: new Date().toISOString() };
        const stmts = [];
        if (parsed.data.is_featured === 1) {
          stmts.push(env.DB.prepare("UPDATE tests SET is_featured = 0 WHERE id != ?").bind(testId));
        }
        stmts.push(
          env.DB.prepare(
            `UPDATE tests
             SET title = ?, subtitle = ?, track = ?, description = ?, marks_per_question = ?,
                 duration_minutes = ?, status = ?, is_featured = ?, show_answers_immediately = ?,
                 shuffle_questions = ?, shuffle_options = ?, updated_at = ?
             WHERE id = ?`
          ).bind(
            merged.title,
            merged.subtitle,
            merged.track,
            merged.description,
            merged.marks_per_question,
            merged.duration_minutes,
            merged.status,
            merged.is_featured,
            merged.show_answers_immediately,
            merged.shuffle_questions,
            merged.shuffle_options,
            merged.updated_at,
            testId
          )
        );
        await env.DB.batch(stmts);
        const updated = await env.DB.prepare("SELECT * FROM tests WHERE id = ?").bind(testId).first();
        return json({ test: updated });
      }

      if (method === "DELETE") {
        const existing = await env.DB.prepare("SELECT id FROM tests WHERE id = ?").bind(testId).first();
        if (!existing) return errorJson("Test paper not found.", 404);
        await env.DB.prepare("DELETE FROM tests WHERE id = ?").bind(testId).run();
        return json({ ok: true });
      }
    }

    // Duplicate a test paper + all questions
    const dupMatch = path.match(/^\/api\/admin\/tests\/([^/]+)\/duplicate$/);
    if (dupMatch && method === "POST") {
      const testId = decodeURIComponent(dupMatch[1]);
      const source = await env.DB.prepare("SELECT * FROM tests WHERE id = ?").bind(testId).first();
      if (!source) return errorJson("Source test not found.", 404);

      const { results: srcQuestions } = await env.DB.prepare(
        "SELECT * FROM questions WHERE test_id = ? ORDER BY sort_order ASC"
      )
        .bind(testId)
        .all();

      const now = new Date().toISOString();
      const newId = `${slugify(source.title)}-copy-${randomId("").slice(1, 6)}`;
      const stmts = [
        env.DB.prepare(
          `INSERT INTO tests
           (id, title, subtitle, track, description, marks_per_question, duration_minutes, status, is_featured,
            show_answers_immediately, shuffle_questions, shuffle_options, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', 0, ?, ?, ?, ?, ?)`
        ).bind(
          newId,
          `${source.title} (Copy)`,
          source.subtitle,
          source.track,
          source.description,
          source.marks_per_question,
          source.duration_minutes,
          source.show_answers_immediately,
          source.shuffle_questions,
          source.shuffle_options,
          now,
          now
        )
      ];

      for (const q of srcQuestions || []) {
        stmts.push(
          env.DB.prepare(
            `INSERT INTO questions
             (id, test_id, sort_order, question_text, option_a, option_b, option_c, option_d,
              correct_option, is_command_options, topic, explanation, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).bind(
            randomId("q"),
            newId,
            q.sort_order,
            q.question_text,
            q.option_a,
            q.option_b,
            q.option_c,
            q.option_d,
            q.correct_option,
            q.is_command_options,
            q.topic,
            q.explanation,
            now
          )
        );
      }
      await env.DB.batch(stmts);
      const created = await env.DB.prepare("SELECT * FROM tests WHERE id = ?").bind(newId).first();
      return json({ test: { ...created, question_count: (srcQuestions || []).length, attempt_count: 0 } }, 201);
    }

    // Add single question
    const addQMatch = path.match(/^\/api\/admin\/tests\/([^/]+)\/questions$/);
    if (addQMatch && method === "POST") {
      const testId = decodeURIComponent(addQMatch[1]);
      const test = await env.DB.prepare("SELECT id FROM tests WHERE id = ?").bind(testId).first();
      if (!test) return errorJson("Test paper not found.", 404);

      const body = await readJsonBody(request);
      if (!body) return errorJson("Invalid JSON body.");
      const parsed = sanitizeQuestionInput(body);
      if (parsed.error) return errorJson(parsed.error, 400);

      const maxRow = await env.DB.prepare("SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM questions WHERE test_id = ?")
        .bind(testId)
        .first();
      const nextOrder = Number(maxRow?.max_order || 0) + 1;
      const qid = randomId("q");
      const now = new Date().toISOString();
      const d = parsed.data;

      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO questions
           (id, test_id, sort_order, question_text, option_a, option_b, option_c, option_d,
            correct_option, is_command_options, topic, explanation, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          qid,
          testId,
          nextOrder,
          d.question_text,
          d.option_a,
          d.option_b,
          d.option_c,
          d.option_d,
          d.correct_option,
          d.is_command_options,
          d.topic,
          d.explanation,
          now
        ),
        env.DB.prepare("UPDATE tests SET updated_at = ? WHERE id = ?").bind(now, testId)
      ]);

      const created = await env.DB.prepare("SELECT * FROM questions WHERE id = ?").bind(qid).first();
      return json({ question: created }, 201);
    }

    // Bulk import questions (from Smart Paste Auto-Detector or JSON import)
    const bulkQMatch = path.match(/^\/api\/admin\/tests\/([^/]+)\/questions\/bulk$/);
    if (bulkQMatch && method === "POST") {
      const testId = decodeURIComponent(bulkQMatch[1]);
      const test = await env.DB.prepare("SELECT id FROM tests WHERE id = ?").bind(testId).first();
      if (!test) return errorJson("Test paper not found.", 404);

      const body = await readJsonBody(request);
      if (!body || !Array.isArray(body.questions) || body.questions.length === 0) {
        return errorJson("Provide a non-empty 'questions' array.", 400);
      }
      if (body.questions.length > 200) {
        return errorJson("Maximum 200 questions can be imported in a single batch.", 400);
      }

      const cleanList = [];
      for (let i = 0; i < body.questions.length; i++) {
        const res = sanitizeQuestionInput(body.questions[i]);
        if (res.error) {
          return errorJson(`Question #${i + 1}: ${res.error}`, 400);
        }
        cleanList.push(res.data);
      }

      const replaceExisting = Boolean(body.replaceExisting);
      const now = new Date().toISOString();
      const stmts = [];

      let startOrder = 1;
      if (replaceExisting) {
        stmts.push(env.DB.prepare("DELETE FROM questions WHERE test_id = ?").bind(testId));
      } else {
        const maxRow = await env.DB.prepare("SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM questions WHERE test_id = ?")
          .bind(testId)
          .first();
        startOrder = Number(maxRow?.max_order || 0) + 1;
      }

      const createdIds = [];
      cleanList.forEach((d, idx) => {
        const qid = randomId("q");
        createdIds.push(qid);
        stmts.push(
          env.DB.prepare(
            `INSERT INTO questions
             (id, test_id, sort_order, question_text, option_a, option_b, option_c, option_d,
              correct_option, is_command_options, topic, explanation, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).bind(
            qid,
            testId,
            startOrder + idx,
            d.question_text,
            d.option_a,
            d.option_b,
            d.option_c,
            d.option_d,
            d.correct_option,
            d.is_command_options,
            d.topic,
            d.explanation,
            now
          )
        );
      });

      stmts.push(env.DB.prepare("UPDATE tests SET updated_at = ? WHERE id = ?").bind(now, testId));
      await env.DB.batch(stmts);

      const { results: allQuestions } = await env.DB.prepare(
        "SELECT * FROM questions WHERE test_id = ? ORDER BY sort_order ASC"
      )
        .bind(testId)
        .all();

      return json({ insertedCount: cleanList.length, questions: allQuestions || [] }, 201);
    }

    // Reorder questions
    const reorderMatch = path.match(/^\/api\/admin\/tests\/([^/]+)\/reorder$/);
    if (reorderMatch && method === "PUT") {
      const testId = decodeURIComponent(reorderMatch[1]);
      const body = await readJsonBody(request);
      if (!body || !Array.isArray(body.orderedIds) || body.orderedIds.length === 0) {
        return errorJson("orderedIds array is required.", 400);
      }

      const now = new Date().toISOString();
      const stmts = body.orderedIds.map((qid, idx) =>
        env.DB.prepare("UPDATE questions SET sort_order = ? WHERE id = ? AND test_id = ?").bind(idx + 1, qid, testId)
      );
      stmts.push(env.DB.prepare("UPDATE tests SET updated_at = ? WHERE id = ?").bind(now, testId));
      await env.DB.batch(stmts);
      return json({ ok: true });
    }

    // Update / Delete single question
    const adminQMatch = path.match(/^\/api\/admin\/questions\/([^/]+)$/);
    if (adminQMatch) {
      const qid = decodeURIComponent(adminQMatch[1]);
      const existing = await env.DB.prepare("SELECT * FROM questions WHERE id = ?").bind(qid).first();
      if (!existing) return errorJson("Question not found.", 404);

      if (method === "PUT") {
        const body = await readJsonBody(request);
        if (!body) return errorJson("Invalid JSON body.");
        const parsed = sanitizeQuestionInput(body);
        if (parsed.error) return errorJson(parsed.error, 400);

        const d = parsed.data;
        const now = new Date().toISOString();
        await env.DB.batch([
          env.DB.prepare(
            `UPDATE questions
             SET question_text = ?, option_a = ?, option_b = ?, option_c = ?, option_d = ?,
                 correct_option = ?, is_command_options = ?, topic = ?, explanation = ?
             WHERE id = ?`
          ).bind(
            d.question_text,
            d.option_a,
            d.option_b,
            d.option_c,
            d.option_d,
            d.correct_option,
            d.is_command_options,
            d.topic,
            d.explanation,
            qid
          ),
          env.DB.prepare("UPDATE tests SET updated_at = ? WHERE id = ?").bind(now, existing.test_id)
        ]);
        const updated = await env.DB.prepare("SELECT * FROM questions WHERE id = ?").bind(qid).first();
        return json({ question: updated });
      }

      if (method === "DELETE") {
        await env.DB.prepare("DELETE FROM questions WHERE id = ?").bind(qid).run();
        await renumberQuestions(env.DB, existing.test_id);
        await env.DB.prepare("UPDATE tests SET updated_at = ? WHERE id = ?")
          .bind(new Date().toISOString(), existing.test_id)
          .run();
        return json({ ok: true });
      }
    }

    // Student attempts list
    if (path === "/api/admin/attempts" && method === "GET") {
      const testId = url.searchParams.get("testId");
      let query;
      if (testId && testId !== "all") {
        query = env.DB.prepare(
          `SELECT id, test_id, test_title, student_name, student_identifier, test_date,
                  total_questions, marks_per_question, correct_count, incorrect_count,
                  unanswered_count, score, total_marks, percentage, elapsed_seconds, submitted_at
           FROM attempts WHERE test_id = ? ORDER BY submitted_at DESC LIMIT 500`
        ).bind(testId);
      } else {
        query = env.DB.prepare(
          `SELECT id, test_id, test_title, student_name, student_identifier, test_date,
                  total_questions, marks_per_question, correct_count, incorrect_count,
                  unanswered_count, score, total_marks, percentage, elapsed_seconds, submitted_at
           FROM attempts ORDER BY submitted_at DESC LIMIT 500`
        );
      }
      const { results } = await query.all();
      return json({ attempts: results || [] });
    }

    // Attempt detail or delete
    const adminAttemptMatch = path.match(/^\/api\/admin\/attempts\/([^/]+)$/);
    if (adminAttemptMatch) {
      const aid = decodeURIComponent(adminAttemptMatch[1]);
      if (method === "GET") {
        const attempt = await env.DB.prepare("SELECT * FROM attempts WHERE id = ?").bind(aid).first();
        if (!attempt) return errorJson("Attempt not found.", 404);
        let review = [];
        try {
          review = JSON.parse(attempt.review_snapshot_json || "[]");
        } catch {
          review = [];
        }
        return json({ attempt, review });
      }
      if (method === "DELETE") {
        await env.DB.prepare("DELETE FROM attempts WHERE id = ?").bind(aid).run();
        return json({ ok: true });
      }
    }

    // Change teacher password
    if (path === "/api/admin/password" && method === "POST") {
      const body = await readJsonBody(request);
      if (!body) return errorJson("Invalid JSON body.");

      const currentPassword = String(body.currentPassword || "");
      const newPassword = String(body.newPassword || "");

      if (!currentPassword || !newPassword) {
        return errorJson("Current password and new password are required.", 400);
      }
      if (newPassword.length < 6) {
        return errorJson("New password must be at least 6 characters.", 400);
      }

      const verify = await verifyTeacherPassword(currentPassword, env);
      if (!verify.ok) {
        return errorJson("Current password is incorrect.", 401);
      }

      const hash = await hashPasswordPBKDF2(newPassword);
      const now = new Date().toISOString();
      await env.DB.prepare(
        `INSERT INTO teacher_settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      )
        .bind("teacher_password_hash", hash, now)
        .run();

      return json({ ok: true, usingDefaultPassword: false });
    }
  }

  return errorJson("API route not found.", 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith("/api/")) {
        return await handleApi(request, env);
      }
      if (env.ASSETS) {
        return await env.ASSETS.fetch(request);
      }
      return new Response("Not Found", { status: 404 });
    } catch (err) {
      console.error("Worker error:", err);
      return errorJson("Internal server error: " + (err && err.message ? err.message : "Unknown"), 500);
    }
  }
};
