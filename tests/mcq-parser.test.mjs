import test from "node:test";
import assert from "node:assert/strict";
import "../public/js/mcq-parser.js";

const { parseMcqText, detectCommandOptions } = globalThis.RedHatMcqParser;

test("parses standard numbered MCQs with Answer line and Red Hat commands", () => {
  const input = `
1. Which command adds an existing user \`rohan\` to the \`wheel\` group?
A) usermod -G wheel rohan
B) usermod -aG wheel rohan
C) usermod -g wheel rohan
D) groupadd -a rohan wheel
Answer: B
Topic: Users & Groups

2. Which command sets static hostname permanently?
a. hostname servera
b. hostnamectl set-hostname servera
c. nmcli general host servera
d. systemctl set-hostname servera
Correct Answer: B
Explanation: hostnamectl persists the static hostname in /etc/hostname.
  `;

  const res = parseMcqText(input);
  assert.equal(res.stats.total, 2);
  assert.equal(res.stats.ready, 2);

  assert.equal(res.items[0].option_a, "usermod -G wheel rohan");
  assert.equal(res.items[0].option_b, "usermod -aG wheel rohan");
  assert.equal(res.items[0].correct_option, "B");
  assert.equal(res.items[0].topic, "Users & Groups");
  assert.equal(res.items[0].is_command_options, true);

  assert.equal(res.items[1].correct_option, "B");
  assert.match(res.items[1].explanation, /\/etc\/hostname/);
});

test("parses horizontal options, inline star/correct markers, and bold options", () => {
  const input = `
Q1. Which command creates a soft link?
(A) ln /etc/hosts /tmp/h   (B) ln -s /tmp/h /etc/hosts   (C) ln -s /etc/hosts /tmp/h *   (D) cp -l /etc/hosts /tmp/h

Q2. Which command exits vim without saving?
A. :wq!
B. :q! [correct]
C. :x!
D. :exit

Q3. Which directory holds custom dnf repo files?
A) /etc/dnf/repos/
B) /var/cache/dnf/
**C) /etc/yum.repos.d/**
D) /usr/share/repos/
  `;

  const res = parseMcqText(input);
  assert.equal(res.stats.total, 3);
  assert.equal(res.stats.ready, 3);
  assert.equal(res.items[0].correct_option, "C");
  assert.equal(res.items[0].option_c, "ln -s /etc/hosts /tmp/h");
  assert.equal(res.items[1].correct_option, "B");
  assert.equal(res.items[1].option_b, ":q!");
  assert.equal(res.items[2].correct_option, "C");
  assert.equal(res.items[2].option_c, "/etc/yum.repos.d/");
});

test("parses separate Answer Key section at the bottom", () => {
  const input = `
1. Which command displays disk usage summary of /var/log?
A) df -h /var/log
B) du -sh /var/log
C) ls -lh /var/log
D) du -a /var/log

2. Which command checks sudoers syntax safely?
A) vim /etc/sudoers
B) sudoedit /etc/sudoers
C) visudo
D) chkconfig sudoers

Answer Key:
1. B
2. C
  `;

  const res = parseMcqText(input);
  assert.equal(res.stats.total, 2);
  assert.equal(res.stats.ready, 2);
  assert.equal(res.items[0].correct_option, "B");
  assert.equal(res.items[1].correct_option, "C");
});

test("flags missing answer as needs_answer without dropping options", () => {
  const input = `
What is the default SELinux enforcing mode command at runtime?
A) setenforce 0
B) setenforce 1
C) sestatus
D) restorecon -Rv /
  `;

  const res = parseMcqText(input);
  assert.equal(res.stats.total, 1);
  assert.equal(res.stats.needsAnswer, 1);
  assert.equal(res.items[0].status, "needs_answer");
  assert.equal(res.items[0].correct_option, "");
  assert.equal(res.items[0].is_command_options, true);
});

test("matches option text when Answer line contains the option string instead of letter", () => {
  const input = `
1. Which command edits /etc/sudoers safely?
A) vim /etc/sudoers
B) sudoedit /etc/sudoers
C) visudo
D) nano /etc/sudoers
Answer: visudo
  `;
  const res = parseMcqText(input);
  assert.equal(res.stats.ready, 1);
  assert.equal(res.items[0].correct_option, "C");
});

test("parses JSON exported questions cleanly", () => {
  const jsonInput = JSON.stringify([
    {
      question: "Which command shows active systemd services?",
      options: {
        A: "systemctl list-units --type=service",
        B: "service --all",
        C: "journalctl -u",
        D: "ps -ef"
      },
      correct: "A"
    }
  ]);

  const res = parseMcqText(jsonInput);
  assert.equal(res.stats.total, 1);
  assert.equal(res.stats.ready, 1);
  assert.equal(res.items[0].correct_option, "A");
});

test("detectCommandOptions distinguishes prose options from Linux commands", () => {
  assert.equal(
    detectCommandOptions({
      A: "/tmp/file2 becomes a broken link",
      B: "/tmp/file2 is automatically deleted",
      C: "The file remains normally accessible",
      D: "The file becomes empty (0 bytes)"
    }),
    false
  );
  assert.equal(
    detectCommandOptions({
      A: "systemctl disable httpd",
      B: "systemctl stop httpd",
      C: "systemctl block httpd",
      D: "systemctl mask httpd"
    }),
    true
  );
});

test("auto-detects multi-select MCQs via Answer: A, C and multiple star markers", () => {
  const input = `
1. Which TWO commands inspect disk space usage?
A) df -h *
B) du -sh /var *
C) free -m
D) uptime

2. Which two files configure static name resolution and DNS?
A) /etc/hosts
B) /etc/fstab
C) /etc/resolv.conf
D) /etc/passwd
Answer: A, C
  `;
  const res = parseMcqText(input);
  assert.equal(res.stats.total, 2);
  assert.equal(res.stats.ready, 2);
  assert.equal(res.items[0].question_type, "multi_select");
  assert.deepEqual(res.items[0].correct_options, ["A", "B"]);
  assert.equal(res.items[1].question_type, "multi_select");
  assert.deepEqual(res.items[1].correct_options, ["A", "C"]);
});
