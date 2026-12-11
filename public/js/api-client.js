/**
 * Red Hat CBT — Unified API Client
 * Uses Cloudflare Workers / Local SQLite REST API (`/api/*`) when served over HTTP(S).
 * Gracefully falls back to browser localStorage only if opened directly via `file://`
 * or when no backend server is running.
 */
(function (root) {
  "use strict";

  const STORAGE_KEY = "redhat_cbt_offline_store_v1";
  const TEACHER_SESSION_KEY = "redhat_cbt_offline_teacher_session";
  // SHA-256("teacher:RedHat@124") for zero-plaintext offline fallback verification
  const DEFAULT_CREDENTIAL_DIGEST = "92c1a073a9421973106a6944e061fb0e05699e31a1e8be0183272e2642c1d90e";

  let backendMode = null; // "cloudflare-d1" | "local-sqlite" | "offline-browser"
  let detectedApiAvailable = null;

  async function sha256Hex(text) {
    const data = new TextEncoder().encode(String(text));
    const hashBuf = await crypto.subtle.digest("SHA-256", data);
    return Array.from(new Uint8Array(hashBuf), (b) => b.toString(16).padStart(2, "0")).join("");
  }

  function loadOfflineStore() {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.tests) && Array.isArray(parsed.questions)) {
          return parsed;
        }
      } catch {
        // Re-seed if corrupted
      }
    }
    const seed = root.REDHAT_SEED_DATA;
    const now = new Date().toISOString();
    const initial = {
      tests: seed
        ? [{ ...seed.test, created_at: now, updated_at: now }]
        : [],
      questions: seed
        ? seed.questions.map((q) => ({ ...q, test_id: seed.test.id, created_at: now }))
        : [],
      attempts: [],
      passwordDigest: null
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(initial));
    return initial;
  }

  function saveOfflineStore(store) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  }

  async function detectBackend() {
    if (detectedApiAvailable !== null) {
      return { apiAvailable: detectedApiAvailable, mode: backendMode };
    }
    if (window.location.protocol === "file:") {
      detectedApiAvailable = false;
      backendMode = "offline-browser";
      return { apiAvailable: false, mode: backendMode };
    }
    try {
      const res = await fetch("/api/health", { credentials: "same-origin" });
      if (res.ok) {
        const data = await res.json();
        if (data && data.ok) {
          detectedApiAvailable = true;
          backendMode = data.mode || "cloudflare-d1";
          return { apiAvailable: true, mode: backendMode };
        }
      }
    } catch {
      // Fallback below
    }
    detectedApiAvailable = false;
    backendMode = "offline-browser";
    return { apiAvailable: false, mode: backendMode };
  }

  async function apiFetch(path, options = {}) {
    const res = await fetch(path, {
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        ...(options.headers || {})
      },
      ...options
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `Request failed (${res.status})`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function requireOfflineAuth() {
    const sess = sessionStorage.getItem(TEACHER_SESSION_KEY);
    if (!sess) {
      const err = new Error("Teacher authentication required.");
      err.status = 401;
      throw err;
    }
  }

  function shuffleArr(arr) {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function makeId(prefix) {
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  }

  const client = {
    async init() {
      return detectBackend();
    },

    getMode() {
      return backendMode || "offline-browser";
    },

    async getPublishedTests() {
      const { apiAvailable } = await detectBackend();
      if (apiAvailable) return apiFetch("/api/tests");

      const store = loadOfflineStore();
      const tests = store.tests
        .filter((t) => t.status === "published")
        .map((t) => ({
          ...t,
          question_count: store.questions.filter((q) => q.test_id === t.id).length
        }))
        .filter((t) => t.question_count > 0)
        .sort((a, b) => (b.is_featured - a.is_featured) || b.created_at.localeCompare(a.created_at));
      return { tests };
    },

    async getTestToTake(testId) {
      const { apiAvailable } = await detectBackend();
      if (apiAvailable) return apiFetch(`/api/tests/${encodeURIComponent(testId)}/take`);

      const store = loadOfflineStore();
      const test = store.tests.find((t) => t.id === testId && t.status === "published");
      if (!test) throw new Error("Test paper not found or not published.");
      let qs = store.questions
        .filter((q) => q.test_id === testId)
        .sort((a, b) => a.sort_order - b.sort_order);
      if (test.shuffle_questions) qs = shuffleArr(qs);

      const questions = qs.map((q, idx) => {
        const entries = [
          { origKey: "A", text: q.option_a },
          { origKey: "B", text: q.option_b },
          { origKey: "C", text: q.option_c },
          { origKey: "D", text: q.option_d }
        ];
        const finalOpts = test.shuffle_options ? shuffleArr(entries) : entries;
        return {
          id: q.id,
          displayNumber: idx + 1,
          sortOrder: q.sort_order,
          question: q.question_text,
          isCommandOptions: Boolean(q.is_command_options),
          topic: q.topic || "",
          options: finalOpts.map((item, optIdx) => ({
            displayKey: ["A", "B", "C", "D"][optIdx],
            valueKey: item.origKey,
            text: item.text
          }))
        };
      });
      return { test, questions };
    },

    async submitTest(testId, payload) {
      const { apiAvailable } = await detectBackend();
      if (apiAvailable) {
        return apiFetch(`/api/tests/${encodeURIComponent(testId)}/submit`, {
          method: "POST",
          body: JSON.stringify(payload)
        });
      }

      const store = loadOfflineStore();
      const test = store.tests.find((t) => t.id === testId && t.status === "published");
      if (!test) throw new Error("Test paper not found.");
      const dbQs = store.questions
        .filter((q) => q.test_id === testId)
        .sort((a, b) => a.sort_order - b.sort_order);

      const qMap = new Map(dbQs.map((q) => [q.id, q]));
      let ordered = dbQs;
      if (Array.isArray(payload.questionOrder) && payload.questionOrder.length === dbQs.length) {
        const mapped = payload.questionOrder.map((id) => qMap.get(id)).filter(Boolean);
        if (mapped.length === dbQs.length) ordered = mapped;
      }

      let correctCount = 0;
      let incorrectCount = 0;
      let unansweredCount = 0;
      const reviewItems = ordered.map((q, idx) => {
        const ans = payload.answers?.[q.id] || null;
        let status = "unanswered";
        if (!ans) unansweredCount++;
        else if (ans === q.correct_option) {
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
          options: { A: q.option_a, B: q.option_b, C: q.option_c, D: q.option_d },
          userAnswer: ans,
          correctOption: q.correct_option,
          status,
          isCommandOptions: Boolean(q.is_command_options),
          topic: q.topic || "",
          explanation: q.explanation || ""
        };
      });

      const marksPerQuestion = Number(test.marks_per_question || 1);
      const totalQuestions = ordered.length;
      const score = correctCount * marksPerQuestion;
      const totalMarks = totalQuestions * marksPerQuestion;
      const percentage = totalMarks > 0 ? Math.round((score / totalMarks) * 100) : 0;
      const attemptId = makeId("att");
      const submittedAt = new Date().toISOString();

      store.attempts.unshift({
        id: attemptId,
        test_id: test.id,
        test_title: test.title,
        student_name: payload.studentName,
        student_identifier: payload.studentIdentifier || "",
        test_date: payload.testDate,
        total_questions: totalQuestions,
        marks_per_question: marksPerQuestion,
        correct_count: correctCount,
        incorrect_count: incorrectCount,
        unanswered_count: unansweredCount,
        score,
        total_marks: totalMarks,
        percentage,
        elapsed_seconds: payload.elapsedSeconds || 0,
        answers_json: JSON.stringify(payload.answers || {}),
        review_snapshot_json: JSON.stringify(reviewItems),
        submitted_at: submittedAt
      });
      saveOfflineStore(store);

      return {
        attemptId,
        testId: test.id,
        testTitle: test.title,
        testSubtitle: test.subtitle,
        track: test.track,
        studentName: payload.studentName,
        studentIdentifier: payload.studentIdentifier || "",
        testDate: payload.testDate,
        elapsedSeconds: payload.elapsedSeconds || 0,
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
      };
    },

    async authMe() {
      const { apiAvailable } = await detectBackend();
      if (apiAvailable) return apiFetch("/api/auth/me");

      const sess = sessionStorage.getItem(TEACHER_SESSION_KEY);
      if (!sess) return { authenticated: false };
      const store = loadOfflineStore();
      return {
        authenticated: true,
        teacherId: "teacher",
        usingDefaultPassword: !store.passwordDigest
      };
    },

    async login(teacherId, password) {
      const { apiAvailable } = await detectBackend();
      if (apiAvailable) {
        return apiFetch("/api/auth/login", {
          method: "POST",
          body: JSON.stringify({ teacherId, password })
        });
      }

      const store = loadOfflineStore();
      const digest = await sha256Hex(`${String(teacherId).trim().toLowerCase()}:${password}`);
      const expected = store.passwordDigest || DEFAULT_CREDENTIAL_DIGEST;
      if (digest !== expected) {
        const err = new Error("Invalid Teacher ID or Password.");
        err.status = 401;
        throw err;
      }
      sessionStorage.setItem(TEACHER_SESSION_KEY, "1");
      return {
        authenticated: true,
        teacherId: "teacher",
        usingDefaultPassword: !store.passwordDigest
      };
    },

    async logout() {
      const { apiAvailable } = await detectBackend();
      if (apiAvailable) {
        return apiFetch("/api/auth/logout", { method: "POST" });
      }
      sessionStorage.removeItem(TEACHER_SESSION_KEY);
      return { ok: true };
    },

    async adminListTests() {
      const { apiAvailable } = await detectBackend();
      if (apiAvailable) return apiFetch("/api/admin/tests");

      requireOfflineAuth();
      const store = loadOfflineStore();
      const tests = store.tests
        .map((t) => ({
          ...t,
          question_count: store.questions.filter((q) => q.test_id === t.id).length,
          attempt_count: store.attempts.filter((a) => a.test_id === t.id).length
        }))
        .sort((a, b) => (b.is_featured - a.is_featured) || b.updated_at.localeCompare(a.updated_at));
      return { tests };
    },

    async adminCreateTest(payload) {
      const { apiAvailable } = await detectBackend();
      if (apiAvailable) {
        return apiFetch("/api/admin/tests", { method: "POST", body: JSON.stringify(payload) });
      }

      requireOfflineAuth();
      const store = loadOfflineStore();
      const now = new Date().toISOString();
      if (payload.is_featured) {
        store.tests.forEach((t) => { t.is_featured = 0; });
      }
      const test = {
        id: makeId("test"),
        title: payload.title.trim(),
        subtitle: (payload.subtitle || "").trim(),
        track: payload.track || "RH124",
        description: (payload.description || "").trim(),
        marks_per_question: Number(payload.marks_per_question || 1),
        duration_minutes: Number(payload.duration_minutes || 0),
        status: payload.status || "published",
        is_featured: payload.is_featured ? 1 : 0,
        show_answers_immediately: payload.show_answers_immediately === false ? 0 : 1,
        shuffle_questions: payload.shuffle_questions ? 1 : 0,
        shuffle_options: payload.shuffle_options ? 1 : 0,
        created_at: now,
        updated_at: now
      };
      store.tests.push(test);
      saveOfflineStore(store);
      return { test: { ...test, question_count: 0, attempt_count: 0 } };
    },

    async adminGetTest(testId) {
      const { apiAvailable } = await detectBackend();
      if (apiAvailable) return apiFetch(`/api/admin/tests/${encodeURIComponent(testId)}`);

      requireOfflineAuth();
      const store = loadOfflineStore();
      const test = store.tests.find((t) => t.id === testId);
      if (!test) throw new Error("Test not found.");
      const questions = store.questions
        .filter((q) => q.test_id === testId)
        .sort((a, b) => a.sort_order - b.sort_order);
      return { test, questions };
    },

    async adminUpdateTest(testId, payload) {
      const { apiAvailable } = await detectBackend();
      if (apiAvailable) {
        return apiFetch(`/api/admin/tests/${encodeURIComponent(testId)}`, {
          method: "PUT",
          body: JSON.stringify(payload)
        });
      }

      requireOfflineAuth();
      const store = loadOfflineStore();
      const idx = store.tests.findIndex((t) => t.id === testId);
      if (idx === -1) throw new Error("Test not found.");
      if (payload.is_featured) {
        store.tests.forEach((t) => { t.is_featured = 0; });
      }
      store.tests[idx] = {
        ...store.tests[idx],
        ...payload,
        is_featured: payload.is_featured !== undefined ? (payload.is_featured ? 1 : 0) : store.tests[idx].is_featured,
        show_answers_immediately: payload.show_answers_immediately !== undefined ? (payload.show_answers_immediately ? 1 : 0) : store.tests[idx].show_answers_immediately,
        shuffle_questions: payload.shuffle_questions !== undefined ? (payload.shuffle_questions ? 1 : 0) : store.tests[idx].shuffle_questions,
        shuffle_options: payload.shuffle_options !== undefined ? (payload.shuffle_options ? 1 : 0) : store.tests[idx].shuffle_options,
        updated_at: new Date().toISOString()
      };
      saveOfflineStore(store);
      return { test: store.tests[idx] };
    },

    async adminDuplicateTest(testId) {
      const { apiAvailable } = await detectBackend();
      if (apiAvailable) {
        return apiFetch(`/api/admin/tests/${encodeURIComponent(testId)}/duplicate`, { method: "POST" });
      }

      requireOfflineAuth();
      const store = loadOfflineStore();
      const src = store.tests.find((t) => t.id === testId);
      if (!src) throw new Error("Test not found.");
      const now = new Date().toISOString();
      const newId = makeId("test");
      const copy = { ...src, id: newId, title: `${src.title} (Copy)`, status: "draft", is_featured: 0, created_at: now, updated_at: now };
      store.tests.push(copy);
      const srcQs = store.questions.filter((q) => q.test_id === testId).sort((a, b) => a.sort_order - b.sort_order);
      srcQs.forEach((q) => {
        store.questions.push({ ...q, id: makeId("q"), test_id: newId, created_at: now });
      });
      saveOfflineStore(store);
      return { test: { ...copy, question_count: srcQs.length, attempt_count: 0 } };
    },

    async adminDeleteTest(testId) {
      const { apiAvailable } = await detectBackend();
      if (apiAvailable) {
        return apiFetch(`/api/admin/tests/${encodeURIComponent(testId)}`, { method: "DELETE" });
      }

      requireOfflineAuth();
      const store = loadOfflineStore();
      store.tests = store.tests.filter((t) => t.id !== testId);
      store.questions = store.questions.filter((q) => q.test_id !== testId);
      store.attempts = store.attempts.filter((a) => a.test_id !== testId);
      saveOfflineStore(store);
      return { ok: true };
    },

    async adminAddQuestion(testId, payload) {
      const { apiAvailable } = await detectBackend();
      if (apiAvailable) {
        return apiFetch(`/api/admin/tests/${encodeURIComponent(testId)}/questions`, {
          method: "POST",
          body: JSON.stringify(payload)
        });
      }

      requireOfflineAuth();
      const store = loadOfflineStore();
      const existing = store.questions.filter((q) => q.test_id === testId);
      const maxOrder = existing.reduce((m, q) => Math.max(m, q.sort_order), 0);
      const now = new Date().toISOString();
      const created = {
        id: makeId("q"),
        test_id: testId,
        sort_order: maxOrder + 1,
        question_text: payload.question_text,
        option_a: payload.option_a,
        option_b: payload.option_b,
        option_c: payload.option_c,
        option_d: payload.option_d,
        correct_option: payload.correct_option,
        is_command_options: payload.is_command_options ? 1 : 0,
        topic: payload.topic || "",
        explanation: payload.explanation || "",
        created_at: now
      };
      store.questions.push(created);
      const t = store.tests.find((x) => x.id === testId);
      if (t) t.updated_at = now;
      saveOfflineStore(store);
      return { question: created };
    },

    async adminBulkImportQuestions(testId, questions, replaceExisting = false) {
      const { apiAvailable } = await detectBackend();
      if (apiAvailable) {
        return apiFetch(`/api/admin/tests/${encodeURIComponent(testId)}/questions/bulk`, {
          method: "POST",
          body: JSON.stringify({ questions, replaceExisting })
        });
      }

      requireOfflineAuth();
      const store = loadOfflineStore();
      const now = new Date().toISOString();
      if (replaceExisting) {
        store.questions = store.questions.filter((q) => q.test_id !== testId);
      }
      const existing = store.questions.filter((q) => q.test_id === testId);
      let nextOrder = existing.reduce((m, q) => Math.max(m, q.sort_order), 0) + 1;

      questions.forEach((q) => {
        store.questions.push({
          id: makeId("q"),
          test_id: testId,
          sort_order: nextOrder++,
          question_text: q.question_text,
          option_a: q.option_a,
          option_b: q.option_b,
          option_c: q.option_c,
          option_d: q.option_d,
          correct_option: q.correct_option,
          is_command_options: q.is_command_options ? 1 : 0,
          topic: q.topic || "",
          explanation: q.explanation || "",
          created_at: now
        });
      });
      const t = store.tests.find((x) => x.id === testId);
      if (t) t.updated_at = now;
      saveOfflineStore(store);
      return {
        insertedCount: questions.length,
        questions: store.questions.filter((q) => q.test_id === testId).sort((a, b) => a.sort_order - b.sort_order)
      };
    },

    async adminUpdateQuestion(qid, payload) {
      const { apiAvailable } = await detectBackend();
      if (apiAvailable) {
        return apiFetch(`/api/admin/questions/${encodeURIComponent(qid)}`, {
          method: "PUT",
          body: JSON.stringify(payload)
        });
      }

      requireOfflineAuth();
      const store = loadOfflineStore();
      const idx = store.questions.findIndex((q) => q.id === qid);
      if (idx === -1) throw new Error("Question not found.");
      store.questions[idx] = {
        ...store.questions[idx],
        ...payload,
        is_command_options: payload.is_command_options ? 1 : 0
      };
      saveOfflineStore(store);
      return { question: store.questions[idx] };
    },

    async adminDeleteQuestion(qid) {
      const { apiAvailable } = await detectBackend();
      if (apiAvailable) {
        return apiFetch(`/api/admin/questions/${encodeURIComponent(qid)}`, { method: "DELETE" });
      }

      requireOfflineAuth();
      const store = loadOfflineStore();
      const q = store.questions.find((x) => x.id === qid);
      store.questions = store.questions.filter((x) => x.id !== qid);
      if (q) {
        store.questions
          .filter((x) => x.test_id === q.test_id)
          .sort((a, b) => a.sort_order - b.sort_order)
          .forEach((item, i) => { item.sort_order = i + 1; });
      }
      saveOfflineStore(store);
      return { ok: true };
    },

    async adminReorderQuestions(testId, orderedIds) {
      const { apiAvailable } = await detectBackend();
      if (apiAvailable) {
        return apiFetch(`/api/admin/tests/${encodeURIComponent(testId)}/reorder`, {
          method: "PUT",
          body: JSON.stringify({ orderedIds })
        });
      }

      requireOfflineAuth();
      const store = loadOfflineStore();
      orderedIds.forEach((id, i) => {
        const q = store.questions.find((x) => x.id === id && x.test_id === testId);
        if (q) q.sort_order = i + 1;
      });
      saveOfflineStore(store);
      return { ok: true };
    },

    async adminListAttempts(testId = "all") {
      const { apiAvailable } = await detectBackend();
      if (apiAvailable) {
        const qs = testId && testId !== "all" ? `?testId=${encodeURIComponent(testId)}` : "";
        return apiFetch(`/api/admin/attempts${qs}`);
      }

      requireOfflineAuth();
      const store = loadOfflineStore();
      const attempts = store.attempts
        .filter((a) => !testId || testId === "all" || a.test_id === testId)
        .sort((a, b) => b.submitted_at.localeCompare(a.submitted_at));
      return { attempts };
    },

    async adminGetAttempt(aid) {
      const { apiAvailable } = await detectBackend();
      if (apiAvailable) return apiFetch(`/api/admin/attempts/${encodeURIComponent(aid)}`);

      requireOfflineAuth();
      const store = loadOfflineStore();
      const attempt = store.attempts.find((a) => a.id === aid);
      if (!attempt) throw new Error("Attempt not found.");
      return { attempt, review: JSON.parse(attempt.review_snapshot_json || "[]") };
    },

    async adminDeleteAttempt(aid) {
      const { apiAvailable } = await detectBackend();
      if (apiAvailable) {
        return apiFetch(`/api/admin/attempts/${encodeURIComponent(aid)}`, { method: "DELETE" });
      }

      requireOfflineAuth();
      const store = loadOfflineStore();
      store.attempts = store.attempts.filter((a) => a.id !== aid);
      saveOfflineStore(store);
      return { ok: true };
    },

    async adminChangePassword(currentPassword, newPassword) {
      const { apiAvailable } = await detectBackend();
      if (apiAvailable) {
        return apiFetch("/api/admin/password", {
          method: "POST",
          body: JSON.stringify({ currentPassword, newPassword })
        });
      }

      requireOfflineAuth();
      const store = loadOfflineStore();
      const currentDigest = await sha256Hex(`teacher:${currentPassword}`);
      if (currentDigest !== (store.passwordDigest || DEFAULT_CREDENTIAL_DIGEST)) {
        throw new Error("Current password is incorrect.");
      }
      store.passwordDigest = await sha256Hex(`teacher:${newPassword}`);
      saveOfflineStore(store);
      return { ok: true, usingDefaultPassword: false };
    }
  };

  root.RedHatApi = client;
})(typeof globalThis !== "undefined" ? globalThis : window);
