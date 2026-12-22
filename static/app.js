"use strict";

let data = null;
// What is on screen but not saved: the current flashcard and the opened chapter.
const view = { unit: null, card: null, answer: null, chapter: null, hint: false, deck: null };

const TINTS = ["var(--purple)", "var(--teal)", "var(--pink)", "var(--brown)"];
const ICONS = {
  today: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4",
  journal: "M12 6c-2-1.5-5-2-9-2v14c4 0 7 .5 9 2 2-1.5 5-2 9-2V4c-4 0-7 .5-9 2zM12 6v14",
  folder: "M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  language: "M21 11.5a8 8 0 0 1-8 7.5c-1.3 0-2.6-.3-3.7-.8L4 20l1.5-4.3A7.5 7.5 0 1 1 21 11.5z",
  code: "M8 7l-5 5 5 5M16 7l5 5-5 5",
  subject: "M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1z",
  chevron: "M9 6l6 6-6 6",
  sidebar: "M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM9 4v16",
  plus: "M12 5v14M5 12h14",
  close: "M7 7l10 10M17 7L7 17",
  file: "M7 3h7l5 5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM14 3v5h5",
  cards: "M4 8h13v12H4zM8 4h12v12",
  check: "M5 12.5l4.5 4.5L19 7",
};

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

function icon(name, size = 20) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  const attributes = { viewBox: "0 0 24 24", width: size, height: size, fill: "none", stroke: "currentColor",
    "stroke-width": 1.8, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" };
  for (const [key, value] of Object.entries(attributes)) svg.setAttribute(key, value);
  path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return svg;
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

const clearToast = () => document.querySelector(".toast")?.remove();

function toast(message, className = "", role = "status") {
  clearToast();
  document.body.append(h("div", { className: `toast ${className}`, role }, message, iconButton("close", "Dismiss", clearToast)));
}
const showError = (error) => toast(`That did not work: ${error.message}`, "error", "alert");

async function post(action, body = {}) {
  try {
    data = await request(`/api/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, today: today() }),
    });
    clearToast();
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
const header = (title, sub, side) => h("header", { className: "page-head" },
  h("div", {}, h("h1", {}, title), h("div", { className: "mute" }, sub)), side);
const bar = (part, total, color) => {
  const percent = total ? Math.round((100 * part) / total) : 0;
  return h("div", { className: "bar", role: "img", "aria-label": `${percent} percent` },
    h("div", { style: `width:${percent}%;background:${color}` }));
};
const button = (label, onclick, className) => h("button", { type: "button", onclick, className }, label);
const iconButton = (name, label, onclick) =>
  h("button", { type: "button", onclick, className: "icon-button", title: label, "aria-label": label }, icon(name, 18));

// A sheet that asks for a name (when `field` is set) or for a yes. Gives null when cancelled.
function ask({ title, message, field, action, danger }) {
  return new Promise((resolve) => {
    const input = field && h("input", { required: true, maxLength: 60, placeholder: field, "aria-label": field, autocomplete: "off" });
    let result = null;
    const dialog = h("dialog", { "aria-label": title, onclose: () => { dialog.remove(); resolve(result); } },
      h("form", {
        onsubmit: (e) => {
          e.preventDefault();
          result = input ? input.value.trim() : true;
          if (result) dialog.close();
        },
      },
        h("h2", {}, title),
        message && h("p", { className: "mute" }, message),
        input,
        h("div", { className: "actions" }, button("Cancel", () => dialog.close()),
          h("button", { className: danger ? "danger" : "primary" }, action))));
    document.body.append(dialog);
    dialog.showModal();
    input?.focus();
  });
}

function checkRow(id, label, done, onchange, onremove) {
  return h("div", { className: done ? "row done" : "row" },
    h("input", { type: "checkbox", id, checked: done, onchange, "aria-label": `Done: ${label}` }),
    h("span", { className: "grow" }, label),
    iconButton("close", `Remove ${label}`, onremove));
}

function addForm(placeholder, submit) {
  const input = h("input", { id: "add", placeholder, required: true, maxLength: 200, autocomplete: "off", "aria-label": placeholder });
  return h("form", {
    className: "inline",
    onsubmit: async (e) => { e.preventDefault(); if (await submit(input.value)) document.getElementById("add")?.focus(); },
  }, input, h("button", {}, "Add"));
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
  { id: "spanish", name: "Spanish", color: "var(--es)", icon: "language" },
  { id: "c", name: "C programming", color: "var(--c)", icon: "code" },
  ...data.subjects.map((s) => ({ id: `subject-${s.id}`, name: s.name, color: TINTS[s.id % TINTS.length], icon: "subject" })),
];
const folderOf = (item) => data.places.find((p) => p.item === item)?.folder_id ?? null;
const itemsIn = (folderId) => items().filter((i) => folderOf(i.id) === folderId);

// How far a subject is, and what to do next in it.
function progress(id) {
  if (id === "spanish") {
    const due = dueWords().length;
    return { done: data.cards.filter((c) => c.box > 0).length, total: allWords().length, unit: "words",
      next: due ? `${due} ${due === 1 ? "word" : "words"} to review` : "Practise words" };
  }
  if (id === "c") {
    const chapter = nextChapter();
    return { done: chaptersDone(), total: data.content.c.chapters.length, unit: "chapters",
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
const badge = (i) => h("span", { className: "badge", style: `--tint:${i.color}` }, icon(i.icon));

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
  toast(messages.join("\n"), failed ? "error" : "", failed ? "alert" : "status");
}

function materialCard(item) {
  const decks = decksOf(item);
  const files = data.files.filter((f) => f.item === item);
  const cards = cardTotals(item);
  const picker = h("input", {
    type: "file", multiple: true, hidden: true, accept: ".apkg,.pdf,.docx,.doc",
    onchange: () => { if (picker.files.length) importFiles(item, [...picker.files]); },
  });
  const remove = (name, message, action, id) => async () => {
    if (await ask({ title: `Delete “${name}”?`, message, action: "Delete", danger: true })) post(action, { id });
  };

  return card("Cards and files", cards.total ? `${cards.due} to review, ${cards.new} new` : "",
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
    h("div", { className: "actions" },
      cards.total > 0 && h("a", { className: "button primary", href: `#cards-${item}` }, "Practise cards"),
      button("Import", () => picker.click()), picker));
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
      h("p", { className: "mute" }, cards.total ? "Cards come back when it is time to review them." : "Import an Anki deck first."))];
  }
  const show = () => { view.deck.shown = true; render(); document.getElementById("good").focus(); };
  const key = (n) => h("span", { className: "key", "aria-hidden": "true" }, n);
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
    header(folder.name, `${inside.length} ${inside.length === 1 ? "subject" : "subjects"}`),
    inside.length
      ? h("div", { className: "tiles" }, inside.map((i) => {
          const p = progress(i.id);
          return h("a", { className: "card tile", href: `#${i.id}` }, badge(i),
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
        card("Continue learning", "", h("div", {}, items().map((i) => {
          const p = progress(i.id);
          return h("a", { className: "row", href: `#${i.id}` }, badge(i),
            h("div", { className: "grow stack" },
              h("div", { className: "head" }, h("strong", {}, i.name), h("span", { className: "mute" }, amount(p))),
              bar(p.done, p.total, i.color),
              h("span", { className: "mute" }, p.next)),
            icon("chevron", 16));
        }))),
        card("Today’s plan", `${tasks.filter((t) => t.done_day).length} of ${tasks.length} done`,
          h("div", {}, tasks.map((t) => checkRow(`task-${t.id}`, t.text, !!t.done_day, () => post("tasks/toggle", { id: t.id }),
            () => post("tasks/delete", { id: t.id })))),
          addForm("What do you want to do today?", (text) => post("tasks/add", { text }))),
      ],
      [
        card("Streak", "", h("div", { className: "big" }, `${streak()} ${streak() === 1 ? "day" : "days"}`),
          h("div", { className: "mute" }, data.days.includes(today()) ? "You studied today." : "Study something today to keep it going.")),
        card("Last 7 days", duration(week.reduce((s, d) => s + d.minutes, 0)),
          h("div", { className: "week" }, week.map((d) => h("div", { title: duration(d.minutes) },
            h("i", { className: d.minutes ? "some" : "", style: `height:${Math.round((100 * d.minutes) / most)}px` }),
            h("span", { className: "mute" }, d.name)))),
          h("div", { className: "mute" }, "From the minutes in your journal")),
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
  document.getElementById("next")?.focus();
}

function nextWord() {
  pickCard();
  render();
  document.getElementById("word").focus();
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
    header("Spanish", units.find((u) => u.id === view.unit).title, folderPicker("spanish")),
    cols(
      [
        card("Flashcards", "What does it mean?",
          h("div", { className: "flash", id: "word", tabIndex: -1 }, h("strong", { lang: "es" }, word.es)),
          h("div", { className: "options" }, options.map((o, i) => {
            const mark = !answered ? null : o === word.en ? "right" : o === view.answer ? "wrong" : null;
            return h("button", { type: "button", className: `option ${mark || ""}`, disabled: answered, onclick: () => answer(o) },
              mark ? icon(mark === "right" ? "check" : "close", 22) : h("span", { className: "key", "aria-hidden": "true" }, String(i + 1)), o);
          })),
          h("div", { className: "result" },
            answered
              ? h("div", { role: "status" }, view.answer === word.en ? "Correct!" : `Not quite. It means “${word.en}”.`)
              : h("div", { className: "mute" }, "Pick an answer", h("span", { className: "keys-hint" }, ", or press 1 to 4")),
            answered && h("button", { type: "button", id: "next", className: "primary", onclick: nextWord }, "Next word"))),
        card("Your path", "", h("div", {}, units.map((u) => h("button", {
          type: "button", className: "row", "aria-current": u.id === view.unit ? "true" : null,
          onclick: () => { view.unit = u.id; view.card = null; render(); scrollTo(0, 0); },
        }, h("span", { className: "grow" }, u.title),
          h("span", { className: "mute" }, `${learned(u)} of ${u.words.length}`), icon("chevron", 16))))),
      ],
      [
        card("Words learned", "", h("div", { className: "big" }, String(data.cards.filter((c) => c.box > 0).length)),
          h("div", { className: "mute" }, `${dueWords().length} due for review today.`)),
        card("Tricky for you", "", tricky.length
          ? h("div", {}, tricky.map((c) => h("div", { className: "row" },
              h("span", { className: "grow", lang: "es" }, c.word), h("span", { className: "mute" }, `missed ${c.misses}×`))))
          : h("div", { className: "mute" }, "Words you miss show up here.")),
        materialCard("spanish"),
      ]),
  ];
}

function cScreen() {
  const { chapters } = data.content.c;
  const chapter = chapters.find((c) => c.id === view.chapter) || nextChapter() || chapters[chapters.length - 1];
  view.chapter = chapter.id;
  const key = `c:${chapter.id}`;

  return [
    header("C programming", amount(progress("c")), folderPicker("c")),
    cols(
      card(chapter.title, isDone(key) ? "Done" : "To do",
        h("p", {}, chapter.explain),
        h("p", {}, h("strong", {}, "Exercise: "), chapter.task),
        h("pre", { tabIndex: 0 }, chapter.code),
        h("div", { className: "mute" }, "Save this as main.c on your computer, then run: cc -Wall main.c -o main && ./main"),
        view.hint && h("div", { className: "note" }, `Hint: ${chapter.hint}`),
        h("div", { className: "actions" },
          button(isDone(key) ? "Mark as not done" : "Mark as done", () => post("done/toggle", { key }), isDone(key) ? "" : "primary"),
          button(view.hint ? "Hide hint" : "Show hint", () => { view.hint = !view.hint; render(); }))),
      [card("Chapters", "", h("div", {}, chapters.map((c, i) =>
        h("button", {
          type: "button", className: "row", "aria-current": c.id === chapter.id ? "true" : null,
          onclick: () => { view.chapter = c.id; view.hint = false; render(); scrollTo(0, 0); },
        }, h("span", { className: "grow" }, `${i + 1}. ${c.title}`),
          isDone(`c:${c.id}`) ? h("span", { className: "mute" }, "Done") : icon("chevron", 16))))), materialCard("c")]),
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
      [
        card("What did you learn?", "", h("form", {
          onsubmit: (e) => {
            e.preventDefault();
            post("journal/add", { subject: subject.value, minutes: minutes.value, note: note.value });
          },
        }, h("label", {}, "Subject", subject), h("label", {}, "Minutes", minutes), h("label", {}, "Note", note),
          h("button", { className: "primary" }, "Save entry"))),
        card("History", "Newest first", data.journal.length
          ? h("div", {}, data.journal.map((j) => h("div", { className: "row" },
              h("div", { className: "grow" },
                h("div", { className: "mute" }, `${j.subject} · ${j.day} · ${j.minutes} min`),
                h("div", { className: "note" }, j.note)),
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
  return [
    header(subject.name, `${done} of ${topics.length} topics done`, folderPicker(`subject-${subject.id}`)),
    card("Topics", "", bar(done, topics.length, items().find((i) => i.id === `subject-${subject.id}`).color),
      h("div", {}, topics.map((t) => checkRow(`topic-${t.id}`, t.name, !!t.done_day, () => post("topics/toggle", { id: t.id }),
        () => post("topics/delete", { id: t.id })))),
      addForm("Add a topic to learn", (name) => post("topics/add", { subject_id: subject.id, name }))),
    materialCard(`subject-${subject.id}`),
    h("div", {}, button("Delete subject", async () => {
      if (!(await ask({ title: `Delete “${subject.name}”?`, message: "Its topics, cards and files are deleted too. You can’t undo this.", action: "Delete", danger: true }))) return;
      if (await post("subjects/delete", { id: subject.id })) location.hash = "today";
    }, "danger")),
  ];
}

// --- shell ----------------------------------------------------------------

// Which folders are closed is remembered per browser.
const closedFolders = new Set(JSON.parse(localStorage.getItem("closedFolders") || "[]"));
const small = matchMedia("(max-width: 800px)");

function toggleFolder(id) {
  const closed = !closedFolders.has(id);
  if (closed) closedFolders.add(id); else closedFolders.delete(id);
  localStorage.setItem("closedFolders", JSON.stringify([...closedFolders]));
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
  const route = practising ? practising.id : hash;
  if (!practising) view.deck = null;
  const focused = document.activeElement?.id;
  const action = (label, onclick) => h("button", { type: "button", className: "nav-action", onclick }, icon("plus"), label);

  document.getElementById("nav").replaceChildren(
    navLink({ id: "today", name: "Today", color: "var(--accent)", icon: "today" }, route),
    navLink({ id: "journal", name: "Journal", color: "var(--accent)", icon: "journal" }, route),
    h("div", { className: "nav-title" }, "Subjects"),
    ...data.folders.map((f) => folderGroup(f, route)),
    ...itemsIn(null).map((i) => navLink(i, route)),
    action("New subject", () => newSubject(null)),
    action("New folder", newFolder));

  const subject = data.subjects.find((s) => `subject-${s.id}` === route);
  const folder = data.folders.find((f) => `folder-${f.id}` === route);
  const screen = practising ? () => cardsScreen(practising)
    : subject ? () => subjectScreen(subject)
    : folder ? () => folderScreen(folder)
    : { spanish: spanishScreen, c: cScreen, journal: journalScreen }[route] || todayScreen;
  const main = document.getElementById("main");
  main.replaceChildren(...screen());
  document.getElementById("topbar-title").textContent = main.querySelector("h1").textContent;
  // Everything was rebuilt, so put keyboard focus back where it was.
  if (focused) document.getElementById(focused)?.focus({ preventScroll: true });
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
  if (/^[1-4]$/.test(e.key)) document.querySelectorAll(".option")[e.key - 1]?.click();
});

request(`/api/state?today=${today()}`).then((state) => { data = state; render(); }).catch(showError);
