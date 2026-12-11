/**
 * Red Hat CBT — Smart MCQ Auto-Detector & Bulk Paste Parser
 * Supports single_choice and multi_select MCQs seamlessly.
 */
(function (root) {
  "use strict";

  const OPTION_KEYS = ["A", "B", "C", "D"];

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

  function normalizeCorrectOptionsList(rawValue, optionsObj) {
    if (!rawValue) return [];
    if (Array.isArray(rawValue)) {
      const set = new Set(
        rawValue
          .map((x) => String(x || "").trim().toUpperCase())
          .filter((x) => OPTION_KEYS.includes(x))
      );
      return OPTION_KEYS.filter((k) => set.has(k));
    }

    const cleaned = String(rawValue)
      .trim()
      .replace(/^\*+|\*+$/g, "")
      .replace(/^options?\s+/i, "")
      .trim();

    // Multi-letter patterns: "A, C", "A & B", "A and B", "A, B, D", "(A) (C)"
    const multiMatch = cleaned.match(/^(?:[\[(]?[A-Da-d][\])]?(?:\s*(?:,|&|\band\b|\+|\/)\s*|\s+))+[\[(]?[A-Da-d][\])]?$/i);
    if (multiMatch) {
      const letters = cleaned.match(/[A-Da-d]/g) || [];
      const set = new Set(letters.map((c) => c.toUpperCase()));
      return OPTION_KEYS.filter((k) => set.has(k));
    }

    // Single letter match: A, (B), B., B), [C], B - text
    const single = normalizeCorrectOption(cleaned, optionsObj);
    return single ? [single] : [];
  }

  function normalizeCorrectOption(rawValue, optionsObj) {
    if (!rawValue) return "";
    const cleaned = String(rawValue)
      .trim()
      .replace(/^\*+|\*+$/g, "")
      .replace(/^option\s+/i, "")
      .trim();

    const letterMatch = cleaned.match(/^[\[(]?([A-Da-d])[\])\.:,\-\s]*$/);
    if (letterMatch) {
      return letterMatch[1].toUpperCase();
    }

    const prefixMatch = cleaned.match(/^[\[(]?([A-Da-d])[\])\.:]\s+(.+)$/);
    if (prefixMatch) {
      return prefixMatch[1].toUpperCase();
    }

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
    if (m) return { text: m[1].trim(), wasBold: true };
    return { text: t, wasBold: false };
  }

  function stripCorrectMarkersFromOption(rawText) {
    let text = String(rawText || "").trim();
    let markedCorrect = false;

    const boldInfo = stripMarkdownBoldWrapper(text);
    const wasWrappedBold = boldInfo.wasBold;
    if (wasWrappedBold) text = boldInfo.text;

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

    const leadingPatterns = [/^\[x\]\s*/i, /^[✓✔✅]\s*/];
    for (const re of leadingPatterns) {
      if (re.test(text)) {
        text = text.replace(re, "").trim();
        markedCorrect = true;
      }
    }

    return { text, markedCorrect, wasWrappedBold };
  }

  function splitHorizontalOptions(line) {
    const normalized = line.trim();
    const startsWithOpt = /^(?:[-*•]\s*)?(?:\[[xX ]\]\s*)?(?:\*{1,2})?(?:\(?[Aa]\)|[Aa]\.|\[[Aa]\]|[Aa]:|Option\s+[Aa]:?)\s+/.test(normalized);
    if (!startsWithOpt) return null;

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

    let wholeBold = false;
    if (/^\*\*.+\*\*$/.test(work)) {
      wholeBold = true;
      work = work.slice(2, -2).trim();
    }

    const m = work.match(/^(?:Option\s+([A-Da-d])\s*[:.)-]?|\(([A-Da-d])\)|\[([A-Da-d])\]|([A-Da-d])[).:])\s*(.+)$/i);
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

    trimmed = trimmed.replace(/^#{1,4}\s+/, "");
    const unwrapped = stripMarkdownBoldWrapper(trimmed).text;

    const m = unwrapped.match(
      /^(?:Question\s+(\d{1,3})(?:\s+of\s+\d+)?\s*[:.)-]?|Q\.?\s*(\d{1,3})\s*[:.)-]|\s*(\d{1,3})[.)](?:\s+|$))\s*(.*)$/i
    );
    if (!m) return null;

    const numStr = m[1] || m[2] || m[3];
    const num = Number(numStr);
    if (!Number.isFinite(num) || num < 1 || num > 500) return null;

    const rest = (m[4] || "").trim();
    return {
      number: num,
      text: stripMarkdownBoldWrapper(rest).text
    };
  }

  function matchMetaLine(line) {
    const trimmed = stripMarkdownBoldWrapper(line.trim()).text
      .replace(/^\*\*([A-Za-z\s]+):\*\*\s*/, "$1: ");

    const ansMatch = trimmed.match(
      /^(?:Correct\s+Answers?|Correct\s+Options?|Right\s+Answers?|Answer\s+Key|Answers?|Ans|Correct|Key|Solution)\s*[:.\-=>]+\s*(.+)$/i
    );
    if (ansMatch) {
      return { type: "answer", value: ansMatch[1].trim() };
    }

    const expMatch = trimmed.match(/^(?:Explanation|Reason|Rationale|Exp|Note)\s*[:.\-=>]+\s*(.+)$/i);
    if (expMatch) {
      return { type: "explanation", value: expMatch[1].trim() };
    }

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
      const pairRegex = /(?:Q\.?\s*)?(\d{1,3})\s*[:.)\-=>]+\s*([\[(\sA-Da-d,\s&+\])]+)/gi;
      let match;
      while ((match = pairRegex.exec(trimmed)) !== null) {
        const list = normalizeCorrectOptionsList(match[2]);
        if (list.length > 0) {
          keyMap[Number(match[1])] = list;
        }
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
      const optsObj = { A: option_a, B: option_b, C: option_c, D: option_d };

      let correct_options = normalizeCorrectOptionsList(raw.correct_options ?? raw.correctOptions, optsObj);
      if (correct_options.length === 0) {
        correct_options = normalizeCorrectOptionsList(raw.correct_option ?? raw.correct ?? raw.answer ?? "", optsObj);
      }

      const rawType = String(raw.question_type || raw.questionType || "").toLowerCase();
      const question_type =
        rawType === "written"
          ? "written"
          : rawType === "multi_select" || correct_options.length > 1
            ? "multi_select"
            : "single_choice";

      const is_command_options =
        typeof raw.is_command_options === "boolean" || typeof raw.is_command_options === "number"
          ? Boolean(raw.is_command_options)
          : typeof raw.isCommandOptions === "boolean"
            ? raw.isCommandOptions
            : detectCommandOptions(optsObj);

      return finalizeItem(
        {
          sourceNumber: Number(raw.id || raw.sort_order || idx + 1),
          question_type,
          question_text,
          option_a,
          option_b,
          option_c,
          option_d,
          correct_options,
          model_answer: String(raw.model_answer || raw.modelAnswer || "").trim(),
          marks: Number(raw.marks || 0),
          is_command_options,
          topic: String(raw.topic || "").trim(),
          explanation: String(raw.explanation || "").trim()
        },
        idx
      );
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

    let correctOptions = Array.isArray(draft.correct_options) ? [...draft.correct_options] : [];
    if (correctOptions.length === 0 && draft.boldLetters && draft.boldLetters.length >= 1 && draft.boldLetters.length < 4) {
      correctOptions = OPTION_KEYS.filter((k) => draft.boldLetters.includes(k));
    }

    const qType =
      draft.question_type === "written"
        ? "written"
        : draft.question_type === "multi_select" || correctOptions.length > 1
          ? "multi_select"
          : "single_choice";

    if (!draft.question_text) warnings.push("Question text is empty");
    const missingOpts = qType === "written" ? [] : OPTION_KEYS.filter((k) => !optionsObj[k]);
    if (missingOpts.length > 0) {
      warnings.push(`Missing option(s): ${missingOpts.join(", ")}`);
    }
    if (qType !== "written" && correctOptions.length === 0) {
      warnings.push("Correct answer not detected — select A, B, C, or D");
    }

    let status = "ready";
    if (!draft.question_text || missingOpts.length > 0) {
      status = "incomplete";
    } else if (qType !== "written" && correctOptions.length === 0) {
      status = "needs_answer";
    }

    const isCommand =
      typeof draft.is_command_options === "boolean"
        ? draft.is_command_options
        : detectCommandOptions(optionsObj);

    return {
      tempId: `parsed-${idx + 1}-${Math.random().toString(36).slice(2, 7)}`,
      sourceNumber: draft.sourceNumber || idx + 1,
      question_type: qType,
      question_text: draft.question_text,
      option_a: draft.option_a,
      option_b: draft.option_b,
      option_c: draft.option_c,
      option_d: draft.option_d,
      correct_option: correctOptions[0] || "",
      correct_options: correctOptions,
      model_answer: draft.model_answer || "",
      marks: Number(draft.marks || 0),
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
    if (!input) return buildResult([]);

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
        question_type: "single_choice",
        question_text: questionText || "",
        option_a: "",
        option_b: "",
        option_c: "",
        option_d: "",
        correct_options: [],
        rawAnswerHint: "",
        boldLetters: [],
        topic: "",
        explanation: "",
        lastField: "question"
      };
    }

    function commitCurrent() {
      if (!current) return;
      const hasAnyOption = current.option_a || current.option_b || current.option_c || current.option_d;
      if (current.question_text.trim() || hasAnyOption) {
        if (current.correct_options.length === 0 && current.rawAnswerHint) {
          current.correct_options = normalizeCorrectOptionsList(current.rawAnswerHint, {
            A: current.option_a,
            B: current.option_b,
            C: current.option_c,
            D: current.option_d
          });
        }
        if (current.correct_options.length > 1) {
          current.question_type = "multi_select";
        }
        drafts.push(current);
      }
      current = null;
    }

    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();

      if (!trimmed) {
        if (current && current.option_d && (current.correct_options.length > 0 || current.rawAnswerHint)) {
          current.lastField = "post";
        }
        continue;
      }

      if (/^(?:#{1,4}\s*)?(?:\*\*)?(?:Answer\s+Key|Answers\s+Key|Answers|Key)\s*:?(?:\*\*)?$/i.test(trimmed)) {
        commitCurrent();
        inAnswerKeySection = true;
        continue;
      }

      if (inAnswerKeySection) {
        answerKeyLines.push(trimmed);
        continue;
      }

      const horizontalOpts = splitHorizontalOptions(trimmed);
      if (horizontalOpts) {
        if (!current) current = createDraft(drafts.length + 1, "");
        for (const opt of horizontalOpts) {
          current[`option_${opt.letter.toLowerCase()}`] = opt.text;
          if (opt.markedCorrect && !current.correct_options.includes(opt.letter)) {
            current.correct_options.push(opt.letter);
          }
          if (opt.wasWrappedBold) {
            current.boldLetters.push(opt.letter);
          }
          current.lastField = opt.letter;
        }
        continue;
      }

      const singleOpt = matchSingleOptionLine(trimmed);
      if (singleOpt) {
        if (!current) {
          current = createDraft(drafts.length + 1, "");
        } else if (singleOpt.letter === "A" && current.option_a && (current.option_b || current.option_c || current.option_d)) {
          commitCurrent();
          current = createDraft(drafts.length + 1, "");
        }
        current[`option_${singleOpt.letter.toLowerCase()}`] = singleOpt.text;
        if (singleOpt.markedCorrect && !current.correct_options.includes(singleOpt.letter)) {
          current.correct_options.push(singleOpt.letter);
        }
        if (singleOpt.wasWrappedBold) {
          current.boldLetters.push(singleOpt.letter);
        }
        current.lastField = singleOpt.letter;
        continue;
      }

      const meta = matchMetaLine(trimmed);
      if (meta) {
        if (!current && meta.type === "answer") {
          const keyFromSingleLine = parseAnswerKeyBlock([meta.value]);
          if (Object.keys(keyFromSingleLine).length > 0) {
            answerKeyLines.push(meta.value);
            continue;
          }
        }
        if (current) {
          if (meta.type === "answer") {
            current.rawAnswerHint = meta.value;
            current.correct_options = normalizeCorrectOptionsList(meta.value, {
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

      const qHeader = matchQuestionHeader(trimmed);
      if (qHeader) {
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

      if (/^[-_=*]{3,}$/.test(trimmed)) {
        commitCurrent();
        continue;
      }

      if (!current) {
        current = createDraft(drafts.length + 1, stripMarkdownBoldWrapper(trimmed).text);
      } else if (
        current.lastField === "post" ||
        (current.option_d && (current.correct_options.length > 0 || current.rawAnswerHint))
      ) {
        commitCurrent();
        current = createDraft(drafts.length + 1, stripMarkdownBoldWrapper(trimmed).text);
      } else if (current.lastField === "explanation") {
        current.explanation += (current.explanation ? " " : "") + trimmed;
      } else if (OPTION_KEYS.includes(current.lastField)) {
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

    if (answerKeyLines.length > 0) {
      const keyMap = parseAnswerKeyBlock(answerKeyLines);
      drafts.forEach((d, idx) => {
        if (d.correct_options.length === 0) {
          const matched = keyMap[d.sourceNumber] || keyMap[idx + 1] || [];
          d.correct_options = matched;
          if (matched.length > 1) d.question_type = "multi_select";
        }
      });
    }

    const finalized = drafts.map((d, idx) => finalizeItem(d, idx));
    return buildResult(finalized);
  }

  root.RedHatMcqParser = {
    parseMcqText,
    detectCommandOptions,
    normalizeCorrectOption,
    normalizeCorrectOptionsList
  };
})(typeof globalThis !== "undefined" ? globalThis : window);
