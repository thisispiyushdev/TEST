-- Migration 0003: Support Single Choice, Multiple Answer, and Written questions + Teacher Manual Grading

ALTER TABLE questions ADD COLUMN question_type TEXT NOT NULL DEFAULT 'single_choice';
ALTER TABLE questions ADD COLUMN correct_options_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE questions ADD COLUMN model_answer TEXT NOT NULL DEFAULT '';
ALTER TABLE questions ADD COLUMN marks INTEGER NOT NULL DEFAULT 0;

UPDATE questions
SET correct_options_json = '["' || correct_option || '"]'
WHERE correct_options_json = '[]' AND correct_option IN ('A', 'B', 'C', 'D');

ALTER TABLE attempts ADD COLUMN grading_status TEXT NOT NULL DEFAULT 'graded';
ALTER TABLE attempts ADD COLUMN pending_written_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE attempts ADD COLUMN auto_score REAL NOT NULL DEFAULT 0;
ALTER TABLE attempts ADD COLUMN manual_score REAL NOT NULL DEFAULT 0;
ALTER TABLE attempts ADD COLUMN graded_at TEXT NOT NULL DEFAULT '';

UPDATE attempts
SET auto_score = score,
    grading_status = 'graded'
WHERE auto_score = 0 AND score > 0;
