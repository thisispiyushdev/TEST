/**
 * Red Hat CBT — Smart MCQ Auto-Detector & Bulk Paste Parser
 * Works both in browser (<script>) and Node.js tests (via globalThis.RedHatMcqParser).
 */
(function (root) {
  "use strict";

  const OPTION_KEYS = ["A", "B", "C", "D"];

  // Common Red Hat / Linux CLI tokens for auto-detecting monospace command options
  const COMMAND_HINT_RE =
    /(^\/[\w./*-]+$|^\.?\/[\w./*-]+$|^(?:systemctl|journalctl|nmcli|hostnamectl|timedatectl|firewall-cmd|usermod|groupadd|useradd|passwd|chage|chmod|chown|chgrp|visudo|sudoedit|dnf|yum|rpm|tar|rsync|scp|sftp|ssh-copy-id|ssh-keygen|ssh-add|ssh-keyscan|grep|find|head|tail|cat|less|ln|du|df|ls|kill|pkill|chronyc|semanage|setenforce|getenforce|sestatus|restorecon|lsblk|lvcreate|vgcreate|pvcreate|lvresize|xfs_growfs|resize2fs|mkfs|mount|stratis|ansible|podman)\b|:\w+!?|Ctrl\+[A-Z]|\s-[a-zA-Z]{1,4}\b|--[a-z-]+|\b[A-Z][a-zA-Z]+\s+(?:no|yes|true|false|disabled)\b|^\d{3,4}$)/;

  function detectCommandOptions(optionsObj) {
    const vals = OPTION_KEYS.map((k) => String(optionsObj[k] || "").trim()).filter(Boolean);
    if (vals.length === 0) return false;
    let hits = 0;
    for (const val of vals) {
      if (COMMAND_HINT_RE.test(val) || /`[^`]+`/.test(val)) {
        hits++;
      }
    }
    return hits >= Math.min(2, vals.length);
  }

  function normalizeCorrectOption(rawValue, optionsObj) {
    if (!rawValue) return "";
    const cleaned = String(rawValue)
      .trim()
      .replace(/^\*+|\*+$/g, "")
      .replace(/^option\s+/i, "")
      .trim();

    // Direct letter match: A, (B), B., B), [C], B - text, B) text
    const letterMatch = cleaned.match(/^[\[(]?([A-Da-d])[\])\.:,\-\s]*$/);
    if (letterMatch) {
      return letterMatch[1].toUpperCase();
    }

    const prefixMatch = cleaned.match(/^[\[(]?([A-Da-d])[\])\.:]\s+(.+)$/);
    if (prefixMatch) {
      return prefixMatch[1].toUpperCase();
    }

    // Match full option text if provided (e.g. "Answer: visudo")
    if (optionsObj) {
      const targetLower = cleaned.toLowerCase();
      for (const key of OPTION_KEYS) {
        const optVal = String(optionsObj[key] || "").trim().toLowerCase();
        if (optVal && optVal === targetLower) {
          return key;
        }
      }
    }

    return "";
  }

  function stripMarkdownBoldWrapper(text) {
    const t = text.trim();
    const m = t.match(/^\*\*(.+)\*\*$/);
    if (m) {
      return { text: m[1].trim(), wasBold: true };
    }
    return { text: t, wasBold: false };
  }

  function stripCorrectMarkersFromOption(rawText) {
    let text = String(rawText || "").trim();
    let markedCorrect = false;

    const boldInfo = stripMarkdownBoldWrapper(text);
    const wasWrappedBold = boldInfo.wasBold;
    if (wasWrappedBold) {
      text = boldInfo.text;
    }

    // Trailing markers like *, (correct), [correct], ✓, ✅, (ans), [x]
    const trailingPatterns = [
      /\s*[\[(](?:correct|right|ans|answer|true|✓|✔)[\])]\s*$/i,
      /\s*[✓✔✅]\s*$/,
      /\s+\*\s*$/,
      /(?<=\S)\*$/,
      /\s+\[x\]\s*$/i
    ];
    for (const re of trailingPatterns) {
      if (re.test(text)) {
        text = text.replace(re, "").trim();
        markedCorrect = true;
      }
    }

    // Leading [x] or checkmark inside option value
    const leadingPatterns = [/^\[x\]\s*/i, /^[✓✔✅]\s*/];
    for (const re of leadingPatterns) {
      if (re.test(text)) {
        text = text.replace(re, "").trim();
        markedCorrect = true;
      }
    }

    return { text, markedCorrect, wasWrappedBold };
  }

  // Try to split horizontal options on a single line like:
  // "(A) foo   (B) bar   (C) baz   (D) qux" or "A) foo  B) bar  C) baz  D) qux"
  function splitHorizontalOptions(line) {
    const normalized = line.trim();
    // Look for option A at start, plus at least option B separated by >=2 spaces or tab or pipe
    const startsWithOpt = /^(?:[-*•]\s*)?(?:\[[xX ]\]\s*)?(?:\*{1,2})?(?:\(?[Aa]\)|[Aa]\.|\[[Aa]\]|[Aa]:|Option\s+[Aa]:?)\s+/.test(normalized);
    if (!startsWithOpt) return null;

    // Split before option B/C/D tokens preceded by >=2 spaces, tab, or pipe
    const parts = normalized.split(/(?:\s{2,}|\t|\s*\|\s*)(?=(?:\*{1,2})?(?:\(?[B-Db-d]\)|[B-Db-d]\.|\[[B-Db-d]\]|[B-Db-d]:|Option\s+[B-Db-d]:?)\s+)/);
    if (parts.length < 2) return null;

    const parsedParts = [];
    for (const part of parts) {
      const m = matchSingleOptionLine(part);
      if (!m) return null;
      parsedParts.push(m);
    }
    return parsedParts;
  }

  function matchSingleOptionLine(line) {
    const trimmed = line.trim();
    if (!trimmed) return null;

    // Strip optional bullet and leading correctness markers before letter
    let work = trimmed.replace(/^[-•]\s+/, "");
    let preCorrect = false;

    if (/^\*\s*(?:\(?[A-Da-d]\)|[A-Da-d]\.|\[[A-Da-d]\])/.test(work)) {
      preCorrect = true;
      work = work.replace(/^\*\s*/, "");
    }
    if (/^\[x\]\s*/i.test(work)) {
      preCorrect = true;
      work = work.replace(/^\[x\]\s*/i, "");
    }
    if (/^[✓✔✅]\s*/.test(work)) {
      preCorrect = true;
      work = work.replace(/^[✓✔✅]\s*/, "");
    }

    // Handle markdown bold wrapping the whole option line: **A) text**
    let wholeBold = false;
    if (/^\*\*.+\*\*$/.test(work)) {
      wholeBold = true;
      work = work.slice(2, -2).trim();
    }

    // Match option prefix:
    // Option A: / (A) / [A] / A) / A. / A:
    const m = work.match(
      /^(?:Option\s+([A-Da-d])\s*[:.)-]?|\(([A-Da-d])\)|\[([A-Da-d])\]|([A-Da-d])[).:])\s*(.+)$/i
    );
    if (!m) return null;

    const letter = (m[1] || m[2] || m[3] || m[4]).toUpperCase();
    const rawValue = m[5];
    const cleanInfo = stripCorrectMarkersFromOption(rawValue);

    return {
      letter,
      text: cleanInfo.text,
      markedCorrect: preCorrect || cleanInfo.markedCorrect,
      wasWrappedBold: wholeBold || cleanInfo.wasWrappedBold
    };
  }

  function matchQuestionHeader(line) {
    let trimmed = line.trim();
    if (!trimmed) return null;

    // Strip Markdown heading / bold wrapper around question line
    trimmed = trimmed.replace(/^#{1,4}\s+/, "");
    const unwrapped = stripMarkdownBoldWrapper(trimmed).text;

    // Patterns:
    // "1. Text", "1) Text", "Q1. Text", "Q.1 Text", "Q 1: Text", "Question 1: Text", "Q1) Text"
    const m = unwrapped.match(
      /^(?:Question\s+(\d{1,3})(?:\s+of\s+\d+)?\s*[:.)-]?|Q\.?\s*(\d{1,3})\s*[:.)-]|\s*(\d{1,3})[.)](?:\s+|$))\s*(.*)$/i
    );
    if (!m) return null;

    // Avoid matching something like "192.168.1.1" or "640." as a question number
    const numStr = m[1] || m[2] || m[3];
    const num = Number(numStr);
    if (!Number.isFinite(num) || num < 1 || num > 500) return null;

    const rest = (m[4] || "").trim();
    // Make sure rest doesn't start immediately like an IP continuation (.168...)
    if (/^\d/.test(rest) && !m[1] && !m[2]) {
      // Only treat `1. 192...` if there was a space after `.`, which regex requires (`\s+`)
    }

    return {
      number: num,
      text: stripMarkdownBoldWrapper(rest).text
    };
  }

  function matchMetaLine(line) {
    const trimmed = stripMarkdownBoldWrapper(line.trim()).text
      .replace(/^\*\*([A-Za-z\s]+):\*\*\s*/, "$1: ");

    // Answer line
    const ansMatch = trimmed.match(
      /^(?:Correct\s+Answer|Correct\s+Option|Right\s+Answer|Answer\s+Key|Answer|Ans|Correct|Key|Solution)\s*[:.\-=>]+\s*(.+)$/i
    );
    if (ansMatch) {
      return { type: "answer", value: ansMatch[1].trim() };
    }

    // Explanation line
    const expMatch = trimmed.match(/^(?:Explanation|Reason|Rationale|Exp|Note)\s*[:.\-=>]+\s*(.+)$/i);
    if (expMatch) {
      return { type: "explanation", value: expMatch[1].trim() };
    }

    // Topic line
    const topicMatch = trimmed.match(/^(?:Topic|Module|Category|Tag)\s*[:.\-=>]+\s*(.+)$/i);
    if (topicMatch) {
      return { type: "topic", value: topicMatch[1].trim() };
    }

    return null;
  }

  function parseAnswerKeyBlock(lines) {
    const keyMap = {};
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      // Match multiple pairs on a line: "1. B  2. C  3-A" or "1: B, 2: C"
      const pairRegex = /(?:Q\.?\s*)?(\d{1,3})\s*[:.)\-=>]+\s*[\[(]?([A-Da-d])[\])]?/gi;
      let match;
      while ((match = pairRegex.exec(trimmed)) !== null) {
        keyMap[Number(match[1])] = match[2].toUpperCase();
      }
    }
    return keyMap;
  }

  function parseJsonInput(trimmedText) {
    let parsed;
    try {
      parsed = JSON.parse(trimmedText);
    } catch {
      return null;
    }

    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed && parsed.questions)
        ? parsed.questions
        : null;
    if (!list) return null;

    const items = list.map((raw, idx) => {
      const opts = raw.options || {};
      const option_a = String(raw.option_a ?? opts.A ?? opts.a ?? "").trim();
      const option_b = String(raw.option_b ?? opts.B ?? opts.b ?? "").trim();
      const option_c = String(raw.option_c ?? opts.C ?? opts.c ?? "").trim();
      const option_d = String(raw.option_d ?? opts.D ?? opts.d ?? "").trim();
      const question_text = String(raw.question_text ?? raw.question ?? "").trim();
      const correct_option = normalizeCorrectOption(
        raw.correct_option ?? raw.correct ?? raw.answer ?? "",
        { A: option_a, B: option_b, C: option_c, D: option_d }
      );
      const is_command_options =
        typeof raw.is_command_options === "boolean" || typeof raw.is_command_options === "number"
          ? Boolean(raw.is_command_options)
          : typeof raw.isCommandOptions === "boolean"
            ? raw.isCommandOptions
            : detectCommandOptions({ A: option_a, B: option_b, C: option_c, D: option_d });

      return finalizeItem({
        sourceNumber: Number(raw.id || raw.sort_order || idx + 1),
        question_text,
        option_a,
        option_b,
        option_c,
        option_d,
        correct_option,
        is_command_options,
        topic: String(raw.topic || "").trim(),
        explanation: String(raw.explanation || "").trim()
      }, idx);
    });

    return buildResult(items);
  }

  function finalizeItem(draft, idx) {
    const warnings = [];
    const optionsObj = {
      A: draft.option_a,
      B: draft.option_b,
      C: draft.option_c,
      D: draft.option_d
    };

    // If exactly one option was bolded and no explicit answer or marker was found, treat it as correct
    let correct = draft.correct_option || "";
    if (!correct && draft.boldLetters && draft.boldLetters.length === 1) {
      correct = draft.boldLetters[0];
    }

    if (!draft.question_text) warnings.push("Question text is empty");
    const missingOpts = OPTION_KEYS.filter((k) => !optionsObj[k]);
    if (missingOpts.length > 0) {
      warnings.push(`Missing option(s): ${missingOpts.join(", ")}`);
    }
    if (!correct) {
      warnings.push("Correct answer not detected — select A, B, C, or D");
    }

    let status = "ready";
    if (!draft.question_text || missingOpts.length > 0) {
      status = "incomplete";
    } else if (!correct) {
      status = "needs_answer";
    }

    const isCommand =
      typeof draft.is_command_options === "boolean"
        ? draft.is_command_options
        : detectCommandOptions(optionsObj);

    return {
      tempId: `parsed-${idx + 1}-${Math.random().toString(36).slice(2, 7)}`,
      sourceNumber: draft.sourceNumber || idx + 1,
      question_text: draft.question_text,
      option_a: draft.option_a,
      option_b: draft.option_b,
      option_c: draft.option_c,
      option_d: draft.option_d,
      correct_option: correct,
      is_command_options: isCommand,
      topic: draft.topic || "",
      explanation: draft.explanation || "",
      status,
      warnings
    };
  }

  function buildResult(items) {
    const stats = {
      total: items.length,
      ready: items.filter((x) => x.status === "ready").length,
      needsAnswer: items.filter((x) => x.status === "needs_answer").length,
      incomplete: items.filter((x) => x.status === "incomplete").length
    };
    return { items, stats };
  }

  function parseMcqText(rawText) {
    const input = String(rawText || "").replace(/\r\n/g, "\n").trim();
    if (!input) {
      return buildResult([]);
    }

    if (input.startsWith("[") || input.startsWith("{")) {
      const jsonResult = parseJsonInput(input);
      if (jsonResult) return jsonResult;
    }

    const lines = input.split("\n");
    const drafts = [];
    let current = null;
    let inAnswerKeySection = false;
    const answerKeyLines = [];

    function createDraft(sourceNumber, questionText) {
      return {
        sourceNumber: sourceNumber || drafts.length + 1,
        question_text: questionText || "",
        option_a: "",
        option_b: "",
        option_c: "",
        option_d: "",
        correct_option: "",
        rawAnswerHint: "",
        boldLetters: [],
        topic: "",
        explanation: "",
        lastField: "question" // "question" | "A" | "B" | "C" | "D" | "explanation"
      };
    }

    function commitCurrent() {
      if (!current) return;
      // Only commit if it has meaningful question or options content
      const hasAnyOption = current.option_a || current.option_b || current.option_c || current.option_d;
      if (current.question_text.trim() || hasAnyOption) {
        if (!current.correct_option && current.rawAnswerHint) {
          current.correct_option = normalizeCorrectOption(current.rawAnswerHint, {
            A: current.option_a,
            B: current.option_b,
            C: current.option_c,
            D: current.option_d
          });
        }
        drafts.push(current);
      }
      current = null;
    }

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();

      if (!trimmed) {
        // Blank line ends option continuation if we already have options + answer
        if (current && current.option_d && (current.correct_option || current.rawAnswerHint)) {
          // Next non-empty line could be explanation/topic or a new unnumbered question
          current.lastField = "post";
        }
        continue;
      }

      // Check for standalone "Answer Key:" heading
      if (/^(?:#{1,4}\s*)?(?:\*\*)?(?:Answer\s+Key|Answers\s+Key|Answers|Key)\s*:?(?:\*\*)?$/i.test(trimmed)) {
        commitCurrent();
        inAnswerKeySection = true;
        continue;
      }

      if (inAnswerKeySection) {
        answerKeyLines.push(trimmed);
        continue;
      }

      // Check horizontal options first (e.g. "(A) ...  (B) ...  (C) ...  (D) ...")
      const horizontalOpts = splitHorizontalOptions(trimmed);
      if (horizontalOpts) {
        if (!current) current = createDraft(drafts.length + 1, "");
        for (const opt of horizontalOpts) {
          current[`option_${opt.letter.toLowerCase()}`] = opt.text;
          if (opt.markedCorrect && !current.correct_option) {
            current.correct_option = opt.letter;
          }
          if (opt.wasWrappedBold) {
            current.boldLetters.push(opt.letter);
          }
          current.lastField = opt.letter;
        }
        continue;
      }

      // Check single option line
      const singleOpt = matchSingleOptionLine(trimmed);
      if (singleOpt) {
        if (!current) {
          current = createDraft(drafts.length + 1, "");
        } else if (singleOpt.letter === "A" && current.option_a && (current.option_b || current.option_c || current.option_d)) {
          // A new unnumbered question didn't have a header? Commit previous just in case
          commitCurrent();
          current = createDraft(drafts.length + 1, "");
        }
        current[`option_${singleOpt.letter.toLowerCase()}`] = singleOpt.text;
        if (singleOpt.markedCorrect && !current.correct_option) {
          current.correct_option = singleOpt.letter;
        }
        if (singleOpt.wasWrappedBold) {
          current.boldLetters.push(singleOpt.letter);
        }
        current.lastField = singleOpt.letter;
        continue;
      }

      // Check Answer / Explanation / Topic meta line
      const meta = matchMetaLine(trimmed);
      if (meta) {
        if (!current && meta.type === "answer") {
          // Maybe inline answer key like "Answers: 1-B, 2-C"
          const keyFromSingleLine = parseAnswerKeyBlock([meta.value]);
          if (Object.keys(keyFromSingleLine).length > 0) {
            answerKeyLines.push(meta.value);
            continue;
          }
        }
        if (current) {
          if (meta.type === "answer") {
            current.rawAnswerHint = meta.value;
            current.correct_option = normalizeCorrectOption(meta.value, {
              A: current.option_a,
              B: current.option_b,
              C: current.option_c,
              D: current.option_d
            });
            current.lastField = "post";
          } else if (meta.type === "explanation") {
            current.explanation = meta.value;
            current.lastField = "explanation";
          } else if (meta.type === "topic") {
            current.topic = meta.value;
          }
          continue;
        }
      }

      // Check numbered question header
      const qHeader = matchQuestionHeader(trimmed);
      if (qHeader) {
        // Distinguish between a new question vs a numbered line inside an Answer Key block
        if (current && !current.option_a && !current.option_b && !current.question_text) {
          current.sourceNumber = qHeader.number;
          current.question_text = qHeader.text;
          current.lastField = "question";
        } else {
          commitCurrent();
          current = createDraft(qHeader.number, qHeader.text);
        }
        continue;
      }

      // Separator lines like "---" or "==="
      if (/^[-_=*]{3,}$/.test(trimmed)) {
        commitCurrent();
        continue;
      }

      // Plain text line: either starts a new question (if previous question already had options+answer or post-options blank line)
      // OR continues the current question / option / explanation
      if (!current) {
        current = createDraft(drafts.length + 1, stripMarkdownBoldWrapper(trimmed).text);
      } else if (
        current.lastField === "post" ||
        (current.option_d && (current.correct_option || current.rawAnswerHint))
      ) {
        commitCurrent();
        current = createDraft(drafts.length + 1, stripMarkdownBoldWrapper(trimmed).text);
      } else if (current.lastField === "explanation") {
        current.explanation += (current.explanation ? " " : "") + trimmed;
      } else if (OPTION_KEYS.includes(current.lastField)) {
        // Check if previous line ended with blank line and this looks like a new unnumbered question
        const prevWasBlank = i > 0 && lines[i - 1].trim() === "";
        if (prevWasBlank && current.option_d) {
          commitCurrent();
          current = createDraft(drafts.length + 1, stripMarkdownBoldWrapper(trimmed).text);
        } else {
          const optProp = `option_${current.lastField.toLowerCase()}`;
          current[optProp] += " " + trimmed;
        }
      } else {
        current.question_text += (current.question_text ? "\n" : "") + stripMarkdownBoldWrapper(trimmed).text;
      }
    }

    commitCurrent();

    // Apply trailing Answer Key map if present
    if (answerKeyLines.length > 0) {
      const keyMap = parseAnswerKeyBlock(answerKeyLines);
      drafts.forEach((d, idx) => {
        if (!d.correct_option) {
          const bySourceNum = keyMap[d.sourceNumber];
          const bySequentialNum = keyMap[idx + 1];
          d.correct_option = bySourceNum || bySequentialNum || "";
        }
      });
    }

    const finalized = drafts.map((d, idx) => finalizeItem(d, idx));
    return buildResult(finalized);
  }

  root.RedHatMcqParser = {
    parseMcqText,
    detectCommandOptions,
    normalizeCorrectOption
  };
})(typeof globalThis !== "undefined" ? globalThis : window);
