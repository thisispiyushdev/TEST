(function () {
  "use strict";

  const SESSION_BACKUP_KEY = "redhat_active_test_session_v1";

  const SAMPLE_PASTE_TEXT = `1. Which command reloads firewalld permanent rules without dropping active connections?
A) firewall-cmd --reload
B) systemctl restart network
C) iptables -F
D) nmcli con reload
Answer: A
Topic: Firewalld

Q2. Which command configures SELinux mode persistently across reboots on RHEL?
a. setenforce 1
b. Edit /etc/selinux/config
c. semanage mode enforcing
d. restorecon -Rv /etc
Correct Answer: B
Explanation: setenforce only changes the runtime mode until reboot; /etc/selinux/config sets the persistent SELinux policy and mode.

3. What is the correct command to extend an XFS filesystem mounted on \`/data\` after extending its logical volume?
(A) resize2fs /dev/vg0/lv_data   (B) xfs_growfs /data   (C) lvresize --fs /data   (D) mkfs.xfs -f /data
Ans: B`;

  const state = {
    currentScreen: "start", // "start" | "test" | "results" | "teacher"
    publishedTests: [],
    selectedTestId: null,

    // Active CBT Exam state
    activeExam: null, // { test, questions, studentName, studentIdentifier, testDate, currentIndex, viewMode, answers, flagged, elapsedSeconds }
    timerInterval: null,
    submitting: false,

    // Last graded result
    lastResult: null,
    reviewFilter: "all",

    // Teacher Studio state
    teacher: {
      authenticated: false,
      teacherId: "teacher",
      usingDefaultPassword: false,
      activeTab: "tests", // "tests" | "designer" | "attempts" | "settings"
      composerMode: "paste", // "paste" | "manual"
      tests: [],
      editingTestId: null,
      editingTestMeta: null,
      questions: [],
      parsedMcqs: [],
      manualCorrect: "B",
      manualCommandAutoTouched: false,
      editModalCorrect: "A",
      attempts: []
    }
  };

  // =========================================================
  // UTILITIES
  // =========================================================
  const $ = (id) => document.getElementById(id);

  function escapeHtml(text) {
    return String(text ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatText(text) {
    const escaped = escapeHtml(text);
    return escaped.replace(/`([^`]+)`/g, '<code class="cmd-code">$1</code>');
  }

  function formatTime(totalSeconds) {
    const secs = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const mins = Math.floor(secs / 60);
    const rem = secs % 60;
    return `${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
  }

  function setTodayDate() {
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, "0");
    const dd = String(now.getDate()).padStart(2, "0");
    const input = $("test-date");
    if (input) input.value = `${yyyy}-${mm}-${dd}`;
  }

  function showToast(message, type = "info") {
    const container = $("toast-container");
    if (!container) return;
    const colors = {
      success: "bg-emerald-900 border-emerald-700 text-white",
      error: "bg-red-900 border-red-700 text-white",
      info: "bg-slate-900 border-slate-700 text-white"
    };
    const toast = document.createElement("div");
    toast.className = `pointer-events-auto px-4 py-3 rounded-xl border shadow-lg text-xs sm:text-sm font-medium transition-all ${colors[type] || colors.info}`;
    toast.textContent = message;
    container.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = "0";
      setTimeout(() => toast.remove(), 250);
    }, 3200);
  }

  function showScreen(name) {
    state.currentScreen = name;
    ["start-screen", "test-screen", "results-screen", "teacher-screen"].forEach((id) => {
      $(id).classList.add("hidden");
    });
    $(`${name}-screen`).classList.remove("hidden");

    // Hide top portal bar during active CBT exam to prevent distraction
    if (name === "test") {
      $("top-navbar").classList.add("hidden");
    } else {
      $("top-navbar").classList.remove("hidden");
    }

    if (name === "teacher") {
      $("btn-nav-student").classList.remove("hidden");
    } else {
      $("btn-nav-student").classList.add("hidden");
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function updateBackendBadge(mode) {
    const badge = $("backend-mode-badge");
    const settingsMode = $("settings-storage-mode");
    const labels = {
      "cloudflare-d1": "Cloudflare D1 Live",
      "local-sqlite": "Local SQLite Server",
      "offline-browser": "Offline Browser Mode"
    };
    const dotColors = {
      "cloudflare-d1": "bg-emerald-400",
      "local-sqlite": "bg-sky-400",
      "offline-browser": "bg-amber-400"
    };
    const label = labels[mode] || mode;
    const dot = dotColors[mode] || "bg-slate-400";
    if (badge) {
      badge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full ${dot}"></span><span>${escapeHtml(label)}</span>`;
      badge.classList.remove("hidden");
    }
    if (settingsMode) {
      settingsMode.textContent = label;
    }
  }

  function updateTeacherNavUI() {
    if (state.teacher.authenticated) {
      $("nav-teacher-label").textContent = "Teacher Studio";
      $("btn-nav-logout").classList.remove("hidden");
      $("default-pw-banner").classList.toggle("hidden", !state.teacher.usingDefaultPassword);
    } else {
      $("nav-teacher-label").textContent = "Teacher Login";
      $("btn-nav-logout").classList.add("hidden");
      $("default-pw-banner").classList.add("hidden");
    }
  }

  // =========================================================
  // STUDENT START SCREEN
  // =========================================================
  async function loadPublishedTests() {
    try {
      const data = await window.RedHatApi.getPublishedTests();
      state.publishedTests = data.tests || [];
      if (state.publishedTests.length > 0) {
        const stillValid = state.publishedTests.some((t) => t.id === state.selectedTestId);
        if (!stillValid) {
          state.selectedTestId = state.publishedTests[0].id;
        }
      } else {
        state.selectedTestId = null;
      }
      renderStartScreen();
    } catch (err) {
      showToast(err.message || "Failed to load tests", "error");
    }
  }

  function renderStartScreen() {
    const tests = state.publishedTests;
    const selected = tests.find((t) => t.id === state.selectedTestId) || tests[0] || null;
    const selectorWrap = $("student-test-selector-wrap");
    const cardsEl = $("student-test-cards");
    const emptyBox = $("no-published-tests-box");
    const formEl = $("start-form");

    if (!selected) {
      selectorWrap.classList.add("hidden");
      emptyBox.classList.remove("hidden");
      formEl.classList.add("hidden");
      $("start-test-title").textContent = "Red Hat Assessment Portal";
      $("start-test-subtitle").textContent = "No active test papers published right now.";
      $("start-stat-questions").textContent = "0";
      $("start-stat-marks").textContent = "0";
      $("start-stat-mode").textContent = "MCQ";
      return;
    }

    emptyBox.classList.add("hidden");
    formEl.classList.remove("hidden");

    if (tests.length > 1) {
      selectorWrap.classList.remove("hidden");
      $("published-tests-count").textContent = `${tests.length} active tests`;
      cardsEl.innerHTML = tests
        .map((t) => {
          const active = t.id === selected.id;
          const border = active
            ? "border-redhat-600 bg-redhat-50/70 ring-1 ring-redhat-600"
            : "border-slate-200 bg-white hover:border-slate-300";
          const durationTxt = t.duration_minutes > 0 ? `${t.duration_minutes} min` : "Untimed";
          return `
            <button type="button" data-select-test="${escapeHtml(t.id)}" class="text-left p-3.5 rounded-xl border transition ${border}">
              <div class="flex items-center justify-between gap-2 mb-1">
                <span class="px-2 py-0.5 rounded bg-slate-900 text-white text-[10px] font-bold tracking-wider uppercase">${escapeHtml(t.track)}</span>
                <span class="text-[11px] font-mono text-slate-500">${t.question_count} Qs • ${durationTxt}</span>
              </div>
              <div class="text-sm font-bold text-slate-900 line-clamp-1">${escapeHtml(t.title)}</div>
              <div class="text-xs text-slate-500 line-clamp-1 mt-0.5">${escapeHtml(t.subtitle || "Objective CBT Exam")}</div>
            </button>
          `;
        })
        .join("");

      cardsEl.querySelectorAll("[data-select-test]").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.selectedTestId = btn.getAttribute("data-select-test");
          renderStartScreen();
        });
      });
    } else {
      selectorWrap.classList.add("hidden");
    }

    const qCount = Number(selected.question_count || 0);
    const marksEach = Number(selected.marks_per_question || 1);
    const totalMarks = qCount * marksEach;
    const duration = Number(selected.duration_minutes || 0);

    $("start-track-badge").innerHTML = `<span class="w-2 h-2 rounded-full bg-redhat-600"></span><span>${escapeHtml(selected.track)} • RHCSA Preparation</span>`;
    $("start-test-title").textContent = selected.title;
    $("start-test-subtitle").textContent = selected.subtitle || "Red Hat Objective Test Paper";

    $("start-stat-questions").textContent = String(qCount);
    $("start-stat-marks").textContent = String(totalMarks);
    $("start-stat-mode").textContent = duration > 0 ? `${duration}m` : "MCQ";
    $("start-stat-mode-sub").textContent = duration > 0 ? `${marksEach} Mark Each • Timed` : `${marksEach} Mark Each`;

    const descEl = $("start-test-description");
    if (selected.description) {
      descEl.textContent = selected.description;
      descEl.classList.remove("hidden");
    } else {
      descEl.classList.add("hidden");
    }

    const instItems = [
      `This test consists of <strong>${qCount} multiple-choice questions</strong> (${marksEach} ${marksEach === 1 ? "mark" : "marks"} each, total ${totalMarks} marks).`,
      duration > 0
        ? `Time limit: <strong>${duration} minutes</strong>. The test submits automatically when the countdown ends.`
        : `There is no strict time limit; your elapsed time is recorded for instructor review.`,
      `There is no negative marking. Navigate freely using the side navigator or switch to the All-Questions view.`,
      selected.show_answers_immediately
        ? `Answers and detailed results will be displayed immediately after you click <strong>Submit Test</strong>.`
        : `Your score will be displayed upon submission and your response sheet is recorded for instructor review.`
    ];
    $("start-instructions-list").innerHTML = instItems.map((html) => `<li>${html}</li>`).join("");
  }

  // =========================================================
  // ACTIVE STUDENT CBT TEST ENGINE
  // =========================================================
  function persistActiveExam() {
    if (!state.activeExam) {
      sessionStorage.removeItem(SESSION_BACKUP_KEY);
      return;
    }
    try {
      sessionStorage.setItem(SESSION_BACKUP_KEY, JSON.stringify(state.activeExam));
    } catch {
      // Ignore storage quota issues
    }
  }

  function restoreActiveExamIfAny() {
    const raw = sessionStorage.getItem(SESSION_BACKUP_KEY);
    if (!raw) return false;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.test && Array.isArray(parsed.questions) && parsed.questions.length > 0) {
        state.activeExam = parsed;
        beginExamUI();
        showToast("Resumed your in-progress test session.", "info");
        return true;
      }
    } catch {
      sessionStorage.removeItem(SESSION_BACKUP_KEY);
    }
    return false;
  }

  async function startStudentTest(e) {
    e.preventDefault();
    const nameInput = $("student-name").value.trim();
    const idInput = $("student-identifier").value.trim();
    const dateInput = $("test-date").value;
    const errEl = $("start-error");

    if (!nameInput) {
      errEl.textContent = "Please enter your name to start the test.";
      errEl.classList.remove("hidden");
      return;
    }
    if (!state.selectedTestId) {
      errEl.textContent = "No active test paper selected.";
      errEl.classList.remove("hidden");
      return;
    }

    errEl.classList.add("hidden");
    const btn = $("btn-start-test");
    btn.disabled = true;

    try {
      const payload = await window.RedHatApi.getTestToTake(state.selectedTestId);
      state.activeExam = {
        test: payload.test,
        questions: payload.questions,
        studentName: nameInput,
        studentIdentifier: idInput,
        testDate: dateInput,
        currentIndex: 0,
        viewMode: "single",
        answers: {},
        flagged: {},
        elapsedSeconds: 0
      };
      persistActiveExam();
      beginExamUI();
    } catch (err) {
      errEl.textContent = err.message || "Could not load test paper.";
      errEl.classList.remove("hidden");
    } finally {
      btn.disabled = false;
    }
  }

  function beginExamUI() {
    const exam = state.activeExam;
    $("header-test-title").textContent = `${exam.test.track} — ${exam.test.title}`;
    $("header-student-name").textContent = exam.studentIdentifier
      ? `${exam.studentName} (${exam.studentIdentifier})`
      : exam.studentName;

    setExamViewMode(exam.viewMode || "single");
    updateExamProgress();
    startExamTimer();
    showScreen("test");
  }

  function startExamTimer() {
    clearInterval(state.timerInterval);
    const exam = state.activeExam;
    if (!exam) return;

    const limitSecs = Number(exam.test.duration_minutes || 0) * 60;
    const renderTimer = () => {
      const timerEl = $("header-timer");
      const boxEl = $("header-timer-box");
      if (limitSecs > 0) {
        const remaining = Math.max(0, limitSecs - exam.elapsedSeconds);
        timerEl.textContent = formatTime(remaining);
        if (remaining <= 120) {
          boxEl.classList.add("bg-red-900", "border-red-600", "text-red-100");
          boxEl.classList.remove("bg-slate-800", "border-slate-700");
        } else {
          boxEl.classList.remove("bg-red-900", "border-red-600", "text-red-100");
          boxEl.classList.add("bg-slate-800", "border-slate-700");
        }
        if (remaining === 0) {
          clearInterval(state.timerInterval);
          state.timerInterval = null;
          showToast("Time is up! Submitting your test automatically.", "info");
          submitAndGradeTest();
        }
      } else {
        timerEl.textContent = formatTime(exam.elapsedSeconds);
        boxEl.classList.remove("bg-red-900", "border-red-600", "text-red-100");
        boxEl.classList.add("bg-slate-800", "border-slate-700");
      }
    };

    renderTimer();
    state.timerInterval = setInterval(() => {
      if (!state.activeExam) return;
      state.activeExam.elapsedSeconds++;
      persistActiveExam();
      renderTimer();
    }, 1000);
  }

  function stopExamTimer() {
    clearInterval(state.timerInterval);
    state.timerInterval = null;
  }

  function updateExamProgress() {
    const exam = state.activeExam;
    if (!exam) return;
    const answeredCount = Object.keys(exam.answers).length;
    const total = exam.questions.length;
    const pct = total > 0 ? Math.round((answeredCount / total) * 100) : 0;

    $("header-answered-count").textContent = `${answeredCount} / ${total}`;
    $("mobile-answered-count").textContent = `${answeredCount} / ${total}`;
    $("nav-progress-pct").textContent = `${pct}%`;

    renderNavigator();
  }

  function renderNavigator() {
    const exam = state.activeExam;
    const grid = $("navigator-grid");
    if (!exam || !grid) return;

    grid.innerHTML = "";
    exam.questions.forEach((q, idx) => {
      const isAnswered = Boolean(exam.answers[q.id]);
      const isFlagged = Boolean(exam.flagged[q.id]);
      const isCurrent = exam.viewMode === "single" && exam.currentIndex === idx;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = String(q.displayNumber);
      btn.setAttribute("aria-label", `Go to question ${q.displayNumber}`);

      let classes = "relative h-10 rounded-lg text-sm font-mono font-semibold transition flex items-center justify-center ";
      if (isAnswered) {
        classes += "bg-redhat-600 text-white hover:bg-redhat-700 ";
      } else if (isFlagged) {
        classes += "bg-amber-100 text-amber-900 border border-amber-400 hover:bg-amber-200 ";
      } else {
        classes += "bg-slate-100 text-slate-700 border border-slate-200 hover:bg-slate-200 ";
      }
      if (isCurrent) {
        classes += "ring-2 ring-offset-2 ring-slate-900 ";
      }

      btn.className = classes;
      if (isFlagged && isAnswered) {
        const dot = document.createElement("span");
        dot.className = "absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-amber-400 border border-white";
        btn.appendChild(dot);
      }

      btn.addEventListener("click", () => {
        if (exam.viewMode === "single") {
          exam.currentIndex = idx;
          persistActiveExam();
          renderSingleQuestion();
          renderNavigator();
        } else {
          const target = $(`all-q-card-${q.id}`);
          if (target) target.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      });

      grid.appendChild(btn);
    });
  }

  function buildQuestionInnerHTML(q) {
    const exam = state.activeExam;
    const selected = exam.answers[q.id] || null;
    const isFlagged = Boolean(exam.flagged[q.id]);
    const marks = Number(exam.test.marks_per_question || 1);

    const optionsHtml = q.options
      .map((opt) => {
        const isSelected = selected === opt.valueKey;
        const baseClasses = isSelected
          ? "border-redhat-600 bg-redhat-50/70 ring-1 ring-redhat-600"
          : "border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50";
        const badgeClasses = isSelected
          ? "bg-redhat-600 text-white border-redhat-600"
          : "bg-slate-100 text-slate-700 border-slate-200";
        const optionTextClass = q.isCommandOptions ? "font-mono text-sm sm:text-[15px]" : "text-sm sm:text-base";

        return `
          <label class="flex items-start gap-3.5 p-4 rounded-xl border cursor-pointer transition select-none ${baseClasses}">
            <input
              type="radio"
              name="question-${escapeHtml(q.id)}"
              value="${escapeHtml(opt.valueKey)}"
              ${isSelected ? "checked" : ""}
              class="sr-only"
              data-q-id="${escapeHtml(q.id)}"
              data-val-key="${escapeHtml(opt.valueKey)}"
            >
            <span class="w-7 h-7 rounded-lg border text-xs font-bold flex items-center justify-center shrink-0 mt-0.5 transition ${badgeClasses}">
              ${escapeHtml(opt.displayKey)}
            </span>
            <span class="${optionTextClass} text-slate-800 break-words leading-relaxed pt-0.5">
              ${formatText(opt.text)}
            </span>
          </label>
        `;
      })
      .join("");

    return `
      <div class="flex flex-wrap items-center justify-between gap-2 mb-4">
        <div class="flex items-center gap-2">
          <span class="inline-flex items-center px-2.5 py-1 rounded-md bg-slate-100 text-slate-700 font-mono text-xs font-semibold">
            Question ${q.displayNumber} of ${exam.questions.length}
          </span>
          ${q.topic ? `<span class="px-2 py-0.5 rounded bg-slate-50 border border-slate-200 text-[11px] font-medium text-slate-600">${escapeHtml(q.topic)}</span>` : ""}
          ${isFlagged ? `<span class="px-2 py-0.5 rounded bg-amber-100 text-amber-800 text-[11px] font-semibold">Flagged</span>` : ""}
        </div>
        <span class="text-xs font-medium text-slate-400">${marks} ${marks === 1 ? "Mark" : "Marks"}</span>
      </div>
      <h3 class="text-base sm:text-lg font-semibold text-slate-900 leading-relaxed mb-6 whitespace-pre-line">
        ${formatText(q.question)}
      </h3>
      <div class="space-y-3">
        ${optionsHtml}
      </div>
    `;
  }

  function wireQuestionOptionHandlers(container) {
    container.querySelectorAll('input[type="radio"][data-q-id]').forEach((radio) => {
      radio.addEventListener("change", () => {
        const qId = radio.getAttribute("data-q-id");
        const valKey = radio.getAttribute("data-val-key");
        selectStudentAnswer(qId, valKey);
      });
    });
  }

  function renderSingleQuestion() {
    const exam = state.activeExam;
    if (!exam) return;
    const q = exam.questions[exam.currentIndex];
    const container = $("single-question-container");
    container.innerHTML = buildQuestionInnerHTML(q);
    wireQuestionOptionHandlers(container);

    $("view-status-label").textContent = `Question ${q.displayNumber} of ${exam.questions.length}`;
    $("btn-prev").disabled = exam.currentIndex === 0;
    $("btn-next").disabled = exam.currentIndex === exam.questions.length - 1;
    $("btn-flag-question").textContent = exam.flagged[q.id] ? "Unflag Question" : "Flag for Review";
  }

  function renderAllQuestions() {
    const exam = state.activeExam;
    if (!exam) return;
    const container = $("all-questions-container");
    container.innerHTML = exam.questions
      .map(
        (q) => `
          <div id="all-q-card-${escapeHtml(q.id)}" class="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 sm:p-8">
            ${buildQuestionInnerHTML(q)}
          </div>
        `
      )
      .join("");
    wireQuestionOptionHandlers(container);
    $("view-status-label").textContent = `Viewing All ${exam.questions.length} Questions`;
  }

  function selectStudentAnswer(questionId, valueKey) {
    const exam = state.activeExam;
    if (!exam) return;
    exam.answers[questionId] = valueKey;
    persistActiveExam();
    updateExamProgress();

    if (exam.viewMode === "single") {
      renderSingleQuestion();
    } else {
      const card = $(`all-q-card-${questionId}`);
      const q = exam.questions.find((item) => item.id === questionId);
      if (card && q) {
        card.innerHTML = buildQuestionInnerHTML(q);
        wireQuestionOptionHandlers(card);
      }
    }
  }

  function setExamViewMode(mode) {
    const exam = state.activeExam;
    if (!exam) return;
    exam.viewMode = mode;
    persistActiveExam();

    const singleContainer = $("single-question-container");
    const singleControls = $("single-nav-controls");
    const allContainer = $("all-questions-container");
    const btnSingle = $("btn-view-single");
    const btnAll = $("btn-view-all");

    if (mode === "single") {
      singleContainer.classList.remove("hidden");
      singleControls.classList.remove("hidden");
      allContainer.classList.add("hidden");
      btnSingle.className = "px-3 py-1 text-xs font-semibold rounded-md bg-white text-slate-900 shadow-sm transition";
      btnAll.className = "px-3 py-1 text-xs font-semibold rounded-md text-slate-600 hover:text-slate-900 transition";
      renderSingleQuestion();
    } else {
      singleContainer.classList.add("hidden");
      singleControls.classList.add("hidden");
      allContainer.classList.remove("hidden");
      btnAll.className = "px-3 py-1 text-xs font-semibold rounded-md bg-white text-slate-900 shadow-sm transition";
      btnSingle.className = "px-3 py-1 text-xs font-semibold rounded-md text-slate-600 hover:text-slate-900 transition";
      renderAllQuestions();
    }
    renderNavigator();
  }

  function openSubmitModal() {
    const exam = state.activeExam;
    if (!exam) return;
    const answeredCount = Object.keys(exam.answers).length;
    const unansweredCount = exam.questions.length - answeredCount;
    const flaggedCount = Object.values(exam.flagged).filter(Boolean).length;

    $("modal-summary-text").textContent = `You have answered ${answeredCount} out of ${exam.questions.length} questions. Once submitted, your answers cannot be edited.`;

    const warningBox = $("modal-warning-box");
    const parts = [];
    if (unansweredCount > 0) {
      parts.push(`${unansweredCount} unanswered ${unansweredCount === 1 ? "question" : "questions"}`);
    }
    if (flaggedCount > 0) {
      parts.push(`${flaggedCount} flagged ${flaggedCount === 1 ? "question" : "questions"}`);
    }
    if (parts.length > 0) {
      warningBox.classList.remove("hidden");
      $("modal-warning-text").textContent = `Heads up: You still have ${parts.join(" and ")}.`;
    } else {
      warningBox.classList.add("hidden");
    }
    $("submit-modal").classList.remove("hidden");
  }

  function closeSubmitModal() {
    $("submit-modal").classList.add("hidden");
  }

  async function submitAndGradeTest() {
    if (state.submitting || !state.activeExam) return;
    state.submitting = true;
    closeSubmitModal();
    stopExamTimer();

    const exam = state.activeExam;
    const confirmBtn = $("btn-confirm-submit");
    confirmBtn.disabled = true;

    try {
      const result = await window.RedHatApi.submitTest(exam.test.id, {
        studentName: exam.studentName,
        studentIdentifier: exam.studentIdentifier,
        testDate: exam.testDate,
        elapsedSeconds: exam.elapsedSeconds,
        answers: exam.answers,
        questionOrder: exam.questions.map((q) => q.id)
      });

      state.lastResult = result;
      state.activeExam = null;
      sessionStorage.removeItem(SESSION_BACKUP_KEY);
      renderResultsScreen();
      showScreen("results");
    } catch (err) {
      showToast(err.message || "Failed to submit test.", "error");
      startExamTimer();
    } finally {
      state.submitting = false;
      confirmBtn.disabled = false;
    }
  }

  // =========================================================
  // RESULTS SCREEN
  // =========================================================
  function renderResultsScreen() {
    const r = state.lastResult;
    if (!r) return;

    $("res-test-subtitle").textContent = `${r.track ? r.track + " — " : ""}${r.testTitle}`;
    $("res-student-name").textContent = r.studentName;
    const idPill = $("res-student-id-pill");
    if (r.studentIdentifier) {
      idPill.textContent = r.studentIdentifier;
      idPill.classList.remove("hidden");
    } else {
      idPill.classList.add("hidden");
    }

    $("res-date").textContent = r.testDate;
    $("res-time").textContent = formatTime(r.elapsedSeconds);
    $("res-marks").textContent = `${r.score} / ${r.totalMarks}`;
    $("res-percentage").textContent = `${r.percentage}%`;
    $("res-correct").textContent = String(r.correctCount);
    $("res-incorrect").textContent = String(r.incorrectCount);
    $("res-unanswered").textContent = String(r.unansweredCount);

    if (r.showAnswersImmediately && Array.isArray(r.review)) {
      $("res-answers-held-notice").classList.add("hidden");
      $("res-review-section").classList.remove("hidden");
      $("tab-all-count").textContent = String(r.totalQuestions);
      $("tab-incorrect-count").textContent = String(r.incorrectCount + r.unansweredCount);
      $("tab-correct-count").textContent = String(r.correctCount);

      state.reviewFilter = "all";
      updateReviewFilterButtons();
      renderReviewList(r.review, $("review-list"), state.reviewFilter, r.marksPerQuestion);
    } else {
      $("res-answers-held-notice").classList.remove("hidden");
      $("res-review-section").classList.add("hidden");
    }
  }

  function updateReviewFilterButtons() {
    document.querySelectorAll(".review-filter-btn").forEach((btn) => {
      const f = btn.getAttribute("data-filter");
      btn.className =
        f === state.reviewFilter
          ? "review-filter-btn px-4 py-1.5 rounded-lg text-sm font-semibold bg-slate-900 text-white transition"
          : "review-filter-btn px-4 py-1.5 rounded-lg text-sm font-semibold text-slate-600 hover:text-slate-900 transition";
    });
  }

  function renderReviewList(items, containerEl, filter = "all", marksPerQuestion = 1) {
    const filtered = items.filter((item) => {
      const isCorrect = item.userAnswer === item.correctOption;
      if (filter === "correct") return isCorrect;
      if (filter === "incorrect") return !isCorrect;
      return true;
    });

    if (filtered.length === 0) {
      containerEl.innerHTML = `<div class="bg-white rounded-2xl border border-slate-200 p-8 text-center text-slate-500 text-sm">No questions match this filter.</div>`;
      return;
    }

    const keys = ["A", "B", "C", "D"];
    containerEl.innerHTML = filtered
      .map((item) => {
        const isCorrect = item.userAnswer === item.correctOption;
        let statusBadge = "";
        if (isCorrect) {
          statusBadge = `<span class="px-2.5 py-1 rounded-md bg-emerald-100 text-emerald-800 text-xs font-semibold">Correct (+${marksPerQuestion})</span>`;
        } else if (!item.userAnswer) {
          statusBadge = `<span class="px-2.5 py-1 rounded-md bg-slate-200 text-slate-700 text-xs font-semibold">Unanswered (0)</span>`;
        } else {
          statusBadge = `<span class="px-2.5 py-1 rounded-md bg-red-100 text-red-800 text-xs font-semibold">Incorrect (0)</span>`;
        }

        const optsHtml = keys
          .map((key) => {
            const isThisCorrect = key === item.correctOption;
            const isUserChoice = key === item.userAnswer;
            let rowClass = "border-slate-200 bg-white text-slate-700";
            let badgeClass = "bg-slate-100 text-slate-600 border-slate-200";
            let tagHtml = "";

            if (isThisCorrect && isUserChoice) {
              rowClass = "border-emerald-500 bg-emerald-50/70 text-emerald-950 font-medium";
              badgeClass = "bg-emerald-600 text-white border-emerald-600";
              tagHtml = `<span class="ml-auto text-xs font-semibold text-emerald-700 shrink-0">Your Answer (Correct)</span>`;
            } else if (isThisCorrect) {
              rowClass = "border-emerald-500 bg-emerald-50/70 text-emerald-950 font-medium";
              badgeClass = "bg-emerald-600 text-white border-emerald-600";
              tagHtml = `<span class="ml-auto text-xs font-semibold text-emerald-700 shrink-0">Correct Answer</span>`;
            } else if (isUserChoice) {
              rowClass = "border-red-400 bg-red-50/70 text-red-950 font-medium";
              badgeClass = "bg-red-600 text-white border-red-600";
              tagHtml = `<span class="ml-auto text-xs font-semibold text-red-700 shrink-0">Your Answer</span>`;
            }

            const optFont = item.isCommandOptions ? "font-mono text-xs sm:text-sm" : "text-sm";
            return `
              <div class="flex items-start sm:items-center gap-3 p-3 rounded-xl border ${rowClass}">
                <span class="w-6 h-6 rounded-md border text-xs font-bold flex items-center justify-center shrink-0 ${badgeClass}">${key}</span>
                <span class="${optFont} break-words">${formatText(item.options[key])}</span>
                ${tagHtml}
              </div>
            `;
          })
          .join("");

        const expHtml = item.explanation
          ? `<div class="mt-3 p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700"><span class="font-bold text-slate-900">Explanation:</span> ${formatText(item.explanation)}</div>`
          : "";

        return `
          <div class="bg-white rounded-2xl border border-slate-200 shadow-xs p-5 sm:p-6 print-break-avoid">
            <div class="flex items-center justify-between gap-2 mb-3">
              <div class="flex items-center gap-2">
                <span class="font-mono text-xs font-bold text-slate-500 uppercase">Question ${item.displayNumber}</span>
                ${item.topic ? `<span class="px-2 py-0.5 rounded bg-slate-100 text-slate-600 text-[11px] font-medium">${escapeHtml(item.topic)}</span>` : ""}
              </div>
              ${statusBadge}
            </div>
            <p class="text-sm sm:text-base font-semibold text-slate-900 leading-relaxed mb-4 whitespace-pre-line">${formatText(item.question)}</p>
            <div class="space-y-2">${optsHtml}</div>
            ${expHtml}
          </div>
        `;
      })
      .join("");
  }

  function resetForNextStudent() {
    stopExamTimer();
    state.activeExam = null;
    state.lastResult = null;
    sessionStorage.removeItem(SESSION_BACKUP_KEY);

    $("student-name").value = "";
    $("student-identifier").value = "";
    $("start-error").classList.add("hidden");
    setTodayDate();
    loadPublishedTests();
    showScreen("start");
    $("student-name").focus();
  }

  // =========================================================
  // TEACHER AUTHENTICATION
  // =========================================================
  function openTeacherLoginModal() {
    $("teacher-login-error").classList.add("hidden");
    $("login-teacher-password").value = "";
    if (!$("login-teacher-id").value) {
      $("login-teacher-id").value = "teacher";
    }
    $("teacher-login-modal").classList.remove("hidden");
    $("login-teacher-password").focus();
  }

  function closeTeacherLoginModal() {
    $("teacher-login-modal").classList.add("hidden");
  }

  async function handleTeacherLogin(e) {
    e.preventDefault();
    const teacherId = $("login-teacher-id").value.trim();
    const password = $("login-teacher-password").value;
    const errEl = $("teacher-login-error");
    const btn = $("btn-teacher-login-submit");

    errEl.classList.add("hidden");
    btn.disabled = true;

    try {
      const res = await window.RedHatApi.login(teacherId, password);
      state.teacher.authenticated = true;
      state.teacher.teacherId = res.teacherId || teacherId;
      state.teacher.usingDefaultPassword = Boolean(res.usingDefaultPassword);
      updateTeacherNavUI();
      closeTeacherLoginModal();
      showToast("Signed in to Red Hat Teacher Studio", "success");
      await openTeacherStudio();
    } catch (err) {
      errEl.textContent = err.message || "Invalid Teacher ID or Password.";
      errEl.classList.remove("hidden");
    } finally {
      btn.disabled = false;
    }
  }

  async function handleTeacherLogout() {
    await window.RedHatApi.logout();
    state.teacher.authenticated = false;
    state.teacher.usingDefaultPassword = false;
    updateTeacherNavUI();
    showToast("Logged out from Teacher Studio", "info");
    await loadPublishedTests();
    showScreen("start");
  }

  // =========================================================
  // TEACHER STUDIO — TABS & TESTS MANAGEMENT
  // =========================================================
  async function openTeacherStudio(preferredTab) {
    if (!state.teacher.authenticated) {
      openTeacherLoginModal();
      return;
    }
    showScreen("teacher");
    await refreshTeacherTests();
    switchTeacherTab(preferredTab || state.teacher.activeTab || "tests");
  }

  function switchTeacherTab(tab) {
    state.teacher.activeTab = tab;
    document.querySelectorAll(".teacher-tab-btn").forEach((btn) => {
      const isMe = btn.getAttribute("data-teacher-tab") === tab;
      btn.className = isMe
        ? "teacher-tab-btn px-3.5 py-2 rounded-lg text-xs sm:text-sm font-semibold bg-white text-slate-900 shadow-xs transition"
        : "teacher-tab-btn px-3.5 py-2 rounded-lg text-xs sm:text-sm font-semibold text-slate-600 hover:text-slate-900 transition";
    });

    ["tests", "designer", "attempts", "settings"].forEach((name) => {
      $(`teacher-tab-${name}`).classList.toggle("hidden", name !== tab);
    });

    if (tab === "designer") {
      loadDesignerForSelectedTest();
    } else if (tab === "attempts") {
      refreshAttemptsTab();
    }
  }

  async function refreshTeacherTests() {
    try {
      const res = await window.RedHatApi.adminListTests();
      state.teacher.tests = res.tests || [];
      if (!state.teacher.editingTestId || !state.teacher.tests.some((t) => t.id === state.teacher.editingTestId)) {
        state.teacher.editingTestId = state.teacher.tests[0]?.id || null;
      }
      renderTeacherTestsGrid();
      populateDesignerTestSelector();
      populateAttemptsTestFilter();
    } catch (err) {
      if (err.status === 401) {
        state.teacher.authenticated = false;
        updateTeacherNavUI();
        openTeacherLoginModal();
      } else {
        showToast(err.message || "Failed to load test papers", "error");
      }
    }
  }

  function renderTeacherTestsGrid() {
    const grid = $("teacher-tests-grid");
    const tests = state.teacher.tests;
    if (tests.length === 0) {
      grid.innerHTML = `<div class="col-span-full bg-white rounded-2xl border border-dashed border-slate-300 p-10 text-center text-slate-500 text-sm">No Red Hat test papers yet. Click <strong>New Red Hat Test Paper</strong> to design your first paper.</div>`;
      return;
    }

    const statusStyles = {
      published: "bg-emerald-100 text-emerald-800",
      draft: "bg-amber-100 text-amber-800",
      archived: "bg-slate-200 text-slate-700"
    };

    grid.innerHTML = tests
      .map((t) => {
        const qCount = Number(t.question_count || 0);
        const attCount = Number(t.attempt_count || 0);
        const durationLabel = t.duration_minutes > 0 ? `${t.duration_minutes} mins` : "Untimed";
        return `
          <div class="bg-white rounded-2xl border border-slate-200 shadow-xs p-5 flex flex-col justify-between gap-4">
            <div class="space-y-2.5">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="flex items-center gap-2">
                  <span class="px-2.5 py-0.5 rounded bg-slate-900 text-white text-[11px] font-bold uppercase tracking-wider">${escapeHtml(t.track)}</span>
                  <span class="px-2.5 py-0.5 rounded-full text-[11px] font-semibold capitalize ${statusStyles[t.status] || statusStyles.draft}">${escapeHtml(t.status)}</span>
                  ${t.is_featured ? `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-redhat-50 text-redhat-700 border border-redhat-200">Default Active</span>` : ""}
                </div>
                <span class="text-xs font-mono text-slate-500">${qCount} Qs • ${attCount} Submissions</span>
              </div>

              <div>
                <h3 class="text-base font-bold text-slate-900">${escapeHtml(t.title)}</h3>
                <p class="text-xs text-slate-500 mt-0.5">${escapeHtml(t.subtitle || "Red Hat Objective Exam")}</p>
              </div>

              <div class="flex flex-wrap gap-3 text-xs text-slate-600 pt-1">
                <span>Marks/Q: <strong class="text-slate-800">${t.marks_per_question}</strong></span>
                <span>•</span>
                <span>Duration: <strong class="text-slate-800">${durationLabel}</strong></span>
                <span>•</span>
                <span>Answer Key: <strong class="text-slate-800">${t.show_answers_immediately ? "Immediate" : "Hidden"}</strong></span>
              </div>
            </div>

            <div class="flex flex-wrap items-center gap-2 pt-3 border-t border-slate-100">
              <button type="button" data-action="design" data-id="${escapeHtml(t.id)}" class="px-3.5 py-2 rounded-xl bg-redhat-600 hover:bg-redhat-700 text-white text-xs font-semibold transition">
                Design Questions
              </button>
              <button type="button" data-action="toggle-status" data-id="${escapeHtml(t.id)}" class="px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 transition">
                ${t.status === "published" ? "Move to Draft" : "Publish Live"}
              </button>
              ${!t.is_featured ? `<button type="button" data-action="feature" data-id="${escapeHtml(t.id)}" class="px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 transition">Set Default</button>` : ""}
              <button type="button" data-action="duplicate" data-id="${escapeHtml(t.id)}" class="px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 transition">
                Duplicate
              </button>
              <button type="button" data-action="edit" data-id="${escapeHtml(t.id)}" class="px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 transition">
                Settings
              </button>
              <button type="button" data-action="delete" data-id="${escapeHtml(t.id)}" class="ml-auto px-3 py-2 rounded-xl text-xs font-semibold text-red-600 hover:bg-red-50 transition">
                Delete
              </button>
            </div>
          </div>
        `;
      })
      .join("");

    grid.querySelectorAll("button[data-action]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const action = btn.getAttribute("data-action");
        const id = btn.getAttribute("data-id");
        const test = state.teacher.tests.find((x) => x.id === id);
        if (!test) return;

        if (action === "design") {
          state.teacher.editingTestId = id;
          switchTeacherTab("designer");
        } else if (action === "edit") {
          openTestMetaModal(test);
        } else if (action === "toggle-status") {
          const nextStatus = test.status === "published" ? "draft" : "published";
          await window.RedHatApi.adminUpdateTest(id, { status: nextStatus });
          showToast(`Test moved to ${nextStatus}.`, "success");
          await refreshTeacherTests();
          await loadPublishedTests();
        } else if (action === "feature") {
          await window.RedHatApi.adminUpdateTest(id, { is_featured: 1, status: "published" });
          showToast("Set as default active test for students.", "success");
          await refreshTeacherTests();
          await loadPublishedTests();
        } else if (action === "duplicate") {
          const res = await window.RedHatApi.adminDuplicateTest(id);
          state.teacher.editingTestId = res.test.id;
          showToast("Test duplicated as draft.", "success");
          await refreshTeacherTests();
        } else if (action === "delete") {
          if (!confirm(`Delete "${test.title}" and all its questions & student submissions?`)) return;
          await window.RedHatApi.adminDeleteTest(id);
          showToast("Test paper deleted.", "info");
          await refreshTeacherTests();
          await loadPublishedTests();
        }
      });
    });
  }

  function openTestMetaModal(testObj = null) {
    $("test-meta-modal-title").textContent = testObj ? "Edit Test Paper Settings" : "Create New Red Hat Test Paper";
    $("tm-id").value = testObj ? testObj.id : "";
    $("tm-title").value = testObj ? testObj.title : "";
    $("tm-track").value = testObj ? testObj.track : "RH124";
    $("tm-subtitle").value = testObj ? testObj.subtitle : "RHCSA Preparation — Objective Test Paper";
    $("tm-description").value = testObj ? testObj.description : "";
    $("tm-marks").value = testObj ? String(testObj.marks_per_question || 1) : "1";
    $("tm-duration").value = testObj ? String(testObj.duration_minutes || 0) : "0";
    $("tm-status").value = testObj ? testObj.status : "published";
    $("tm-featured").checked = testObj ? Boolean(testObj.is_featured) : false;
    $("tm-show-answers").checked = testObj ? Boolean(testObj.show_answers_immediately) : true;
    $("tm-shuffle-q").checked = testObj ? Boolean(testObj.shuffle_questions) : false;
    $("tm-shuffle-opt").checked = testObj ? Boolean(testObj.shuffle_options) : false;

    $("test-meta-modal").classList.remove("hidden");
    $("tm-title").focus();
  }

  function closeTestMetaModal() {
    $("test-meta-modal").classList.add("hidden");
  }

  async function saveTestMetaForm(e) {
    e.preventDefault();
    const id = $("tm-id").value;
    const payload = {
      title: $("tm-title").value.trim(),
      track: $("tm-track").value,
      subtitle: $("tm-subtitle").value.trim(),
      description: $("tm-description").value.trim(),
      marks_per_question: Number($("tm-marks").value || 1),
      duration_minutes: Number($("tm-duration").value || 0),
      status: $("tm-status").value,
      is_featured: $("tm-featured").checked,
      show_answers_immediately: $("tm-show-answers").checked,
      shuffle_questions: $("tm-shuffle-q").checked,
      shuffle_options: $("tm-shuffle-opt").checked
    };

    try {
      if (id) {
        await window.RedHatApi.adminUpdateTest(id, payload);
        showToast("Test paper settings updated.", "success");
      } else {
        const res = await window.RedHatApi.adminCreateTest(payload);
        state.teacher.editingTestId = res.test.id;
        showToast("New Red Hat test paper created! Now add or paste questions.", "success");
      }
      closeTestMetaModal();
      await refreshTeacherTests();
      await loadPublishedTests();
      if (!id) switchTeacherTab("designer");
      else if (state.teacher.activeTab === "designer") await loadDesignerForSelectedTest();
    } catch (err) {
      showToast(err.message || "Failed to save test settings", "error");
    }
  }

  // =========================================================
  // QUESTION DESIGNER (SMART PASTE + MANUAL WRITER + PAPER BANK)
  // =========================================================
  function populateDesignerTestSelector() {
    const sel = $("designer-test-select");
    sel.innerHTML = state.teacher.tests
      .map((t) => `<option value="${escapeHtml(t.id)}">[${escapeHtml(t.track)}] ${escapeHtml(t.title)} (${t.question_count || 0} Qs)</option>`)
      .join("");
    if (state.teacher.editingTestId) {
      sel.value = state.teacher.editingTestId;
    }
  }

  async function loadDesignerForSelectedTest() {
    const testId = state.teacher.editingTestId || $("designer-test-select").value;
    if (!testId) return;
    state.teacher.editingTestId = testId;
    $("designer-test-select").value = testId;

    try {
      const data = await window.RedHatApi.adminGetTest(testId);
      state.teacher.editingTestMeta = data.test;
      state.teacher.questions = data.questions || [];

      const pill = $("designer-test-status-pill");
      pill.textContent = data.test.status.charAt(0).toUpperCase() + data.test.status.slice(1);
      pill.className =
        data.test.status === "published"
          ? "px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800"
          : "px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-100 text-amber-800";

      renderDesignerQuestionsList();
    } catch (err) {
      showToast(err.message || "Failed to load test questions", "error");
    }
  }

  function switchComposerMode(mode) {
    state.teacher.composerMode = mode;
    document.querySelectorAll(".composer-mode-btn").forEach((btn) => {
      const active = btn.getAttribute("data-composer-mode") === mode;
      btn.className = active
        ? "composer-mode-btn px-4 py-2.5 text-sm font-semibold border-b-2 border-redhat-600 text-redhat-600 transition"
        : "composer-mode-btn px-4 py-2.5 text-sm font-semibold border-b-2 border-transparent text-slate-500 hover:text-slate-800 transition";
    });
    $("composer-paste-panel").classList.toggle("hidden", mode !== "paste");
    $("composer-manual-panel").classList.toggle("hidden", mode !== "manual");
  }

  // --- SMART PASTE AUTO-DETECTION ---
  function runSmartPasteDetection() {
    const raw = $("smart-paste-input").value;
    const result = window.RedHatMcqParser.parseMcqText(raw);
    state.teacher.parsedMcqs = result.items;
    renderParsedMcqsPreview();
  }

  function recomputeParsedItemStatus(item) {
    const hasQ = Boolean(item.question_text && item.question_text.trim());
    const hasOpts = ["A", "B", "C", "D"].every((k) => Boolean(item[`option_${k.toLowerCase()}`]?.trim()));
    const hasAns = ["A", "B", "C", "D"].includes(item.correct_option);
    item.warnings = [];
    if (!hasQ) item.warnings.push("Question text is empty");
    if (!hasOpts) item.warnings.push("All 4 options (A–D) must be filled");
    if (!hasAns) item.warnings.push("Select correct answer (A/B/C/D)");

    if (!hasQ || !hasOpts) item.status = "incomplete";
    else if (!hasAns) item.status = "needs_answer";
    else item.status = "ready";
  }

  function renderParsedMcqsPreview() {
    const items = state.teacher.parsedMcqs;
    const listEl = $("paste-preview-list");
    const statsBar = $("paste-stats-bar");
    const importBtn = $("btn-import-ready-mcqs");

    if (items.length === 0) {
      statsBar.textContent = "Paste text on the left to auto-detect MCQs";
      importBtn.disabled = true;
      importBtn.textContent = "Add Ready MCQs to Paper";
      listEl.innerHTML = `
        <div class="border border-dashed border-slate-300 rounded-2xl p-8 text-center text-sm text-slate-400">
          Detected questions, options (A–D), and answers will appear here for quick review before adding to the test.
        </div>
      `;
      return;
    }

    const readyCount = items.filter((i) => i.status === "ready").length;
    const needsAnsCount = items.filter((i) => i.status === "needs_answer").length;
    const incompleteCount = items.filter((i) => i.status === "incomplete").length;

    statsBar.innerHTML = `
      <span class="text-slate-900">Detected ${items.length}</span>
      <span class="mx-1.5 text-slate-300">•</span>
      <span class="text-emerald-700">${readyCount} Ready</span>
      ${needsAnsCount ? `<span class="mx-1.5 text-slate-300">•</span><span class="text-amber-700">${needsAnsCount} Needs Answer</span>` : ""}
      ${incompleteCount ? `<span class="mx-1.5 text-slate-300">•</span><span class="text-red-700">${incompleteCount} Incomplete</span>` : ""}
    `;
    importBtn.disabled = readyCount === 0;
    importBtn.textContent = `Add ${readyCount} Ready ${readyCount === 1 ? "Question" : "Questions"}`;

    listEl.innerHTML = items
      .map((item, idx) => {
        const badge =
          item.status === "ready"
            ? `<span class="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[11px] font-bold">Ready</span>`
            : item.status === "needs_answer"
              ? `<span class="px-2 py-0.5 rounded bg-amber-100 text-amber-800 text-[11px] font-bold">Pick Answer</span>`
              : `<span class="px-2 py-0.5 rounded bg-red-100 text-red-800 text-[11px] font-bold">Incomplete</span>`;

        const optRows = ["A", "B", "C", "D"]
          .map((k) => {
            const val = item[`option_${k.toLowerCase()}`] || "";
            const isCorrect = item.correct_option === k;
            const btnClass = isCorrect
              ? "bg-emerald-600 text-white border-emerald-600"
              : "bg-white text-slate-600 border-slate-300 hover:border-emerald-500";
            return `
              <div class="flex items-center gap-1.5">
                <button type="button" data-parsed-ans="${idx}:${k}" title="Mark ${k} as correct" class="w-7 h-7 rounded-lg border text-xs font-bold shrink-0 transition ${btnClass}">
                  ${k}
                </button>
                <input type="text" data-parsed-field="${idx}:option_${k.toLowerCase()}" value="${escapeHtml(val)}" placeholder="Option ${k}" class="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-mono bg-slate-50 focus:bg-white focus:outline-none focus:ring-1 focus:ring-redhat-600">
              </div>
            `;
          })
          .join("");

        return `
          <div class="border border-slate-200 rounded-xl p-4 bg-white shadow-xs space-y-3" data-parsed-card="${idx}">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-2">
                <span class="font-mono text-xs font-bold text-slate-500">#${idx + 1}</span>
                ${badge}
                ${item.warnings.length ? `<span class="text-[11px] text-amber-700">${escapeHtml(item.warnings[0])}</span>` : ""}
              </div>
              <button type="button" data-parsed-remove="${idx}" class="text-xs font-semibold text-slate-400 hover:text-red-600 transition">Remove</button>
            </div>

            <textarea rows="2" data-parsed-field="${idx}:question_text" class="w-full p-2.5 rounded-lg border border-slate-200 text-xs sm:text-sm font-medium text-slate-900 bg-slate-50 focus:bg-white focus:outline-none focus:ring-1 focus:ring-redhat-600">${escapeHtml(item.question_text)}</textarea>

            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">${optRows}</div>

            <div class="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
              <label class="inline-flex items-center gap-1.5 text-slate-600 cursor-pointer">
                <input type="checkbox" data-parsed-cmd="${idx}" ${item.is_command_options ? "checked" : ""} class="rounded border-slate-300 text-redhat-600">
                <span>Monospace options</span>
              </label>
              <div class="flex items-center gap-2">
                <input type="text" data-parsed-field="${idx}:topic" value="${escapeHtml(item.topic)}" placeholder="Topic (optional)" class="px-2 py-1 rounded border border-slate-200 text-xs w-32">
                <input type="text" data-parsed-field="${idx}:explanation" value="${escapeHtml(item.explanation)}" placeholder="Explanation (optional)" class="px-2 py-1 rounded border border-slate-200 text-xs w-44">
              </div>
            </div>
          </div>
        `;
      })
      .join("");

    // Bind inline editor events inside parsed preview cards
    listEl.querySelectorAll("[data-parsed-ans]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const [idxStr, letter] = btn.getAttribute("data-parsed-ans").split(":");
        const item = state.teacher.parsedMcqs[Number(idxStr)];
        if (!item) return;
        item.correct_option = letter;
        recomputeParsedItemStatus(item);
        renderParsedMcqsPreview();
      });
    });

    listEl.querySelectorAll("[data-parsed-remove]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.getAttribute("data-parsed-remove"));
        state.teacher.parsedMcqs.splice(idx, 1);
        renderParsedMcqsPreview();
      });
    });

    listEl.querySelectorAll("[data-parsed-cmd]").forEach((chk) => {
      chk.addEventListener("change", () => {
        const idx = Number(chk.getAttribute("data-parsed-cmd"));
        if (state.teacher.parsedMcqs[idx]) {
          state.teacher.parsedMcqs[idx].is_command_options = chk.checked;
        }
      });
    });

    listEl.querySelectorAll("[data-parsed-field]").forEach((input) => {
      input.addEventListener("input", () => {
        const [idxStr, field] = input.getAttribute("data-parsed-field").split(":");
        const item = state.teacher.parsedMcqs[Number(idxStr)];
        if (!item) return;
        item[field] = input.value;
        const prevStatus = item.status;
        recomputeParsedItemStatus(item);
        if (prevStatus !== item.status) {
          // Update stats bar & import button without stealing focus from input
          const readyCount2 = state.teacher.parsedMcqs.filter((i) => i.status === "ready").length;
          $("btn-import-ready-mcqs").disabled = readyCount2 === 0;
          $("btn-import-ready-mcqs").textContent = `Add ${readyCount2} Ready ${readyCount2 === 1 ? "Question" : "Questions"}`;
        }
      });
    });
  }

  async function importReadyParsedMcqs() {
    const testId = state.teacher.editingTestId;
    if (!testId) return;

    const ready = state.teacher.parsedMcqs.filter((i) => i.status === "ready");
    if (ready.length === 0) {
      showToast("No ready MCQs to import. Ensure all 4 options and an answer are set.", "error");
      return;
    }

    const replaceExisting = $("chk-replace-existing").checked;
    if (replaceExisting && state.teacher.questions.length > 0) {
      if (!confirm(`Replace all ${state.teacher.questions.length} existing questions in this test paper with these ${ready.length} new questions?`)) {
        return;
      }
    }

    const btn = $("btn-import-ready-mcqs");
    btn.disabled = true;

    try {
      const payload = ready.map((q) => ({
        question_text: q.question_text.trim(),
        option_a: q.option_a.trim(),
        option_b: q.option_b.trim(),
        option_c: q.option_c.trim(),
        option_d: q.option_d.trim(),
        correct_option: q.correct_option,
        is_command_options: q.is_command_options,
        topic: q.topic.trim(),
        explanation: q.explanation.trim()
      }));

      await window.RedHatApi.adminBulkImportQuestions(testId, payload, replaceExisting);
      showToast(`Added ${ready.length} MCQs to test paper!`, "success");
      $("smart-paste-input").value = "";
      $("chk-replace-existing").checked = false;
      state.teacher.parsedMcqs = [];
      renderParsedMcqsPreview();
      await refreshTeacherTests();
      await loadDesignerForSelectedTest();
      await loadPublishedTests();
    } catch (err) {
      showToast(err.message || "Failed to import questions", "error");
    } finally {
      btn.disabled = false;
    }
  }

  // --- MANUAL QUESTION WRITER ---
  function updateManualCorrectButtons() {
    document.querySelectorAll(".mq-correct-btn").forEach((btn) => {
      const letter = btn.getAttribute("data-mq-correct");
      const active = letter === state.teacher.manualCorrect;
      btn.className = active
        ? "mq-correct-btn w-10 h-10 rounded-xl border border-emerald-600 bg-emerald-600 font-bold text-sm text-white shadow-xs transition shrink-0"
        : "mq-correct-btn w-10 h-10 rounded-xl border border-slate-300 bg-slate-100 font-bold text-sm text-slate-700 hover:border-emerald-500 transition shrink-0";
    });
  }

  function updateManualPreviewAndCmdHint() {
    const qText = $("mq-question").value;
    const previewBox = $("mq-live-preview-box");
    if (qText.includes("`")) {
      previewBox.classList.remove("hidden");
      $("mq-live-preview-text").innerHTML = formatText(qText);
    } else {
      previewBox.classList.add("hidden");
    }

    if (!state.teacher.manualCommandAutoTouched) {
      const isCmd = window.RedHatMcqParser.detectCommandOptions({
        A: $("mq-opt-a").value,
        B: $("mq-opt-b").value,
        C: $("mq-opt-c").value,
        D: $("mq-opt-d").value
      });
      $("mq-is-command").checked = isCmd;
    }
  }

  function wrapSelectedTextInBackticks() {
    const ta = $("mq-question");
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    if (start === end) {
      const pos = start;
      ta.value = ta.value.slice(0, pos) + "`command`" + ta.value.slice(pos);
      ta.focus();
      ta.setSelectionRange(pos + 1, pos + 8);
    } else {
      const selected = ta.value.slice(start, end);
      ta.value = ta.value.slice(0, start) + "`" + selected + "`" + ta.value.slice(end);
      ta.focus();
      ta.setSelectionRange(end + 2, end + 2);
    }
    updateManualPreviewAndCmdHint();
  }

  function resetManualForm() {
    $("manual-question-form").reset();
    state.teacher.manualCorrect = "B";
    state.teacher.manualCommandAutoTouched = false;
    updateManualCorrectButtons();
    updateManualPreviewAndCmdHint();
  }

  async function saveManualQuestion(e) {
    e.preventDefault();
    const testId = state.teacher.editingTestId;
    if (!testId) return;

    const payload = {
      question_text: $("mq-question").value.trim(),
      option_a: $("mq-opt-a").value.trim(),
      option_b: $("mq-opt-b").value.trim(),
      option_c: $("mq-opt-c").value.trim(),
      option_d: $("mq-opt-d").value.trim(),
      correct_option: state.teacher.manualCorrect,
      is_command_options: $("mq-is-command").checked,
      topic: $("mq-topic").value.trim(),
      explanation: $("mq-explanation").value.trim()
    };

    try {
      await window.RedHatApi.adminAddQuestion(testId, payload);
      showToast("Question added to paper!", "success");
      resetManualForm();
      $("mq-question").focus();
      await refreshTeacherTests();
      await loadDesignerForSelectedTest();
      await loadPublishedTests();
    } catch (err) {
      showToast(err.message || "Failed to save question", "error");
    }
  }

  // --- EXISTING QUESTIONS LIST IN DESIGNER ---
  function renderDesignerQuestionsList() {
    const listEl = $("designer-questions-list");
    const query = ($("designer-search-input").value || "").trim().toLowerCase();
    const allQs = state.teacher.questions;
    $("designer-q-count").textContent = String(allQs.length);

    const filtered = query
      ? allQs.filter(
          (q) =>
            q.question_text.toLowerCase().includes(query) ||
            (q.topic || "").toLowerCase().includes(query) ||
            q.option_a.toLowerCase().includes(query) ||
            q.option_b.toLowerCase().includes(query) ||
            q.option_c.toLowerCase().includes(query) ||
            q.option_d.toLowerCase().includes(query)
        )
      : allQs;

    if (filtered.length === 0) {
      listEl.innerHTML = `<div class="border border-dashed border-slate-300 rounded-2xl p-8 text-center text-sm text-slate-500">${allQs.length === 0 ? "No questions in this test paper yet. Use Smart Paste or Write Question above!" : "No questions match your search."}</div>`;
      return;
    }

    listEl.innerHTML = filtered
      .map((q) => {
        const optsHtml = ["A", "B", "C", "D"]
          .map((k) => {
            const val = q[`option_${k.toLowerCase()}`];
            const isCorrect = q.correct_option === k;
            const cls = isCorrect
              ? "border-emerald-500 bg-emerald-50 text-emerald-950 font-semibold"
              : "border-slate-200 bg-slate-50 text-slate-700";
            const fontCls = q.is_command_options ? "font-mono text-xs" : "text-xs sm:text-sm";
            return `
              <div class="flex items-center gap-2 px-3 py-2 rounded-lg border ${cls}">
                <span class="font-bold text-xs ${isCorrect ? "text-emerald-700" : "text-slate-500"}">${k})</span>
                <span class="${fontCls} break-words">${formatText(val)}</span>
                ${isCorrect ? `<span class="ml-auto text-[11px] font-bold text-emerald-700">✓ Answer</span>` : ""}
              </div>
            `;
          })
          .join("");

        return `
          <div class="border border-slate-200 rounded-2xl p-4 sm:p-5 bg-white hover:border-slate-300 transition space-y-3">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex items-center gap-2">
                <span class="px-2.5 py-1 rounded-md bg-slate-900 text-white font-mono text-xs font-bold">Q${q.sort_order}</span>
                ${q.topic ? `<span class="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-xs font-medium">${escapeHtml(q.topic)}</span>` : ""}
                ${q.is_command_options ? `<span class="px-2 py-0.5 rounded bg-sky-50 text-sky-700 text-[11px] font-mono">CMD</span>` : ""}
              </div>
              <div class="flex items-center gap-1.5">
                <button type="button" data-q-action="up" data-qid="${escapeHtml(q.id)}" title="Move Up" class="px-2 py-1 rounded-lg border border-slate-200 hover:bg-slate-100 text-xs font-bold text-slate-600">↑</button>
                <button type="button" data-q-action="down" data-qid="${escapeHtml(q.id)}" title="Move Down" class="px-2 py-1 rounded-lg border border-slate-200 hover:bg-slate-100 text-xs font-bold text-slate-600">↓</button>
                <button type="button" data-q-action="edit" data-qid="${escapeHtml(q.id)}" class="px-2.5 py-1 rounded-lg border border-slate-200 hover:bg-slate-100 text-xs font-semibold text-slate-700">Edit</button>
                <button type="button" data-q-action="delete" data-qid="${escapeHtml(q.id)}" class="px-2.5 py-1 rounded-lg text-xs font-semibold text-red-600 hover:bg-red-50">Delete</button>
              </div>
            </div>

            <div class="text-sm sm:text-base font-semibold text-slate-900 leading-relaxed whitespace-pre-line">${formatText(q.question_text)}</div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">${optsHtml}</div>
            ${q.explanation ? `<div class="text-xs text-slate-600 bg-slate-50 px-3 py-2 rounded-lg border border-slate-200"><strong>Explanation:</strong> ${formatText(q.explanation)}</div>` : ""}
          </div>
        `;
      })
      .join("");

    listEl.querySelectorAll("button[data-q-action]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const action = btn.getAttribute("data-q-action");
        const qid = btn.getAttribute("data-qid");
        const idx = state.teacher.questions.findIndex((q) => q.id === qid);
        if (idx === -1) return;

        if (action === "edit") {
          openQuestionEditModal(state.teacher.questions[idx]);
        } else if (action === "delete") {
          if (!confirm(`Delete Question #${state.teacher.questions[idx].sort_order}?`)) return;
          await window.RedHatApi.adminDeleteQuestion(qid);
          showToast("Question deleted.", "info");
          await refreshTeacherTests();
          await loadDesignerForSelectedTest();
          await loadPublishedTests();
        } else if (action === "up" && idx > 0) {
          const qs = [...state.teacher.questions];
          [qs[idx - 1], qs[idx]] = [qs[idx], qs[idx - 1]];
          await window.RedHatApi.adminReorderQuestions(state.teacher.editingTestId, qs.map((x) => x.id));
          await loadDesignerForSelectedTest();
        } else if (action === "down" && idx < state.teacher.questions.length - 1) {
          const qs = [...state.teacher.questions];
          [qs[idx], qs[idx + 1]] = [qs[idx + 1], qs[idx]];
          await window.RedHatApi.adminReorderQuestions(state.teacher.editingTestId, qs.map((x) => x.id));
          await loadDesignerForSelectedTest();
        }
      });
    });
  }

  function openQuestionEditModal(q) {
    $("eq-id").value = q.id;
    $("eq-question").value = q.question_text;
    $("eq-opt-a").value = q.option_a;
    $("eq-opt-b").value = q.option_b;
    $("eq-opt-c").value = q.option_c;
    $("eq-opt-d").value = q.option_d;
    $("eq-topic").value = q.topic || "";
    $("eq-explanation").value = q.explanation || "";
    $("eq-is-command").checked = Boolean(q.is_command_options);
    state.teacher.editModalCorrect = q.correct_option;
    updateEditModalCorrectButtons();
    $("question-edit-modal").classList.remove("hidden");
  }

  function updateEditModalCorrectButtons() {
    document.querySelectorAll(".eq-correct-btn").forEach((btn) => {
      const letter = btn.getAttribute("data-eq-correct");
      const active = letter === state.teacher.editModalCorrect;
      btn.className = active
        ? "eq-correct-btn w-9 h-9 rounded-lg border border-emerald-600 bg-emerald-600 text-white font-bold text-xs shrink-0"
        : "eq-correct-btn w-9 h-9 rounded-lg border border-slate-300 bg-slate-100 text-slate-700 font-bold text-xs shrink-0";
    });
  }

  async function saveQuestionEditForm(e) {
    e.preventDefault();
    const qid = $("eq-id").value;
    const payload = {
      question_text: $("eq-question").value.trim(),
      option_a: $("eq-opt-a").value.trim(),
      option_b: $("eq-opt-b").value.trim(),
      option_c: $("eq-opt-c").value.trim(),
      option_d: $("eq-opt-d").value.trim(),
      correct_option: state.teacher.editModalCorrect,
      is_command_options: $("eq-is-command").checked,
      topic: $("eq-topic").value.trim(),
      explanation: $("eq-explanation").value.trim()
    };

    try {
      await window.RedHatApi.adminUpdateQuestion(qid, payload);
      $("question-edit-modal").classList.add("hidden");
      showToast("Question updated.", "success");
      await loadDesignerForSelectedTest();
    } catch (err) {
      showToast(err.message || "Failed to update question", "error");
    }
  }

  function exportCurrentTestJson() {
    const meta = state.teacher.editingTestMeta;
    const qs = state.teacher.questions;
    if (!meta) return;
    const exportPayload = {
      title: meta.title,
      track: meta.track,
      subtitle: meta.subtitle,
      questions: qs.map((q) => ({
        id: q.sort_order,
        question: q.question_text,
        options: { A: q.option_a, B: q.option_b, C: q.option_c, D: q.option_d },
        correct: q.correct_option,
        isCommandOptions: Boolean(q.is_command_options),
        topic: q.topic || "",
        explanation: q.explanation || ""
      }))
    };
    const blob = new Blob([JSON.stringify(exportPayload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${meta.id || "redhat-test"}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // =========================================================
  // TEACHER STUDIO — STUDENT SUBMISSIONS TAB
  // =========================================================
  function populateAttemptsTestFilter() {
    const sel = $("attempts-test-filter");
    const prev = sel.value || "all";
    sel.innerHTML =
      `<option value="all">All Red Hat Tests</option>` +
      state.teacher.tests
        .map((t) => `<option value="${escapeHtml(t.id)}">[${escapeHtml(t.track)}] ${escapeHtml(t.title)}</option>`)
        .join("");
    sel.value = state.teacher.tests.some((t) => t.id === prev) ? prev : "all";
  }

  async function refreshAttemptsTab() {
    const testId = $("attempts-test-filter").value || "all";
    try {
      const res = await window.RedHatApi.adminListAttempts(testId);
      state.teacher.attempts = res.attempts || [];
      renderAttemptsTable();
    } catch (err) {
      showToast(err.message || "Failed to load submissions", "error");
    }
  }

  function getFilteredAttempts() {
    const q = ($("attempts-search").value || "").trim().toLowerCase();
    if (!q) return state.teacher.attempts;
    return state.teacher.attempts.filter(
      (a) =>
        a.student_name.toLowerCase().includes(q) ||
        (a.student_identifier || "").toLowerCase().includes(q) ||
        a.test_title.toLowerCase().includes(q)
    );
  }

  function renderAttemptsTable() {
    const rows = getFilteredAttempts();
    const tbody = $("attempts-table-body");
    const emptyEl = $("attempts-empty-state");

    const total = rows.length;
    const avg = total ? Math.round(rows.reduce((s, r) => s + Number(r.percentage || 0), 0) / total) : 0;
    const high = total ? Math.max(...rows.map((r) => Number(r.percentage || 0))) : 0;
    const pass = total ? Math.round((rows.filter((r) => Number(r.percentage || 0) >= 70).length / total) * 100) : 0;

    $("kpi-attempts-total").textContent = String(total);
    $("kpi-attempts-avg").textContent = `${avg}%`;
    $("kpi-attempts-high").textContent = `${high}%`;
    $("kpi-attempts-pass").textContent = `${pass}%`;

    if (rows.length === 0) {
      tbody.innerHTML = "";
      emptyEl.classList.remove("hidden");
      return;
    }

    emptyEl.classList.add("hidden");
    tbody.innerHTML = rows
      .map((a) => {
        const pct = Number(a.percentage || 0);
        const pctClass = pct >= 70 ? "bg-emerald-100 text-emerald-800" : pct >= 40 ? "bg-amber-100 text-amber-800" : "bg-red-100 text-red-800";
        return `
          <tr class="hover:bg-slate-50">
            <td class="py-3 px-4">
              <div class="font-semibold text-slate-900">${escapeHtml(a.student_name)}</div>
              ${a.student_identifier ? `<div class="text-xs font-mono text-slate-500">${escapeHtml(a.student_identifier)}</div>` : ""}
            </td>
            <td class="py-3 px-4 text-slate-700">${escapeHtml(a.test_title)}</td>
            <td class="py-3 px-4 font-mono font-semibold text-slate-900">${a.score} / ${a.total_marks}</td>
            <td class="py-3 px-4"><span class="px-2 py-0.5 rounded-md font-mono text-xs font-bold ${pctClass}">${pct}%</span></td>
            <td class="py-3 px-4 font-mono text-xs text-slate-600">${formatTime(a.elapsed_seconds)}</td>
            <td class="py-3 px-4 font-mono text-xs text-slate-600">${escapeHtml(a.test_date)}</td>
            <td class="py-3 px-4 text-right space-x-2 whitespace-nowrap">
              <button type="button" data-att-view="${escapeHtml(a.id)}" class="text-xs font-semibold text-slate-700 hover:text-redhat-600">View Sheet</button>
              <button type="button" data-att-del="${escapeHtml(a.id)}" class="text-xs font-semibold text-red-600 hover:underline">Delete</button>
            </td>
          </tr>
        `;
      })
      .join("");

    tbody.querySelectorAll("[data-att-view]").forEach((btn) => {
      btn.addEventListener("click", () => openAttemptDetailModal(btn.getAttribute("data-att-view")));
    });
    tbody.querySelectorAll("[data-att-del]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!confirm("Delete this student submission record?")) return;
        await window.RedHatApi.adminDeleteAttempt(btn.getAttribute("data-att-del"));
        showToast("Submission deleted.", "info");
        await refreshAttemptsTab();
        await refreshTeacherTests();
      });
    });
  }

  async function openAttemptDetailModal(aid) {
    try {
      const { attempt, review } = await window.RedHatApi.adminGetAttempt(aid);
      $("adm-title").textContent = `${attempt.student_name}${attempt.student_identifier ? " (" + attempt.student_identifier + ")" : ""} — ${attempt.score}/${attempt.total_marks} (${attempt.percentage}%)`;
      $("adm-meta").textContent = `${attempt.test_title} • Date: ${attempt.test_date} • Time Taken: ${formatTime(attempt.elapsed_seconds)}`;
      renderReviewList(review || [], $("adm-body"), "all", attempt.marks_per_question || 1);
      $("attempt-detail-modal").classList.remove("hidden");
    } catch (err) {
      showToast(err.message || "Could not load attempt sheet", "error");
    }
  }

  function exportAttemptsCsv() {
    const rows = getFilteredAttempts();
    if (rows.length === 0) {
      showToast("No submissions to export.", "info");
      return;
    }
    const headers = ["Student Name", "Batch/Roll No", "Test Title", "Date", "Score", "Total Marks", "Percentage", "Correct", "Incorrect", "Unanswered", "Time Taken", "Submitted At"];
    const escCsv = (val) => `"${String(val ?? "").replace(/"/g, '""')}"`;
    const lines = [
      headers.map(escCsv).join(","),
      ...rows.map((r) =>
        [
          r.student_name,
          r.student_identifier,
          r.test_title,
          r.test_date,
          r.score,
          r.total_marks,
          `${r.percentage}%`,
          r.correct_count,
          r.incorrect_count,
          r.unanswered_count,
          formatTime(r.elapsed_seconds),
          r.submitted_at
        ]
          .map(escCsv)
          .join(",")
      )
    ];

    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `redhat-cbt-results-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // =========================================================
  // ACCOUNT SETTINGS
  // =========================================================
  async function handleChangePassword(e) {
    e.preventDefault();
    const cur = $("cp-current").value;
    const nw = $("cp-new").value;
    const cfm = $("cp-confirm").value;

    if (nw !== cfm) {
      showToast("New passwords do not match.", "error");
      return;
    }

    try {
      await window.RedHatApi.adminChangePassword(cur, nw);
      state.teacher.usingDefaultPassword = false;
      updateTeacherNavUI();
      $("change-password-form").reset();
      showToast("Teacher password updated successfully!", "success");
    } catch (err) {
      showToast(err.message || "Failed to update password", "error");
    }
  }

  // =========================================================
  // EVENT WIRING & BOOTSTRAP
  // =========================================================
  let pasteDebounceTimer = null;

  function wireEvents() {
    // Top Navigation
    $("btn-nav-student").addEventListener("click", async () => {
      await loadPublishedTests();
      showScreen("start");
    });
    $("btn-nav-teacher").addEventListener("click", () => {
      if (state.teacher.authenticated) {
        openTeacherStudio();
      } else {
        openTeacherLoginModal();
      }
    });
    $("btn-nav-logout").addEventListener("click", handleTeacherLogout);

    // Student Start & Exam
    $("start-form").addEventListener("submit", startStudentTest);
    $("btn-prev").addEventListener("click", () => {
      const exam = state.activeExam;
      if (exam && exam.currentIndex > 0) {
        exam.currentIndex--;
        persistActiveExam();
        renderSingleQuestion();
        renderNavigator();
      }
    });
    $("btn-next").addEventListener("click", () => {
      const exam = state.activeExam;
      if (exam && exam.currentIndex < exam.questions.length - 1) {
        exam.currentIndex++;
        persistActiveExam();
        renderSingleQuestion();
        renderNavigator();
      }
    });
    $("btn-clear-choice").addEventListener("click", () => {
      const exam = state.activeExam;
      if (!exam) return;
      const q = exam.questions[exam.currentIndex];
      if (exam.answers[q.id]) {
        delete exam.answers[q.id];
        persistActiveExam();
        updateExamProgress();
        renderSingleQuestion();
      }
    });
    $("btn-flag-question").addEventListener("click", () => {
      const exam = state.activeExam;
      if (!exam) return;
      const q = exam.questions[exam.currentIndex];
      exam.flagged[q.id] = !exam.flagged[q.id];
      persistActiveExam();
      renderSingleQuestion();
      renderNavigator();
    });
    $("btn-view-single").addEventListener("click", () => setExamViewMode("single"));
    $("btn-view-all").addEventListener("click", () => setExamViewMode("all"));
    $("btn-open-submit-modal").addEventListener("click", openSubmitModal);
    $("btn-cancel-submit").addEventListener("click", closeSubmitModal);
    $("btn-confirm-submit").addEventListener("click", submitAndGradeTest);

    // Keyboard navigation during single-question exam
    document.addEventListener("keydown", (e) => {
      if (state.currentScreen !== "test" || !state.activeExam || state.activeExam.viewMode !== "single") return;
      if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;
      if (e.key === "ArrowLeft") $("btn-prev").click();
      if (e.key === "ArrowRight") $("btn-next").click();
    });

    // Results screen
    document.querySelectorAll(".review-filter-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.reviewFilter = btn.getAttribute("data-filter");
        updateReviewFilterButtons();
        if (state.lastResult?.review) {
          renderReviewList(state.lastResult.review, $("review-list"), state.reviewFilter, state.lastResult.marksPerQuestion);
        }
      });
    });
    $("btn-print-result").addEventListener("click", () => window.print());
    $("btn-new-test").addEventListener("click", resetForNextStudent);

    // Teacher Auth Modal
    $("btn-close-login-modal").addEventListener("click", closeTeacherLoginModal);
    $("teacher-login-form").addEventListener("submit", handleTeacherLogin);
    $("btn-toggle-pw").addEventListener("click", () => {
      const pw = $("login-teacher-password");
      const show = pw.type === "password";
      pw.type = show ? "text" : "password";
      $("btn-toggle-pw").textContent = show ? "Hide" : "Show";
    });

    // Teacher Studio Navigation & Actions
    $("btn-banner-goto-settings").addEventListener("click", () => switchTeacherTab("settings"));
    document.querySelectorAll(".teacher-tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchTeacherTab(btn.getAttribute("data-teacher-tab")));
    });

    // Test Meta Modal
    $("btn-create-new-test").addEventListener("click", () => openTestMetaModal(null));
    $("btn-close-test-meta").addEventListener("click", closeTestMetaModal);
    $("btn-cancel-test-meta").addEventListener("click", closeTestMetaModal);
    $("test-meta-form").addEventListener("submit", saveTestMetaForm);

    // Designer Controls
    $("designer-test-select").addEventListener("change", (e) => {
      state.teacher.editingTestId = e.target.value;
      loadDesignerForSelectedTest();
    });
    $("btn-designer-edit-meta").addEventListener("click", () => {
      if (state.teacher.editingTestMeta) openTestMetaModal(state.teacher.editingTestMeta);
    });
    $("btn-designer-export-json").addEventListener("click", exportCurrentTestJson);

    document.querySelectorAll(".composer-mode-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchComposerMode(btn.getAttribute("data-composer-mode")));
    });

    // Smart Paste controls
    $("smart-paste-input").addEventListener("input", () => {
      clearTimeout(pasteDebounceTimer);
      pasteDebounceTimer = setTimeout(runSmartPasteDetection, 220);
    });
    $("btn-run-detect").addEventListener("click", runSmartPasteDetection);
    $("btn-load-paste-sample").addEventListener("click", () => {
      $("smart-paste-input").value = SAMPLE_PASTE_TEXT;
      runSmartPasteDetection();
    });
    $("btn-clear-paste").addEventListener("click", () => {
      $("smart-paste-input").value = "";
      state.teacher.parsedMcqs = [];
      renderParsedMcqsPreview();
    });
    $("btn-import-ready-mcqs").addEventListener("click", importReadyParsedMcqs);

    // Manual Question Writer
    document.querySelectorAll(".mq-correct-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.teacher.manualCorrect = btn.getAttribute("data-mq-correct");
        updateManualCorrectButtons();
      });
    });
    $("btn-wrap-backticks").addEventListener("click", wrapSelectedTextInBackticks);
    ["mq-question", "mq-opt-a", "mq-opt-b", "mq-opt-c", "mq-opt-d"].forEach((id) => {
      $(id).addEventListener("input", updateManualPreviewAndCmdHint);
    });
    $("mq-is-command").addEventListener("change", () => {
      state.teacher.manualCommandAutoTouched = true;
    });
    $("btn-mq-reset").addEventListener("click", resetManualForm);
    $("manual-question-form").addEventListener("submit", saveManualQuestion);

    // Designer Search & Question Edit Modal
    $("designer-search-input").addEventListener("input", renderDesignerQuestionsList);
    $("btn-close-q-edit").addEventListener("click", () => $("question-edit-modal").classList.add("hidden"));
    $("btn-cancel-q-edit").addEventListener("click", () => $("question-edit-modal").classList.add("hidden"));
    document.querySelectorAll(".eq-correct-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.teacher.editModalCorrect = btn.getAttribute("data-eq-correct");
        updateEditModalCorrectButtons();
      });
    });
    $("question-edit-form").addEventListener("submit", saveQuestionEditForm);

    // Attempts Tab
    $("attempts-test-filter").addEventListener("change", refreshAttemptsTab);
    $("attempts-search").addEventListener("input", renderAttemptsTable);
    $("btn-refresh-attempts").addEventListener("click", refreshAttemptsTab);
    $("btn-export-csv").addEventListener("click", exportAttemptsCsv);
    $("btn-close-attempt-detail").addEventListener("click", () => $("attempt-detail-modal").classList.add("hidden"));

    // Settings Tab
    $("change-password-form").addEventListener("submit", handleChangePassword);
  }

  async function init() {
    setTodayDate();
    wireEvents();
    updateManualCorrectButtons();

    const info = await window.RedHatApi.init();
    updateBackendBadge(info.mode);

    try {
      const auth = await window.RedHatApi.authMe();
      state.teacher.authenticated = Boolean(auth.authenticated);
      state.teacher.teacherId = auth.teacherId || "teacher";
      state.teacher.usingDefaultPassword = Boolean(auth.usingDefaultPassword);
      updateTeacherNavUI();
    } catch {
      updateTeacherNavUI();
    }

    await loadPublishedTests();
    restoreActiveExamIfAny();
  }

  window.addEventListener("DOMContentLoaded", init);
})();
