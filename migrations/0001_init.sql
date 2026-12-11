-- Red Hat CBT Portal — Cloudflare D1 Schema

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS tests (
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
);

CREATE TABLE IF NOT EXISTS questions (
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
);

CREATE INDEX IF NOT EXISTS idx_questions_test_order ON questions(test_id, sort_order);

CREATE TABLE IF NOT EXISTS attempts (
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
);

CREATE INDEX IF NOT EXISTS idx_attempts_test_submitted ON attempts(test_id, submitted_at DESC);

CREATE TABLE IF NOT EXISTS teacher_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
