"use strict";
// The screens and everything that talks to the server. Needs ui.js, words.js and timer.js.

let data = null;
// What is on screen but not saved, such as the current flashcard and the opened chapter.
const view = { unit: null, question: null, extra: null, review: null, chapter: null, hint: false, deck: null };

const TINTS = ["var(--purple)", "var(--teal)", "var(--pink)", "var(--brown)"];
const iso = (date) =>
  [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
const today = () => iso(new Date());
const daysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d; };
const duration = (m) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`);

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const niceDate = (day) => new Date(`${day}T12:00`).toLocaleDateString("en", { weekday: "short", day: "numeric", month: "short" });
const daysUntil = (day) => Math.round((new Date(`${day}T12:00`) - new Date(`${today()}T12:00`)) / 864e5);

// Small settings that belong to this browser and not to your data.
const saved = {
  get(name, fallback) { try { return JSON.parse(localStorage.getItem(name)) ?? fallback; } catch { return fallback; } },
  set(name, value) { localStorage.setItem(name, JSON.stringify(value)); },
};

// --- server and offline ---------------------------------------------------

async function request(url, options) {
  let response;
  try {
    response = await fetch(url, options);
  } catch {
    setOffline(true);
    throw Object.assign(new Error("there is no connection to the server"), { offline: true });
  }
  // The service worker marks answers that come from this device because the server is out of reach.
  setOffline(response.headers.has("X-From-Cache"));
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(body.error || `Server error ${response.status}`), { status: response.status });
  return body;
}

const send = (action, body) => request(`/api/${action}`, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

let offline = false;
function setOffline(value) {
  offline = value;
  const waiting = saved.get("waiting", []).length;
  const label = document.getElementById("offline");
  label.hidden = !offline && !waiting;
  label.textContent = `${offline ? "Offline" : "Not sent yet"}${waiting ? ` · ${plural(waiting, "answer")} saved` : ""}`;
}

// Word answers given offline wait here, each with the day it was given.
function keepForLater(body) {
  saved.set("waiting", [...saved.get("waiting", []), body]);
  applyAnswer(body);
  setOffline(true);
}

// The same rules as grade() in server.py, so an offline review looks right.
const INTERVALS = [0, 1, 3, 7, 14, 30];
function applyAnswer({ word, typed, correct, today: day }) {
  const table = typed ? data.typed : data.cards;
  let row = table.find((c) => c.word === word);
  if (!row) table.push(row = { word, box: 0, due: null, misses: 0 });
  if (!data.days.includes(day)) data.days.push(day);
  if (correct && row.due && row.due > day) return;
  row.box = correct ? Math.min(row.box + 1, INTERVALS.length - 1) : 0;
  if (!correct) row.misses++;
  const due = new Date(`${day}T12:00`);
  due.setDate(due.getDate() + INTERVALS[row.box]);
  row.due = iso(due);
}

// One at a time and in order. Gives false when the server is still out of reach.
let sending = null;
function sendWaiting() {
  sending ??= (async () => {
    await null;  // so that `sending` is set before this can finish
    try {
      while (saved.get("waiting", []).length) {
        const [first] = saved.get("waiting", []);
        try {
          data = await send("cards/answer", first);
        } catch (error) {
          if (error.status !== 400) return false;
          showError(error);  // the server will never accept this one, so do not keep trying
        }
        saved.set("waiting", saved.get("waiting", []).slice(1));
      }
      return true;
    } finally {
      sending = null;
      setOffline(offline);
    }
  })();
  return sending;
}

async function load() {
  const sent = await sendWaiting();
  data = await request(`/api/state?today=${today()}`);
  if (!sent) saved.get("waiting", []).forEach(applyAnswer);
  render();
}

async function post(action, body = {}) {
  const change = { ...body, today: today() };
  try {
    if (!(await sendWaiting())) throw Object.assign(new Error("there is no connection to the server"), { offline: true });
    data = await send(action, change);
  } catch (error) {
    if (!error.offline || action !== "cards/answer") {
      showError(error);
      return false;
    }
    keepForLater(change);
  }
  clearToast();
  render();
  return true;
}

// Deletes a task or topic at once, with a few seconds to change your mind.
async function removeWithUndo(table, row, name) {
  if (!(await post(`${table}/delete`, { id: row.id }))) return;
  toast(`Deleted ${name}.`, { seconds: 8, action: ["Undo", () => post(`${table}/restore`, row)] });
}

// --- data helpers ---------------------------------------------------------

const isDone = (key) => data.done.some((d) => d.key === key);
const chaptersOf = (id) => data.content[id]?.chapters;
const nextChapter = (id) => chaptersOf(id).find((c) => !isDone(`${id}:${c.id}`));

function streak() {
  const days = new Set(data.days);
  // A streak stays alive until the end of today.
  let n = days.has(today()) ? 0 : 1;
  let count = 0;
  while (days.has(iso(daysAgo(n)))) { count++; n++; }
  return count;
}

// Every subject: the lesson files in content/ and the ones you made on the site.
const items = () => [
  ...Object.entries(data.content).map(([id, { name, chapters }]) =>
    ({ id, name, color: chapters ? "var(--c)" : "var(--es)", icon: chapters ? "code" : "language" })),
  ...data.subjects.map((s) => ({ id: `subject-${s.id}`, name: s.name, color: TINTS[s.id % TINTS.length], icon: "subject" })),
];
const folderOf = (item) => data.places.find((p) => p.item === item)?.folder_id ?? null;
const itemsIn = (folderId) => items().filter((i) => folderOf(i.id) === folderId);

// How far a subject is, and what to do next in it.
function progress(id) {
  if (id === "spanish" && !chaptersOf(id)) {
    const due = dueWords().length;
    return { done: learnedWords().length, total: allWords().length, unit: "words",
      next: due ? `${plural(due, "word")} to review` : "Practise words", href: due ? "#review" : "#spanish" };
  }
  if (chaptersOf(id)) {
    const chapter = nextChapter(id);
    return { done: chaptersOf(id).filter((c) => isDone(`${id}:${c.id}`)).length, total: chaptersOf(id).length, unit: "chapters",
      next: chapter ? `Next: ${chapter.title}` : "All chapters done" };
  }
  const topics = data.topics.filter((t) => `subject-${t.subject_id}` === id);
  const cards = cardTotals(id);
  if (!topics.length && cards.total) {
    return { done: cards.learned, total: cards.total, unit: "cards",
      next: cards.due + cards.new ? `Practise ${cards.due + cards.new} cards` : "All cards done for today" };
  }
  const open = topics.find((t) => !t.done_day);
  return { done: topics.filter((t) => t.done_day).length, total: topics.length, unit: "topics",
    next: open ? `Next: ${open.name}` : topics.length ? "All topics done" : "Add your first topic" };
}
const decksOf = (item) => data.decks.filter((d) => d.item === item);
const cardTotals = (item) => decksOf(item).reduce((sum, d) => ({
  total: sum.total + d.total, learned: sum.learned + d.learned, due: sum.due + d.due, new: sum.new + d.new,
}), { total: 0, learned: 0, due: 0, new: 0 });
const amount = ({ done, total, unit }) => `${done} of ${total} ${unit}`;
const itemBadge = (i) => badge(i.icon, i.color);

function folderPicker(item) {
  const select = h("select", {
    onchange: async () => { if (!(await post("items/move", { item, folder_id: select.value }))) render(); },
  }, h("option", { value: "" }, "No folder"), data.folders.map((f) => h("option", { value: String(f.id) }, f.name)));
  select.value = String(folderOf(item) ?? "");
  return h("label", { className: "picker" }, "Folder", select);
}

async function newSubject(folderId) {
  const name = await ask({ title: "New subject", field: "What do you want to learn?", action: "Add" });
  if (name && (await post("subjects/add", { name, folder_id: folderId }))) location.hash = `subject-${data.subjects.at(-1).id}`;
}

const rename = (action, row, title) => async () => {
  const name = await ask({ title, field: "New name", value: row.name, action: "Rename" });
  if (name && name !== row.name) post(action, { id: row.id, name });
};

async function newFolder() {
  const name = await ask({ title: "New folder", field: "Folder name", action: "Create" });
  if (name && (await post("folders/add", { name }))) location.hash = `folder-${data.folders.at(-1).id}`;
}

// --- imported cards and files ----------------------------------------------

const MAX_UPLOAD = 100 * 1024 * 1024;
const fileSize = (bytes) => (bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1e3))} kB` : `${(bytes / 1e6).toFixed(1)} MB`);

async function importFiles(item, files) {
  const messages = [];
  let failed = false;
  for (const file of files) {
    toast(`Importing ${file.name}…`);
    try {
      if (file.size > MAX_UPLOAD) throw new Error("files can be 100 MB at most");
      const query = new URLSearchParams({ item, name: file.name, today: today() });
      const { message, ...state } = await request(`/api/files/add?${query}`, {
        method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: file,
      });
      data = state;
      messages.push(message);
    } catch (error) {
      failed = true;
      messages.push(`${file.name} was not imported: ${error.message}.`);
    }
  }
  render();
  toast(messages.join("\n"), { error: failed });
}

function materialCard(item) {
  const decks = decksOf(item).filter((d) => !d.own);
  const files = data.files.filter((f) => f.item === item);
  const picker = h("input", {
    type: "file", multiple: true, hidden: true, accept: ".apkg,.pdf,.docx,.doc",
    onchange: () => { if (picker.files.length) importFiles(item, [...picker.files]); },
  });
  const remove = (name, message, action, id) => async () => {
    if (await ask({ title: `Delete “${name}”?`, message, action: "Delete", danger: true })) post(action, { id });
  };

  return card("Imported cards and files", "",
    decks.length + files.length
      ? h("div", {},
          decks.map((d) => h("div", { className: "row" }, icon("cards"),
            h("div", { className: "grow" }, d.name, h("div", { className: "mute" }, `${d.learned} of ${d.total} cards learned`)),
            iconButton("close", `Delete ${d.name}`,
              remove(d.name, "Its cards and your progress on them are deleted. You can’t undo this.", "decks/delete", d.id)))),
          files.map((f) => h("div", { className: "row" }, icon("file"),
            h("div", { className: "grow" },
              h("a", { href: `/files/${f.id}`, target: "_blank", rel: "noopener" }, f.name),
              h("div", { className: "mute" }, `${fileSize(f.size)} · ${f.kind === "pdf" ? "Opens here" : "Downloads"}`)),
            iconButton("close", `Delete ${f.name}`, remove(f.name, "You can’t undo this.", "files/delete", f.id)))))
      : h("div", { className: "mute" }, "Import Anki decks (.apkg), PDFs and Word files."),
    h("div", { className: "actions" }, button("Import", () => picker.click()), picker));
}

// "question ; answer" or "question <tab> answer" on each line. Gives the cards, and the lines that are not one.
function readCards(text) {
  const cards = [], wrong = [];
  for (const line of text.split("\n").map((l) => l.trim()).filter(Boolean)) {
    const at = line.search(/[;\t]/);
    const [front, back] = [line.slice(0, at).trim(), line.slice(at + 1).trim()];
    if (at > 0 && front && back) cards.push({ front, back }); else wrong.push(line);
  }
  return { cards, wrong };
}

async function pasteCards(item) {
  const box = h("textarea", { rows: 8, required: true, placeholder: "What is 1NF? ; Every value is atomic", "aria-label": "Cards" });
  const problem = h("p", { className: "problem", role: "alert" });
  const cards = await sheet({
    title: "Paste cards", message: "One card on each line: question ; answer", body: [box, problem], action: "Add cards",
    submit: () => {
      const result = readCards(box.value);
      problem.textContent = result.wrong.length ? `This line has no question or answer: ${result.wrong[0]}`
        : result.cards.length > 500 ? "Add 500 cards at most in one go." : result.cards.length ? "" : "There are no cards yet.";
      return problem.textContent ? null : result.cards;
    },
  });
  if (cards && (await post("own/add", { item, cards }))) toast(`Added ${plural(cards.length, "card")}.`, { seconds: 8 });
}

async function editCard(own) {
  const front = h("textarea", { rows: 2, required: true, maxLength: 2000, value: own.front });
  const back = h("textarea", { rows: 3, required: true, maxLength: 2000, value: own.back });
  const change = await sheet({
    title: "Edit card", body: [field("Question", front), field("Answer", back)], action: "Save",
    submit: () => (front.value.trim() && back.value.trim() ? { front: front.value, back: back.value } : null),
  });
  if (change) post("own/edit", { id: own.id, ...change });
}

function ownCards(item) {
  const own = data.own.filter((c) => c.item === item);
  const totals = cardTotals(item);
  const front = h("input", { id: "own-front", required: true, maxLength: 2000, autocomplete: "off" });
  const back = h("input", { id: "own-back", required: true, maxLength: 2000, autocomplete: "off" });
  const remove = async (c) => {
    if (await ask({ title: "Delete this card?", message: "Your progress on it is deleted too. You can’t undo this.", action: "Delete", danger: true })) {
      post("own/delete", { id: c.id });
    }
  };
  return card("My cards", totals.total ? `${totals.due} to review, ${totals.new} new` : "",
    totals.total > 0 && h("a", { className: "button primary", href: `#cards-${item}` }, "Practise cards"),
    h("form", {
      onsubmit: async (e) => {
        e.preventDefault();
        const typed = { front: front.value, back: back.value };
        front.value = back.value = "";
        if (await post("own/add", { item, cards: [typed] })) return document.getElementById("own-front")?.focus();
        [front.value, back.value] = [typed.front, typed.back];
      },
    }, field("Question", front), field("Answer", back),
      h("div", { className: "actions" }, h("button", {}, "Add card"), button("Paste many", () => pasteCards(item)))),
    own.length > 0 && h("details", {
      open: view.openCards === item, ontoggle: (e) => { view.openCards = e.target.open ? item : null; },
    }, h("summary", {}, `Your own cards (${own.length})`), own.map((c) => h("div", { className: "row" },
      h("div", { className: "grow" }, h("div", { className: "note" }, c.front), h("div", { className: "mute note" }, c.back)),
      iconButton("edit", `Edit ${c.front}`, () => editCard(c)),
      iconButton("close", `Delete ${c.front}`, () => remove(c))))));
}

async function loadCard(item) {
  const last = view.deck?.item === item ? view.deck.card?.id : null;
  const deck = view.deck = { item, card: null, shown: false, loading: true };
  try {
    const { card } = await request(`/api/next-card?${new URLSearchParams({ item, today: today(), last: last || 0 })}`);
    if (view.deck !== deck) return;
    Object.assign(deck, { card, loading: false });
    if (location.hash === `#cards-${item}`) {
      render();
      document.getElementById("show")?.focus();
    }
  } catch (error) {
    if (view.deck === deck) view.deck = null;
    showError(error);
  }
}

async function gradeCard(correct) {
  const { item, card, busy } = view.deck;
  if (busy) return;
  view.deck.busy = true;
  if (await post("decks/answer", { id: card.id, correct })) await loadCard(item);
  else if (view.deck) view.deck.busy = false;
}

function cardsScreen(item) {
  if (view.deck?.item !== item.id) loadCard(item.id);
  const { card: current, shown, loading } = view.deck;
  const cards = cardTotals(item.id);
  const head = header(`${item.name} cards`, `${cards.due} to review, ${cards.new} new`,
    h("a", { className: "button", href: `#${item.id}` }, "Close"));
  if (loading) return [head];
  if (!current) {
    return [head, card(cards.total ? "Done for today" : "No cards yet", "",
      h("p", { className: "mute" }, cards.total ? "Cards come back when it is time to review them." : "Type a card or import an Anki deck first."))];
  }
  const show = () => { view.deck.shown = true; render(); document.getElementById("good").focus(); };
  return [head, h("section", { className: "card study", style: `--tint:${item.color}` },
    h("div", { className: "flash long" }, h("div", { className: "note" }, current.front),
      shown && h("div", { className: "note answer", role: "status" }, current.back)),
    shown
      ? h("div", { className: "options" },
          h("button", { type: "button", className: "option", onclick: () => gradeCard(false) }, key("1"), "Again"),
          h("button", { type: "button", id: "good", className: "option", onclick: () => gradeCard(true) }, key("2"), "I knew it"))
      : h("button", { type: "button", id: "show", className: "primary", onclick: show }, "Show answer"))];
}

// --- screens --------------------------------------------------------------

function folderScreen(folder) {
  const inside = itemsIn(folder.id);
  const outside = items().filter((i) => folderOf(i.id) !== folder.id);
  const move = h("select", { "aria-label": "Subject to move here" },
    outside.map((i) => h("option", { value: i.id }, i.name)));

  return [
    header(folder.name, plural(inside.length, "subject"), null, rename("folders/rename", folder, "Rename folder")),
    inside.length
      ? h("div", { className: "tiles" }, inside.map((i) => {
          const p = progress(i.id);
          return h("a", { className: "card tile", href: `#${i.id}` }, itemBadge(i),
            h("div", {}, h("h2", {}, i.name), h("span", { className: "mute" }, amount(p))), bar(p.done, p.total, i.color));
        }))
      : h("p", { className: "mute" }, "This folder is empty."),
    card("Add to this folder", "",
      h("div", {}, button("New subject", () => newSubject(folder.id), "primary")),
      outside.length > 0 && h("form", {
        className: "inline",
        onsubmit: (e) => { e.preventDefault(); post("items/move", { item: move.value, folder_id: folder.id }); },
      }, move, h("button", {}, "Move here"))),
    h("div", {}, button("Delete folder", async () => {
      if (!(await ask({ title: `Delete “${folder.name}”?`, message: "The subjects inside are kept.", action: "Delete", danger: true }))) return;
      if (await post("folders/delete", { id: folder.id })) location.hash = "today";
    }, "danger")),
  ];
}

// "about 2 topics a day", or "about 1 topic every 3 days".
function pace(left, days) {
  if (!left) return "All topics done";
  if (days < 1) return "Last chance to review";
  return left >= days ? `About ${plural(Math.ceil(left / days), "topic")} a day` : days / left < 2 ? "About 1 topic a day"
    : `About 1 topic every ${Math.floor(days / left)} days`;
}

function examsCard() {
  const exams = data.subjects.filter((s) => s.exam && s.exam >= today()).sort((a, b) => a.exam.localeCompare(b.exam));
  if (!exams.length) return null;
  const planned = new Set(data.tasks.filter((t) => !t.done_day).map((t) => t.text));
  return card("Exams", "", h("div", {}, exams.map((s) => {
    const days = daysUntil(s.exam);
    const open = data.topics.filter((t) => t.subject_id === s.id && !t.done_day);
    const task = (t) => `${s.name}: ${t.name}`.slice(0, 200);
    const next = open.find((t) => !planned.has(task(t)));
    return h("div", { className: "row" },
      h("div", { className: "grow" }, h("a", { href: `#subject-${s.id}` }, h("strong", {}, s.name)),
        h("div", {}, `${days ? plural(days, "day") : "Today"}, ${plural(open.length, "topic")} left`),
        h("div", { className: "mute" }, `${niceDate(s.exam)} · ${pace(open.length, days)}`)),
      next && h("button", { type: "button", title: `Adds “${next.name}” to today’s plan`,
        onclick: () => post("tasks/add", { text: task(next) }) }, "Plan next topic"));
  })));
}

function todayScreen() {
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
        examsCard(),
        card("Continue learning", "", !items().length && h("p", { className: "mute" }, "Add your first subject to start."),
          h("div", {}, items().map((i) => {
          const p = progress(i.id);
          return h("a", { className: "row", href: p.href || `#${i.id}` }, itemBadge(i),
            h("div", { className: "grow stack" },
              h("div", { className: "head" }, h("strong", {}, i.name), h("span", { className: "mute" }, amount(p))),
              bar(p.done, p.total, i.color),
              h("span", { className: "mute" }, p.next)),
            icon("chevron", 16));
        }))),
        card("Today’s plan", `${tasks.filter((t) => t.done_day).length} of ${tasks.length} done`,
          h("div", {}, tasks.map((t) => checkRow({
            id: `task-${t.id}`, label: t.text, done: !!t.done_day,
            onchange: () => post("tasks/toggle", { id: t.id }),
            onedit: (text) => post("tasks/edit", { id: t.id, text }),
            onremove: () => removeWithUndo("tasks", t, t.text),
          }))),
          addForm("What do you want to do today?", (text) => post("tasks/add", { text }))),
      ],
      [
        timerCard(),
        card("Streak", "", h("div", { className: "big" }, plural(streak(), "day")),
          h("div", { className: "mute" }, data.days.includes(today()) ? "You studied today." : "Study something today to keep it going.")),
        card("Last 7 days", duration(week.reduce((s, d) => s + d.minutes, 0)),
          h("div", { className: "week" }, week.map((d) => h("div", { title: duration(d.minutes) },
            h("i", { className: d.minutes ? "some" : "", style: `height:${Math.round((100 * d.minutes) / most)}px` }),
            h("span", { className: "mute" }, d.name)))),
          h("div", { className: "mute" }, "From the minutes in your journal")),
      ]),
  ];
}

function chaptersScreen(id) {
  const { name, run, chapters } = data.content[id];
  if (!chapters.length) return [header(name, "No lessons yet", folderPicker(id)), ownCards(id), materialCard(id)];
  // Two courses can use the same chapter id, so remember which course is open too.
  const chapter = chapters.find((c) => `${id}:${c.id}` === view.chapter) || nextChapter(id) || chapters[chapters.length - 1];
  const key = `${id}:${chapter.id}`;
  if (view.chapter !== key) Object.assign(view, { chapter: key, hint: false });

  return [
    header(name, amount(progress(id)), folderPicker(id)),
    cols(
      card(chapter.title, isDone(key) ? "Done" : "To do",
        h("p", {}, chapter.explain),
        h("p", {}, h("strong", {}, "Exercise: "), chapter.task),
        h("pre", { tabIndex: 0 }, chapter.code),
        run && h("div", { className: "mute" }, run),
        view.hint && h("div", { className: "note" }, `Hint: ${chapter.hint}`),
        h("div", { className: "actions" },
          button(isDone(key) ? "Mark as not done" : "Mark as done", () => post("done/toggle", { key }), isDone(key) ? "" : "primary"),
          button(view.hint ? "Hide hint" : "Show hint", () => { view.hint = !view.hint; render(); }))),
      [card("Chapters", "", h("div", {}, chapters.map((c, i) =>
        h("button", {
          type: "button", className: "row", "aria-current": c.id === chapter.id ? "true" : null,
          onclick: () => { view.chapter = `${id}:${c.id}`; view.hint = false; render(); scrollTo(0, 0); },
        }, h("span", { className: "grow" }, `${i + 1}. ${c.title}`),
          isDone(`${id}:${c.id}`) ? h("span", { className: "mute" }, "Done") : icon("chevron", 16))))), ownCards(id), materialCard(id)]),
  ];
}

const subjectNames = () => items().map((i) => i.name);

function exportNotes() {
  const lines = data.journal.map((j) => `## ${j.day} · ${j.subject} (${j.minutes} min)\n\n${j.note}\n`);
  const url = URL.createObjectURL(new Blob([`# What I learned\n\n${lines.join("\n")}`], { type: "text/markdown" }));
  h("a", { href: url, download: "study-journal.md" }).click();
  URL.revokeObjectURL(url);
}

// The fields of a journal entry, for a new one and to change an old one.
function entryFields({ subject = subjectNames()[0] || "General", minutes = 25, note = "" }) {
  const names = [...new Set([...subjectNames(), subject])];  // the subject may be deleted by now
  const fields = {
    subject: h("select", {}, names.map((n) => h("option", {}, n))),
    minutes: h("input", { type: "number", min: 0, max: 1440, value: String(minutes), required: true }),
    note: h("textarea", { rows: 4, required: true, maxLength: 4000, placeholder: "In your own words", value: note }),
  };
  fields.subject.value = subject;
  return { fields, values: () => Object.fromEntries(Object.entries(fields).map(([k, input]) => [k, input.value])) };
}

async function editEntry(entry) {
  const { fields, values } = entryFields(entry);
  const day = h("input", { type: "date", required: true, value: entry.day });
  const change = await sheet({
    title: "Edit entry", action: "Save", submit: () => ({ ...values(), day: day.value }),
    body: [field("Subject", fields.subject), field("Day", day), field("Minutes", fields.minutes), field("Note", fields.note)],
  });
  if (change) post("journal/edit", { id: entry.id, ...change });
}

function journalScreen() {
  // Filled in when you stopped the timer, until you save.
  const timed = saved.get("timed", null);
  const { fields, values } = entryFields(timed || {});
  const totals = {};
  for (const j of data.journal.filter((j) => j.day.startsWith(today().slice(0, 7)))) {
    totals[j.subject] = (totals[j.subject] || 0) + j.minutes;
  }
  const month = Object.values(totals).reduce((a, b) => a + b, 0);

  return [
    header("Journal", "Everything you have learned, in one place"),
    cols(
      [
        card("What did you learn?", timed ? "Filled in by the timer" : "", h("form", {
          onsubmit: async (e) => {
            e.preventDefault();
            saved.set("timed", null);
            if (!(await post("journal/add", values()))) saved.set("timed", timed);
          },
        }, field("Subject", fields.subject), field("Minutes", fields.minutes), field("Note", fields.note),
          h("button", { className: "primary" }, "Save entry"))),
        card("History", "Newest first", data.journal.length
          ? h("div", {}, data.journal.map((j) => h("div", { className: "row" },
              h("div", { className: "grow" },
                h("div", { className: "mute" }, `${j.subject} · ${j.day} · ${j.minutes} min`),
                h("div", { className: "note" }, j.note)),
              iconButton("edit", "Edit entry", () => editEntry(j)),
              iconButton("close", "Delete entry", async () => {
                if (await ask({ title: "Delete this entry?", message: "You can’t undo this.", action: "Delete", danger: true })) post("journal/delete", { id: j.id });
              }))))
          : h("div", { className: "mute" }, "Nothing yet. Write your first entry above."),
          data.journal.length > 0 && button("Export notes", exportNotes)),
      ],
      [
        card("This month", "", h("div", { className: "big" }, duration(month)),
          Object.entries(totals).flatMap(([name, m]) => [
            h("div", { className: "mute" }, `${name}: ${duration(m)}`), bar(m, month, items().find((i) => i.name === name)?.color || "var(--mute)")])),
      ]),
  ];
}

function subjectScreen(subject) {
  const topics = data.topics.filter((t) => t.subject_id === subject.id);
  const done = topics.filter((t) => t.done_day).length;
  const item = `subject-${subject.id}`;
  const date = h("input", {
    type: "date", id: "exam", value: subject.exam || "",
    // Typing a date passes through half-finished ones, so save when you leave the field.
    onblur: () => { if (date.validity.valid && date.value !== (subject.exam || "")) post("subjects/exam", { id: subject.id, exam: date.value }); },
    onkeydown: (e) => { if (e.key === "Enter") date.blur(); },
  });
  const exam = h("label", { className: "picker" }, "Exam", date);
  return [
    header(subject.name, `${done} of ${topics.length} topics done`, h("div", { className: "actions" }, exam, folderPicker(item)),
      rename("subjects/rename", subject, "Rename subject")),
    card("Topics", "", bar(done, topics.length, items().find((i) => i.id === item).color),
      h("div", {}, topics.map((t) => checkRow({
        id: `topic-${t.id}`, label: t.name, done: !!t.done_day,
        onchange: () => post("topics/toggle", { id: t.id }),
        onedit: (name) => post("topics/edit", { id: t.id, name }),
        onremove: () => removeWithUndo("topics", t, t.name),
      }))),
      addForm("Add a topic to learn", (name) => post("topics/add", { subject_id: subject.id, name }))),
    ownCards(item),
    materialCard(item),
    h("div", {}, button("Delete subject", async () => {
      if (!(await ask({ title: `Delete “${subject.name}”?`, message: "Its topics, cards and files are deleted too. You can’t undo this.", action: "Delete", danger: true }))) return;
      if (await post("subjects/delete", { id: subject.id })) location.hash = "today";
    }, "danger")),
  ];
}

function settingsScreen() {
  return [
    header("Settings", "Practice settings are for this browser only"),
    data.content.spanish && card("Practice", "", h("div", {},
      canSpeak()
        ? toggleRow("Say each Spanish word automatically", saved.get("autoplay", false), (on) => saved.set("autoplay", on))
        : h("p", { className: "mute" }, "This device has no Spanish voice, so words cannot be read aloud."))),
    card("Your data", "",
      h("p", {}, "Download everything you have saved here in one file: words, subjects, journal, cards and files."),
      h("p", { className: "mute" }, "The server also makes a backup every day that something changed, and keeps the last 14. Keep a copy "
        + "somewhere else too, in case the server breaks. The README explains how to restore one."),
      h("div", { className: "actions" }, h("a", { className: "button primary", href: "/api/backup", download: "" }, "Download my data"))),
    card("Design", "", h("a", { className: "row", href: "/ui-kit" }, h("span", { className: "grow" }, "UI kit"), icon("chevron", 16))),
  ];
}

// --- shell ----------------------------------------------------------------

// Which folders are closed is remembered per browser.
const closedFolders = new Set(saved.get("closedFolders", []));
const small = matchMedia("(max-width: 800px)");

function toggleFolder(id) {
  const closed = !closedFolders.has(id);
  if (closed) closedFolders.add(id); else closedFolders.delete(id);
  saved.set("closedFolders", [...closedFolders]);
  // Changed in place, so it can animate and nothing you are typing is lost.
  const chevron = document.getElementById(`chevron-${id}`);
  chevron.setAttribute("aria-expanded", String(!closed));
  chevron.closest(".group").classList.toggle("closed", closed);
}

function showNav(open) {
  document.body.classList.toggle("nav-hidden", !open);
  document.getElementById("main").inert = open && small.matches;
  const toggle = document.getElementById("toggle");
  toggle.setAttribute("aria-expanded", String(open));
  toggle.title = open ? "Hide sidebar" : "Show sidebar";
  toggle.setAttribute("aria-label", toggle.title);
}
const navOpen = () => !document.body.classList.contains("nav-hidden");
// On small screens the sidebar covers the page, so it starts closed.
const resetNav = () => showNav(!small.matches && localStorage.getItem("sidebar") !== "hidden");

function folderGroup(folder, route) {
  const inside = itemsIn(folder.id);
  const closed = closedFolders.has(folder.id);
  const current = `folder-${folder.id}` === route;
  return h("div", { className: closed ? "group closed" : "group" },
    h("div", { className: current ? "folder-row current" : "folder-row" },
      h("button", {
        type: "button", id: `chevron-${folder.id}`, className: "chevron", "aria-expanded": String(!closed),
        "aria-controls": `inside-${folder.id}`, "aria-label": `Subjects in ${folder.name}`, onclick: () => toggleFolder(folder.id),
      }, icon("chevron", 14)),
      h("a", {
        href: `#folder-${folder.id}`, className: "nav-row", "aria-current": current ? "page" : null,
        // Clicking the folder you are already in opens or closes it.
        onclick: (e) => { if (current) { e.preventDefault(); toggleFolder(folder.id); } },
      }, icon("folder"), h("span", { className: "grow" }, folder.name), h("span", { className: "count" }, String(inside.length)))),
    h("div", { className: "children", id: `inside-${folder.id}` }, h("div", {}, inside.map((i) => navLink(i, route)))));
}

const navLink = (i, route) =>
  h("a", { href: `#${i.id}`, className: "nav-row", style: `--tint:${i.color}`, "aria-current": i.id === route ? "page" : null },
    icon(i.icon), h("span", { className: "grow" }, i.name));

function render() {
  const hash = location.hash.slice(1) || "today";
  const practising = hash.startsWith("cards-") && items().find((i) => `cards-${i.id}` === hash);
  // While you practise, the sidebar highlights the subject the cards belong to.
  const route = practising ? practising.id : hash === "review" ? "spanish" : hash;
  if (!practising) view.deck = null;
  if (hash !== "review") view.review = null;
  const active = document.activeElement;
  const focused = active?.id;
  const typing = focused && active.matches("input:not([type=checkbox]), textarea") ? active.value : null;
  const action = (label, onclick) => h("button", { type: "button", className: "nav-action", onclick }, icon("plus"), label);

  document.getElementById("nav").replaceChildren(
    navLink({ id: "today", name: "Today", color: "var(--accent)", icon: "today" }, route),
    navLink({ id: "journal", name: "Journal", color: "var(--accent)", icon: "journal" }, route),
    navLink({ id: "settings", name: "Settings", color: "var(--accent)", icon: "settings" }, route),
    h("div", { className: "nav-title" }, "Subjects"),
    ...data.folders.map((f) => folderGroup(f, route)),
    ...itemsIn(null).map((i) => navLink(i, route)),
    action("New subject", () => newSubject(null)),
    action("New folder", newFolder));

  const subject = data.subjects.find((s) => `subject-${s.id}` === route);
  const folder = data.folders.find((f) => `folder-${f.id}` === route);
  const screen = hash === "review" && data.content.spanish ? reviewScreen
    : practising ? () => cardsScreen(practising)
    : subject ? () => subjectScreen(subject)
    : folder ? () => folderScreen(folder)
    : chaptersOf(route) ? () => chaptersScreen(route)
    : route === "spanish" && data.content.spanish ? spanishScreen
    : { journal: journalScreen, settings: settingsScreen }[route] || todayScreen;
  showTimer();
  const main = document.getElementById("main");
  main.replaceChildren(...screen().filter(Boolean));
  document.getElementById("topbar-title").textContent = main.querySelector("h1").textContent;
  // Everything was rebuilt, so put keyboard focus back where it was.
  const again = focused && document.getElementById(focused);
  if (again && again !== active) {
    if (typing !== null) again.value = typing;
    again.focus({ preventScroll: true });
  }
}

document.getElementById("toggle").append(icon("sidebar"));
document.getElementById("toggle").addEventListener("click", () => {
  const open = !navOpen();
  document.body.classList.add("animate");
  if (!small.matches) localStorage.setItem("sidebar", open ? "shown" : "hidden");
  showNav(open);
});
document.getElementById("scrim").addEventListener("click", () => showNav(false));
small.addEventListener("change", resetNav);
// On phones the small title takes over once the large one scrolls away.
addEventListener("scroll", () => document.body.classList.toggle("scrolled", scrollY > 60), { passive: true });
resetNav();

window.addEventListener("hashchange", () => {
  if (!data) return;
  clearToast();
  render();
  scrollTo(0, 0);
  if (small.matches) showNav(false);
});

window.addEventListener("keydown", (e) => {
  if (document.querySelector("dialog[open]")) return;
  if (e.key === "Escape" && small.matches && navOpen()) return showNav(false);
  if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.target.closest?.("input, select, textarea")) return;
  if (e.key === "s") document.getElementById("speak")?.click();
  if (/^[1-4]$/.test(e.key)) document.querySelectorAll(".option")[e.key - 1]?.click();
});

addEventListener("offline", () => setOffline(true));
// Coming back online is often a little early, so keep trying while answers are waiting.
const reconnect = () => load().catch(() => {});
addEventListener("online", reconnect);
document.addEventListener("visibilitychange", () => { if (!document.hidden && offline) reconnect(); });
setInterval(() => { if (saved.get("waiting", []).length) reconnect(); }, 10000);

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
load().catch(showError);
