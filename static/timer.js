"use strict";
// A study timer. It saves when it started and calculates the rest, so it is right after a reload or when the phone slept.
// Saved as { item, rounds, before, since }: `before` is the time until the last pause, `since` is empty while paused.

const MINUTE = 60000, WORK = 25 * MINUTE, BREAK = 5 * MINUTE;

const timer = () => saved.get("timer", null);
const elapsed = (t) => t.before + (t.since ? Math.max(0, Date.now() - t.since) : 0);

// With rounds, 25 minutes of work are followed by 5 of break. Only work counts as studying.
function timerParts(t) {
  const time = elapsed(t);
  if (!t.rounds) return { studied: time, onBreak: false, shown: time };
  const full = Math.floor(time / (WORK + BREAK)), rest = time % (WORK + BREAK);
  return { studied: full * WORK + Math.min(rest, WORK), onBreak: rest >= WORK, shown: rest < WORK ? WORK - rest : WORK + BREAK - rest };
}

function clock(ms) {
  const seconds = Math.floor(ms / 1000), hours = Math.floor(seconds / 3600);
  const two = (n) => String(n).padStart(2, "0");
  return `${hours ? `${hours}:` : ""}${two(Math.floor(seconds / 60) % 60)}:${two(seconds % 60)}`;
}

const timerSubject = (t) => items().find((i) => i.id === t.item) || items()[0] || { name: "General" };

function startTimer(item, rounds) {
  saved.set("timer", { item, rounds, before: 0, since: Date.now() });
  render();
}

function pauseTimer() {
  const t = timer();
  saved.set("timer", { ...t, before: elapsed(t), since: t.since ? null : Date.now() });
  render();
}

function stopTimer() {
  const t = timer();
  const minutes = Math.min(1440, Math.max(1, Math.round(timerParts(t).studied / MINUTE)));
  saved.set("timed", { subject: timerSubject(t).name, minutes });
  saved.set("timer", null);
  if (location.hash === "#journal") render(); else location.hash = "journal";
}

function timerPill() {
  const t = timer();
  if (!t) return [];
  return [h("span", { className: "timer-name" }, timerSubject(t).name), h("span", { id: "clock", role: "timer" }),
    iconButton(t.since ? "pause" : "play", t.since ? "Pause timer" : "Continue timer", pauseTimer),
    iconButton("stop", "Stop timer and write it down", stopTimer)];
}

let wasOnBreak = null;
function showTimer() {
  const pill = document.getElementById("timer");
  pill.replaceChildren(...timerPill());
  pill.hidden = !timer();
  wasOnBreak = null;
  tick();
}

function tick() {
  const t = timer(), face = document.getElementById("clock");
  if (!t || !face) return;
  const { onBreak, shown } = timerParts(t);
  face.textContent = `${onBreak ? "Break " : ""}${clock(shown)}`;
  document.getElementById("timer").classList.toggle("on-break", onBreak);
  if (wasOnBreak !== null && wasOnBreak !== onBreak) toast(onBreak ? "Time for a 5 minute break." : "Break is over. Back to work.");
  wasOnBreak = onBreak;
}
setInterval(tick, 1000);
// Another tab started, paused or stopped it.
addEventListener("storage", (e) => { if (e.key === "timer" && data) showTimer(); });

function timerCard() {
  if (timer() || !items().length) return null;
  const subject = h("select", {}, items().map((i) => h("option", { value: i.id }, i.name)));
  const rounds = h("input", { type: "checkbox", className: "switch", role: "switch", checked: saved.get("rounds", false) });
  return card("Study timer", "", h("form", {
    onsubmit: (e) => { e.preventDefault(); saved.set("rounds", rounds.checked); startTimer(subject.value, rounds.checked); },
  }, field("Subject", subject),
    h("label", { className: "switch-row" }, h("span", { className: "grow" }, "25 min work, 5 min break"), rounds),
    h("button", { className: "primary" }, "Start")));
}
