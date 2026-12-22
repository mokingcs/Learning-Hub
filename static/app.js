"use strict";

let data = null;
// What is on screen but not saved: the current flashcard and the opened chapter.
const view = { unit: null, card: null, answer: null, chapter: null, hint: false };

const COLORS = { Spanish: "var(--es)", "C programming": "var(--c)" };

// Builds an element. Text always goes in as text, never as HTML.
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else if (key === "style") el.style.cssText = value;
    else if (key in el && key !== "list") el[key] = value;
    else el.setAttribute(key, value);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

const iso = (date) =>
  [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
const today = () => iso(new Date());
const daysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d; };
const duration = (m) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`);

async function request(url, options) {
  const response = await fetch(url, options);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `Server error ${response.status}`);
  return body;
}

function showError(error) {
  document.querySelector(".error")?.remove();
  document.getElementById("main").prepend(h("div", { className: "error", role: "alert" }, `That did not work: ${error.message}`));
}

async function post(action, body = {}) {
  try {
    data = await request(`/api/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, today: today() }),
    });
    render();
    return true;
  } catch (error) {
    showError(error);
    return false;
  }
}

const card = (title, side, ...children) =>
  h("section", { className: "card" },
    title && h("div", { className: "head" }, h("h2", {}, title), h("span", { className: "mute" }, side)),
    ...children);
const cols = (a, b) => h("div", { className: "cols" }, h("div", {}, a), h("div", {}, b));
const header = (title, sub) => h("header", {}, h("h1", {}, title), h("div", { className: "mute" }, sub));
const bar = (part, total, color) => {
  const percent = total ? Math.round((100 * part) / total) : 0;
  return h("div", { className: "bar", role: "img", "aria-label": `${percent} percent` },
    h("div", { style: `width:${percent}%;background:${color}` }));
};
const button = (label, onclick, className) => h("button", { type: "button", onclick, className }, label);

function checkRow(label, done, onchange, side, onremove) {
  return h("div", { className: done ? "row done" : "row" },
    h("input", { type: "checkbox", checked: done, onchange, "aria-label": `Done: ${label}` }),
    h("span", { className: "grow" }, label),
    side && h("span", { className: "mute" }, side),
    onremove && button("Remove", onremove, "plain"));
}

function addForm(placeholder, submit) {
  const input = h("input", { placeholder, required: true, maxLength: 200, "aria-label": placeholder });
  return h("form", { className: "inline", onsubmit: (e) => { e.preventDefault(); submit(input.value); } },
    input, h("button", {}, "Add"));
}

// --- data helpers ---------------------------------------------------------

const allWords = () => data.content.spanish.units.flatMap((u) => u.words);
const cardFor = (word) => data.cards.find((c) => c.word === word);
const dueWords = () => allWords().filter((w) => cardFor(w.es) && cardFor(w.es).due <= today());
const isDone = (key) => data.done.some((d) => d.key === key);
const chaptersDone = () => data.content.c.chapters.filter((c) => isDone(`c:${c.id}`)).length;
const nextChapter = () => data.content.c.chapters.find((c) => !isDone(`c:${c.id}`));
const learned = (unit) => unit.words.filter((w) => (cardFor(w.es)?.box || 0) > 0).length;

function streak() {
  const days = new Set(data.days);
  // A streak stays alive until the end of today.
  let n = days.has(today()) ? 0 : 1;
  let count = 0;
  while (days.has(iso(daysAgo(n)))) { count++; n++; }
  return count;
}

// Every subject: the two built-in ones and your own.
const items = () => [
  { id: "spanish", name: "Spanish", color: "var(--es)" },
  { id: "c", name: "C programming", color: "var(--c)" },
  ...data.subjects.map((s) => ({ id: `subject-${s.id}`, name: s.name, color: "#8a94a3" })),
];
const folderOf = (item) => data.places.find((p) => p.item === item)?.folder_id ?? null;
const itemsIn = (folderId) => items().filter((i) => folderOf(i.id) === folderId);

function progress(id) {
  if (id === "spanish") return `${data.cards.filter((c) => c.box > 0).length} of ${allWords().length} words learned`;
  if (id === "c") return `${chaptersDone()} of ${data.content.c.chapters.length} chapters`;
  const topics = data.topics.filter((t) => `subject-${t.subject_id}` === id);
  return `${topics.filter((t) => t.done_day).length} of ${topics.length} topics done`;
}

function folderPicker(item) {
  const select = h("select", {
    onchange: async () => { if (!(await post("items/move", { item, folder_id: select.value }))) render(); },
  }, h("option", { value: "" }, "No folder"), data.folders.map((f) => h("option", { value: String(f.id) }, f.name)));
  select.value = String(folderOf(item) ?? "");
  return h("label", { className: "picker" }, "Folder", select);
}

async function newSubject(folderId) {
  const name = prompt("What do you want to learn?")?.trim();
  if (name && (await post("subjects/add", { name, folder_id: folderId }))) location.hash = `subject-${data.subjects.at(-1).id}`;
}

async function newFolder() {
  const name = prompt("Name of the new folder?")?.trim();
  if (name && (await post("folders/add", { name }))) location.hash = `folder-${data.folders.at(-1).id}`;
}

// --- screens --------------------------------------------------------------

function folderScreen(folder) {
  const inside = itemsIn(folder.id);
  const outside = items().filter((i) => folderOf(i.id) !== folder.id);
  const move = h("select", { "aria-label": "Subject to move here" },
    outside.map((i) => h("option", { value: i.id }, i.name)));

  return [
    header(folder.name, `${inside.length} ${inside.length === 1 ? "subject" : "subjects"}`),
    inside.length
      ? h("div", { className: "tiles" }, inside.map((i) => h("a", { className: "card tile", href: `#${i.id}` },
          h("h2", {}, i.name), h("span", { className: "mute" }, progress(i.id)))))
      : h("p", { className: "mute" }, "This folder is empty."),
    card("Add to this folder", "",
      h("div", {}, button("+ New subject", () => newSubject(folder.id), "primary")),
      outside.length > 0 && h("form", {
        className: "inline",
        onsubmit: (e) => { e.preventDefault(); post("items/move", { item: move.value, folder_id: folder.id }); },
      }, move, h("button", {}, "Move here"))),
    h("div", {}, button("Delete this folder", async () => {
      if (!confirm(`Delete the folder ${folder.name}? The subjects inside are kept.`)) return;
      if (await post("folders/delete", { id: folder.id })) location.hash = "today";
    })),
  ];
}

function todayScreen() {
  const chapter = nextChapter();
  const words = data.cards.filter((c) => c.box > 0).length;
  const tasks = data.tasks.filter((t) => !t.done_day || t.done_day === today());
  const week = [6, 5, 4, 3, 2, 1, 0].map((n) => {
    const date = daysAgo(n);
    const minutes = data.journal.filter((j) => j.day === iso(date)).reduce((sum, j) => sum + j.minutes, 0);
    return { name: date.toLocaleDateString("en", { weekday: "short" }), minutes };
  });
  const most = Math.max(60, ...week.map((d) => d.minutes));

  return [
    header("Today", new Date().toLocaleDateString("en", { weekday: "long", day: "numeric", month: "long" })),
    cols(
      [
        card("Spanish", `${words} of ${allWords().length} words learned`,
          bar(words, allWords().length, "var(--es)"),
          h("a", { href: "#spanish" }, dueWords().length ? `Review due words (${dueWords().length})` : "Practise words")),
        card("C programming", `${chaptersDone()} of ${data.content.c.chapters.length} chapters`,
          bar(chaptersDone(), data.content.c.chapters.length, "var(--c)"),
          h("a", { href: "#c" }, chapter ? `Next: ${chapter.title}` : "All chapters done")),
        card("Today’s plan", `${tasks.filter((t) => t.done_day).length} of ${tasks.length} done`,
          h("div", {}, tasks.map((t) => checkRow(t.text, !!t.done_day, () => post("tasks/toggle", { id: t.id }), null,
            () => post("tasks/delete", { id: t.id })))),
          addForm("What do you want to do today?", (text) => post("tasks/add", { text }))),
      ],
      [
        card("Streak", "", h("div", { className: "big" }, `${streak()} ${streak() === 1 ? "day" : "days"}`),
          h("div", { className: "mute" }, data.days.includes(today()) ? "Today counts. Nice." : "Study something today to keep it going.")),
        card("Last 7 days", duration(week.reduce((s, d) => s + d.minutes, 0)),
          h("div", { className: "week" }, week.map((d) => h("div", { title: duration(d.minutes) },
            h("i", { style: `height:${Math.round((100 * d.minutes) / most)}px` }),
            h("span", { className: "mute" }, d.name)))),
          h("div", { className: "mute" }, "Counted from the minutes in your journal.")),
      ]),
  ];
}

function shuffle(list) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

// Due words come first, then new ones, then anything from the unit.
function pickCard() {
  const unit = data.content.spanish.units.find((u) => u.id === view.unit);
  const last = view.card?.word.es;
  const pools = [
    unit.words.filter((w) => cardFor(w.es) && cardFor(w.es).due <= today()),
    unit.words.filter((w) => !cardFor(w.es)),
    unit.words,
  ].map((pool) => pool.filter((w) => w.es !== last));
  const pool = pools.find((p) => p.length);
  const word = pool[Math.floor(Math.random() * pool.length)];
  const wrong = shuffle(unit.words.filter((w) => w.en !== word.en)).slice(0, 3);
  view.card = { word, options: shuffle([word, ...wrong].map((w) => w.en)) };
  view.answer = null;
}

async function answer(option) {
  if (view.answer !== null) return;
  view.answer = option;
  const { word } = view.card;
  if (!(await post("cards/answer", { word: word.es, correct: option === word.en }))) view.answer = null;
}

function spanishScreen() {
  const { units } = data.content.spanish;
  if (!units.some((u) => u.id === view.unit)) {
    view.unit = (units.find((u) => learned(u) < u.words.length) || units[0]).id;
    view.card = null;
  }
  if (!view.card) pickCard();
  const { word, options } = view.card;
  const tricky = data.cards.filter((c) => c.misses > 0).sort((a, b) => b.misses - a.misses).slice(0, 5);
  const answered = view.answer !== null;

  return [
    header("Spanish", units.find((u) => u.id === view.unit).title),
    folderPicker("spanish"),
    cols(
      [
        card("Flashcards", "What does it mean?",
          h("div", { className: "flash" }, h("strong", { lang: "es" }, word.es)),
          h("div", { className: "options" }, options.map((o) => h("button", { type: "button", disabled: answered, onclick: () => answer(o) },
            answered && o === word.en ? `✓ ${o}` : answered && o === view.answer ? `✗ ${o}` : o))),
          answered && h("div", { role: "status" }, view.answer === word.en ? "Correct!" : `Not quite. It means “${word.en}”.`),
          answered && button("Next word", () => { pickCard(); render(); }, "primary")),
        card("Your path", "", h("div", {}, units.map((u) => h("div", { className: "row" },
          h("span", { className: "grow" }, u.title),
          h("span", { className: "mute" }, `${learned(u)} / ${u.words.length}`),
          button(u.id === view.unit ? "Practising" : "Practise", () => { view.unit = u.id; view.card = null; render(); }))))),
      ],
      [
        card("Words", "", h("div", { className: "big" }, String(data.cards.filter((c) => c.box > 0).length)),
          h("div", { className: "mute" }, `${dueWords().length} due for review today.`)),
        card("Tricky for you", "", tricky.length
          ? h("div", {}, tricky.map((c) => h("div", { className: "row" },
              h("span", { className: "grow", lang: "es" }, c.word), h("span", { className: "mute" }, `missed ${c.misses}×`))))
          : h("div", { className: "mute" }, "Words you miss show up here.")),
      ]),
  ];
}

function cScreen() {
  const { chapters } = data.content.c;
  const chapter = chapters.find((c) => c.id === view.chapter) || nextChapter() || chapters[chapters.length - 1];
  view.chapter = chapter.id;
  const key = `c:${chapter.id}`;

  return [
    header("C programming", chapter.title),
    folderPicker("c"),
    cols(
      card(chapter.title, isDone(key) ? "Done" : "To do",
        h("p", {}, chapter.explain),
        h("p", {}, h("strong", {}, "Exercise: "), chapter.task),
        h("pre", { tabIndex: 0 }, chapter.code),
        h("div", { className: "mute" }, "Save this as main.c on your computer, then run: cc -Wall main.c -o main && ./main"),
        view.hint && h("div", { className: "note" }, `Hint: ${chapter.hint}`),
        button(view.hint ? "Hide hint" : "Show a hint", () => { view.hint = !view.hint; render(); }),
        button(isDone(key) ? "Mark as not done" : "Mark as done", () => post("done/toggle", { key }), "primary")),
      card("C roadmap", `${chaptersDone()} of ${chapters.length} chapters`, h("div", {}, chapters.map((c, i) =>
        h("div", { className: "row" },
          h("span", { className: "grow" }, `${i + 1} · ${c.title}`),
          isDone(`c:${c.id}`) && h("span", { className: "mute" }, "✓ Done"),
          button(c.id === chapter.id ? "Open" : "Go", () => { view.chapter = c.id; view.hint = false; render(); })))))),
  ];
}

const subjectNames = () => items().map((i) => i.name);

function exportNotes() {
  const lines = data.journal.map((j) => `## ${j.day} · ${j.subject} (${j.minutes} min)\n\n${j.note}\n`);
  const url = URL.createObjectURL(new Blob([`# What I learned\n\n${lines.join("\n")}`], { type: "text/markdown" }));
  h("a", { href: url, download: "study-journal.md" }).click();
  URL.revokeObjectURL(url);
}

function journalScreen() {
  const subject = h("select", {}, subjectNames().map((n) => h("option", {}, n)));
  const minutes = h("input", { type: "number", min: 0, max: 1440, value: "25", required: true });
  const note = h("textarea", { rows: 4, required: true, maxLength: 4000, placeholder: "In your own words" });
  const totals = {};
  for (const j of data.journal.filter((j) => j.day.startsWith(today().slice(0, 7)))) {
    totals[j.subject] = (totals[j.subject] || 0) + j.minutes;
  }
  const month = Object.values(totals).reduce((a, b) => a + b, 0);

  return [
    header("Journal", "Everything you have learned, in one place"),
    cols(
      card("History", "Newest first", data.journal.length
        ? h("div", {}, data.journal.map((j) => h("div", { className: "row" },
            h("div", { className: "grow" },
              h("div", { className: "mute" }, `${j.subject} · ${j.day} · ${j.minutes} min`),
              h("div", { className: "note" }, j.note)),
            button("Delete", () => confirm("Delete this entry?") && post("journal/delete", { id: j.id }), "plain"))))
        : h("div", { className: "mute" }, "Nothing yet. Write your first entry."),
        data.journal.length > 0 && button("Export notes", exportNotes)),
      [
        card("What did you learn?", "", h("form", {
          onsubmit: (e) => {
            e.preventDefault();
            post("journal/add", { subject: subject.value, minutes: minutes.value, note: note.value });
          },
        }, h("label", {}, "Subject", subject), h("label", {}, "Minutes", minutes), h("label", {}, "Note", note),
          h("button", { className: "primary" }, "Save entry"))),
        card("This month", "", h("div", { className: "big" }, duration(month)),
          Object.entries(totals).map(([name, m]) => [
            h("div", { className: "mute" }, `${name}: ${duration(m)}`), bar(m, month, COLORS[name] || "var(--ok)")])),
      ]),
  ];
}

function subjectScreen(subject) {
  const topics = data.topics.filter((t) => t.subject_id === subject.id);
  const done = topics.filter((t) => t.done_day).length;
  return [
    header(subject.name, `${done} of ${topics.length} topics done`),
    folderPicker(`subject-${subject.id}`),
    card("Topics", "", bar(done, topics.length, "var(--ok)"),
      h("div", {}, topics.map((t) => checkRow(t.name, !!t.done_day, () => post("topics/toggle", { id: t.id }), null,
        () => post("topics/delete", { id: t.id })))),
      addForm("Add a topic to learn", (name) => post("topics/add", { subject_id: subject.id, name }))),
    h("div", {}, button("Delete this subject", async () => {
      if (!confirm(`Delete ${subject.name} and its topics?`)) return;
      if (await post("subjects/delete", { id: subject.id })) location.hash = "today";
    })),
  ];
}

// --- shell ----------------------------------------------------------------

function render() {
  const route = location.hash.slice(1) || "today";
  const link = (id, name, color, className) =>
    h("a", { href: `#${id}`, className, "aria-current": id === route ? "page" : null },
      h("span", { className: "dot", style: `background:${color}` }), name);
  const itemLink = (i, className) => link(i.id, i.name, i.color, className);

  document.getElementById("nav").replaceChildren(
    h("div", { className: "brand" }, "Study Desk"),
    link("today", "Today", "var(--ink)"),
    ...data.folders.map((f) => h("div", { className: "group" },
      h("a", { href: `#folder-${f.id}`, className: "folder", "aria-current": `folder-${f.id}` === route ? "page" : null },
        h("span", { "aria-hidden": "true" }, "📁"), f.name),
      itemsIn(f.id).map((i) => itemLink(i, "child")))),
    ...itemsIn(null).map((i) => itemLink(i)),
    link("journal", "Journal", "var(--ok)"),
    button("+ New folder", newFolder),
    button("+ Add subject", () => newSubject(null)));

  const subject = data.subjects.find((s) => `subject-${s.id}` === route);
  const folder = data.folders.find((f) => `folder-${f.id}` === route);
  const screen = subject ? () => subjectScreen(subject)
    : folder ? () => folderScreen(folder)
    : { spanish: spanishScreen, c: cScreen, journal: journalScreen }[route] || todayScreen;
  document.getElementById("main").replaceChildren(...screen());
}

window.addEventListener("hashchange", () => data && render());

request("/api/state").then((state) => { data = state; render(); }).catch(showError);
