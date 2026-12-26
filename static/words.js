"use strict";
// Practising the Spanish words: pick the meaning, or type the Spanish.

const allWords = () => (data.content.spanish?.units || []).flatMap((u) => u.words);
const unitOf = (word) => data.content.spanish.units.find((u) => u.words.some((w) => w.es === word.es));

// Every answer brings fresh data, so compare words by their text and not as objects.
// Each way of practising has its own schedule.
const cardFor = (word, typed) => (typed ? data.typed : data.cards).find((c) => c.word === word.es);
const isDue = (word, typed) => (cardFor(word, typed)?.due || "9") <= today();
const isLearned = (word) => [false, true].some((typed) => cardFor(word, typed)?.box > 0);
const learnedWords = () => allWords().filter(isLearned);
const dueWords = (words = allWords()) =>
  [false, true].flatMap((typed) => words.filter((w) => isDue(w, typed)).map((word) => ({ word, typed })));
const typing = () => saved.get("wordMode", "choice") === "type";

// --- speech ---------------------------------------------------------------

const voice = () => window.speechSynthesis?.getVoices().find((v) => v.lang.toLowerCase().startsWith("es"));
const canSpeak = () => Boolean(voice());

function speak(text) {
  if (!canSpeak()) return;
  const words = new SpeechSynthesisUtterance(text);
  words.voice = voice();
  words.lang = words.voice.lang;
  words.rate = 0.9;
  speechSynthesis.cancel();
  speechSynthesis.speak(words);
}

// Some browsers load their voices late. CSS hides the speaker until there is a Spanish one.
const showSpeakers = () => document.body.classList.toggle("can-speak", canSpeak());
window.speechSynthesis?.addEventListener?.("voiceschanged", showSpeakers);
showSpeakers();

// --- one question ---------------------------------------------------------

function shuffle(list) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

function makeQuestion({ word, typed }) {
  const wrong = shuffle(unitOf(word).words.filter((w) => w.en !== word.en)).slice(0, 3);
  if (!typed && saved.get("autoplay", false)) speak(word.es);
  return { word, typed, options: shuffle([word, ...wrong].map((w) => w.en)), answer: null };
}

// Capitals, extra spaces and punctuation do not matter.
const tidy = (text) => text.normalize("NFC").toLowerCase().replace(/[¿?¡!.,]/g, " ").replace(/\s+/g, " ").trim();
// á becomes a, but ñ stays: that is another letter and not an n with an accent.
const withoutAccents = (text) => tidy(text).replace(/[^ñ]/g, (c) => c.normalize("NFD").replace(/[\u0300-\u036f]/g, ""));

function check(question, given) {
  if (!question.typed) return { given, correct: given === question.word.en };
  return {
    given,
    correct: withoutAccents(given) === withoutAccents(question.word.es),
    accents: tidy(given) !== tidy(question.word.es),
  };
}

async function answerQuestion(question, given) {
  if (question.answer || !given.trim()) return;
  question.answer = check(question, given);
  const { word, typed } = question;
  if (!(await post("cards/answer", { word: word.es, typed, correct: question.answer.correct }))) {
    question.answer = null;
    render();
    return;
  }
  if (typed && saved.get("autoplay", false)) speak(word.es);
  document.getElementById("next")?.focus();
}

function resultText({ word, typed, answer }) {
  if (!typed) return answer.correct ? "Correct!" : `Not quite. It means “${word.en}”.`;
  if (!answer.correct) return `Not quite. You typed “${answer.given.trim()}”, but it is “${word.es}”.`;
  return answer.accents ? `Correct! Mind the accents: “${word.es}”.` : "Correct!";
}

function typeForm(question) {
  const input = h("input", {
    id: "typed", required: true, maxLength: 100, lang: "es", placeholder: "Type it in Spanish", "aria-label": "Your answer in Spanish",
    autocomplete: "off", autocapitalize: "none", autocorrect: "off", spellcheck: false,
  });
  const insert = (letter) => {
    input.setRangeText(letter, input.selectionStart, input.selectionEnd, "end");
    input.focus();
  };
  return h("form", { onsubmit: (e) => { e.preventDefault(); answerQuestion(question, input.value); } },
    h("div", { className: "inline-row" }, input, h("button", { className: "primary" }, "Check")),
    h("div", { className: "letters", role: "group", "aria-label": "Letters to insert" },
      [..."áéíóúüñ"].map((letter) => h("button", { type: "button", "aria-label": `Insert ${letter}`, onclick: () => insert(letter) }, letter))));
}

function optionButtons(question) {
  const { word, options, answer } = question;
  return h("div", { className: "options" }, options.map((o, i) => {
    const mark = !answer ? null : o === word.en ? "right" : o === answer.given ? "wrong" : null;
    return h("button", { type: "button", className: `option ${mark || ""}`, disabled: !!answer, onclick: () => answerQuestion(question, o) },
      mark ? icon(mark === "right" ? "check" : "close", 22) : key(String(i + 1)), o);
  }));
}

function questionCard(title, side, question, next, nextLabel = "Next word") {
  const { word, typed, answer } = question;
  // In the English to Spanish direction, hearing the word would give the answer away.
  const speaker = (!typed || answer) && h("button", {
    type: "button", id: "speak", className: "icon-button speaker", title: "Listen (S)", "aria-label": "Listen", onclick: () => speak(word.es),
  }, icon("sound", 22));
  return card(title, side,
    h("div", { className: "flash", id: "word", tabIndex: -1 },
      typed ? h("strong", {}, word.en) : h("strong", { lang: "es" }, word.es), speaker),
    typed ? !answer && typeForm(question) : optionButtons(question),
    h("div", { className: "result" },
      answer ? h("div", { role: "status" }, resultText(question))
        : h("div", { className: "mute" }, typed ? "What is it in Spanish?" : ["Pick the meaning", h("span", { className: "keys-hint" }, ", or press 1 to 4")]),
      answer && h("button", { type: "button", id: "next", className: "primary", onclick: next }, nextLabel)));
}

const focusQuestion = () => (document.getElementById("typed") || document.getElementById("word"))?.focus();

// --- the Spanish page -----------------------------------------------------

// Due words come first, then new ones. After that you are done, unless you want extra practice.
function pickQuestion() {
  const unit = data.content.spanish.units.find((u) => u.id === view.unit);
  const last = view.question?.word.es;
  const typed = typing();
  const pools = [unit.words.filter((w) => isDue(w, typed)), unit.words.filter((w) => !cardFor(w, typed))];
  if (view.extra === unit.id) pools.push(unit.words);
  // The same word twice in a row only happens when it is the only one left.
  const pool = pools.map((p) => p.filter((w) => w.es !== last)).find((p) => p.length) || pools.find((p) => p.length);
  view.question = pool ? makeQuestion({ word: pool[Math.floor(Math.random() * pool.length)], typed }) : null;
}

function nextQuestion() {
  pickQuestion();
  render();
  focusQuestion();
}

function doneCard(unit) {
  const review = dueWords().length;
  return card("All done for today", unit.title,
    h("p", { className: "mute" }, "These words come back when it is time to review them. Extra practice is fine: it does not move them further away."),
    h("div", { className: "actions" },
      review > 0 && h("a", { className: "button primary", href: "#review" }, `Review ${plural(review, "word")} from other units`),
      button("Practise anyway", () => { view.extra = unit.id; nextQuestion(); }, review ? "" : "primary")));
}

function spanishScreen() {
  const { units } = data.content.spanish;
  if (!units.length) return [header(data.content.spanish.name, "No lessons yet", folderPicker("spanish")), ownCards("spanish"), materialCard("spanish")];
  if (!units.some((u) => u.id === view.unit)) {
    view.unit = (units.find((u) => u.words.some((w) => !isLearned(w))) || units[0]).id;
    view.question = null;
  }
  const unit = units.find((u) => u.id === view.unit);
  if (!view.question) pickQuestion();
  const due = dueWords().length;
  const tricky = allWords().map((w) => ({ word: w.es, misses: (cardFor(w, false)?.misses || 0) + (cardFor(w, true)?.misses || 0) }))
    .filter((w) => w.misses).sort((a, b) => b.misses - a.misses).slice(0, 5);

  return [
    header(data.content.spanish.name, unit.title, folderPicker("spanish")),
    cols(
      [
        segmented("How to practise", [["choice", "Pick the meaning"], ["type", "Type the Spanish"]], typing() ? "type" : "choice", (mode) => {
          if (mode === saved.get("wordMode", "choice")) return;
          saved.set("wordMode", mode);
          view.extra = null;
          nextQuestion();
        }),
        view.question ? questionCard("Flashcards", view.extra === unit.id ? "Extra practice" : "", view.question, nextQuestion) : doneCard(unit),
        card("Your path", "", h("div", {}, units.map((u) => {
          const unitDue = dueWords(u.words).length;
          return h("button", {
            type: "button", className: "row", "aria-current": u.id === view.unit ? "true" : null,
            onclick: () => { Object.assign(view, { unit: u.id, extra: null, question: null }); render(); scrollTo(0, 0); },
          }, h("span", { className: "grow" }, u.title),
            unitDue > 0 && h("span", { className: "pill" }, `${unitDue} due`),
            h("span", { className: "mute" }, `${u.words.filter(isLearned).length} of ${u.words.length}`), icon("chevron", 16));
        }))),
      ],
      [
        card("Words learned", "", h("div", { className: "big" }, String(learnedWords().length)),
          h("div", { className: "mute" }, due ? `${due} to review today.` : "Nothing to review right now."),
          due > 0 && h("a", { className: "button primary", href: "#review" }, "Review now")),
        card("Tricky for you", "", tricky.length
          ? h("div", {}, tricky.map((w) => h("div", { className: "row" },
              h("span", { className: "grow", lang: "es" }, w.word), h("span", { className: "mute" }, `missed ${w.misses}×`))))
          : h("div", { className: "mute" }, "Words you miss show up here.")),
        ownCards("spanish"),
        materialCard("spanish"),
      ]),
  ];
}

// --- review: every due word, from all units -------------------------------

function nextReview() {
  const { left, question } = view.review;
  if (question) {
    left.shift();
    if (!question.answer.correct) {
      view.review.missed.set(question.word.es, question.word);
      left.push({ word: question.word, typed: question.typed });  // until you know it
    }
  }
  view.review.question = left.length ? makeQuestion(left[0]) : null;
}

function reviewScreen() {
  if (!view.review) {
    const left = shuffle(dueWords());
    view.review = { left, total: left.length, missed: new Map(), question: null };
    nextReview();
  }
  const { left, total, missed, question } = view.review;
  const close = h("a", { className: "button", href: "#spanish" }, "Close");
  if (!total) {
    return [header("Review", data.content.spanish.name, close), card("Nothing to review", "", h("p", { className: "mute" }, "Words come back here when it is time to review them."))];
  }
  if (!question) {
    return [header("Review", data.content.spanish.name, close),
      card("Review done", "", h("div", { className: "big" }, plural(total, "word")),
        missed.size
          ? h("div", {}, h("p", { className: "mute" }, "You missed these the first time:"),
              [...missed.values()].map((w) => h("div", { className: "row" }, h("span", { className: "grow", lang: "es" }, w.es), h("span", { className: "mute" }, w.en))))
          : h("p", { className: "mute" }, "All of them right the first time."),
        h("div", { className: "actions" }, h("a", { className: "button primary", href: "#today" }, "Back to Today")))];
  }
  const known = question.answer?.correct ? 1 : 0;
  return [header("Review", `${left.length - known} left`, close),
    h("div", { className: "study" }, bar(total - left.length + known, total, "var(--es)"),
      questionCard(unitOf(question.word).title, "", question, () => { nextReview(); render(); focusQuestion(); },
        left.length === 1 && known ? "Finish" : "Next word"))];
}
