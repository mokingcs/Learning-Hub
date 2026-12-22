"use strict";
// Every building block from ui.js and style.css, live. The code shown is the code that runs.

const COLORS = {
  "--bg": "Page", "--surface": "Cards and sheets", "--fill": "Buttons and fields", "--line": "Lines between rows",
  "--ink": "Text", "--mute": "Less important text", "--accent": "Main action", "--link": "Links",
  "--ok": "Right", "--bad": "Wrong, delete", "--es": "Spanish", "--c": "C programming",
  "--purple": "Subject", "--teal": "Subject", "--pink": "Subject", "--brown": "Subject",
};

const said = (what) => () => toast(what, { seconds: 3 });

const KIT = [
  ["Buttons", "One main action per card. Red only for deleting.", [
    () => h("div", { className: "actions" },
      button("Save entry", said("Saved"), "primary"),
      button("Show hint", said("Hint")),
      button("Delete subject", said("Deleted"), "danger")),
    () => h("div", { className: "actions" },
      iconButton("edit", "Edit", said("Edit")),
      iconButton("close", "Delete", said("Delete")),
      h("a", { className: "button", href: "#buttons" }, "Link as a button")),
  ]],
  ["Cards", "Groups what belongs together. The text on the right is optional.", [
    () => card("Today’s plan", "1 of 2 done", h("p", {}, "Anything can go in here.")),
    () => card("Streak", "", h("div", { className: "big" }, "12 days"), h("div", { className: "mute" }, "You studied today.")),
  ]],
  ["Page header", "The pencil only shows when you give it a rename function.", [
    () => header("Databases", "3 of 8 topics done", h("a", { className: "button", href: "#page-header" }, "Close"), said("Rename")),
  ]],
  ["Rows to tick off", "The pencil changes the text in place: Enter saves, Escape cancels.", [
    () => checkRow({ id: "kit-1", label: "Normal forms", done: true, onchange: said("Ticked"), onedit: said("Changed"), onremove: said("Deleted") }),
    () => checkRow({ id: "kit-2", label: "Joins", done: false, onchange: said("Ticked"), onedit: said("Changed"), onremove: said("Deleted") }),
    () => addForm("Add a topic to learn", async (text) => { toast(`Added ${text}`, { seconds: 3 }); return true; }),
  ]],
  ["Rows that open something", "A row is a link or a button, so the whole row can be clicked.", [
    () => h("a", { className: "row", href: "#rows-that-open-something" }, badge("language", "var(--es)"),
      h("div", { className: "grow stack" }, h("strong", {}, "Spanish"), bar(24, 60, "var(--es)"), h("span", { className: "mute" }, "3 words to review")),
      icon("chevron", 16)),
    () => h("button", { type: "button", className: "row", "aria-current": "true" },
      h("span", { className: "grow" }, "Food and drink"), h("span", { className: "pill" }, "3 due"), h("span", { className: "mute" }, "4 of 12"), icon("chevron", 16)),
  ]],
  ["Choices and switches", "A segmented control for 2 or 3 options, a switch for on or off.", [
    () => segmented("How to practise", [["choice", "Pick the meaning"], ["type", "Type the Spanish"]], "choice", (value) => toast(value, { seconds: 3 })),
    () => toggleRow("Say each word automatically", true, (on) => toast(on ? "On" : "Off", { seconds: 3 })),
  ]],
  ["Fields", "Always with a label above it.", [
    () => field("Minutes", h("input", { type: "number", value: "25" })),
    () => field("Subject", h("select", {}, h("option", {}, "Spanish"), h("option", {}, "Databases"))),
    () => field("Note", h("textarea", { rows: 3, placeholder: "In your own words" })),
    () => field("Exam", h("input", { type: "date" })),
  ]],
  ["Progress", "", [
    () => bar(5, 8, "var(--teal)"),
    () => h("div", { className: "week" }, [["Mon", 20], ["Tue", 0], ["Wed", 80]].map(([day, height]) =>
      h("div", {}, h("i", { className: height ? "some" : "", style: `height:${height}px` }), h("span", { className: "mute" }, day)))),
  ]],
  ["Flashcard", "", [
    () => h("div", { className: "flash" }, h("strong", { lang: "es" }, "la cuenta"),
      h("button", { type: "button", className: "icon-button speaker", "aria-label": "Listen", onclick: said("la cuenta") }, icon("sound", 22))),
    () => h("div", { className: "options" },
      h("button", { type: "button", className: "option" }, key(1), "the menu"),
      h("button", { type: "button", className: "option right" }, icon("check", 22), "the bill"),
      h("button", { type: "button", className: "option wrong" }, icon("close", 22), "the table")),
  ]],
  ["Messages", "Short, at the bottom. Undo is kinder than asking every time.", [
    () => button("Message with Undo", () => toast("Deleted Joins.", { seconds: 8, action: ["Undo", said("Back again")] })),
    () => button("Error", () => showError(new Error("there is no connection to the server"))),
  ]],
  ["Sheets", "Only ask when something cannot be undone, or when you need an answer.", [
    () => button("Ask for a name", async () => { const name = await ask({ title: "New folder", field: "Folder name", action: "Create" }); if (name) toast(name, { seconds: 3 }); }),
    () => button("Ask for a yes", () => ask({ title: "Delete “Databases”?", message: "You can’t undo this.", action: "Delete", danger: true })),
  ]],
];

// The source of an example, without the "() =>" and the extra indentation.
const code = (example) => {
  const lines = example.toString().replace(/^\(\) =>\s*/, "").split("\n");
  const indent = Math.min(...lines.slice(1).filter((l) => l.trim()).map((l) => l.search(/\S/)), 99);
  return [lines[0], ...lines.slice(1).map((l) => "  " + l.slice(indent))].join("\n");
};
const slug = (title) => title.toLowerCase().replace(/\W+/g, "-");
const section = (title, text, ...children) => h("section", { className: "kit-section", id: slug(title) },
  h("div", {}, h("h2", {}, title), text && h("p", { className: "mute" }, text)), children);

document.getElementById("main").replaceChildren(
  header("UI kit", "The building blocks of Study Desk, from ui.js and style.css", h("a", { className: "button", href: "/#settings" }, "Back to the app")),
  h("nav", { className: "kit-links", "aria-label": "Parts" }, ["Colours", "Text", "Icons", ...KIT.map(([title]) => title)].map((t) =>
    h("a", { className: "pill", href: `#${slug(t)}` }, t))),
  section("Colours", "Named by purpose. Dark mode only swaps the values, so never write a colour directly.",
    h("div", { className: "swatches" }, Object.entries(COLORS).map(([name, use]) =>
      h("div", {}, h("i", { style: `background:var(${name})` }), h("code", {}, name), h("span", { className: "mute" }, use))))),
  section("Text", "The system font: San Francisco on Apple devices.",
    h("div", { className: "card" }, h("h1", {}, "Page title"), h("h2", {}, "Card title"), h("p", {}, "Normal text, for everything you read."),
      h("p", { className: "mute" }, "Less important text, for details."), h("div", { className: "big" }, "42"))),
  section("Icons", "icon(name, size)", h("div", { className: "card swatches" }, Object.keys(ICONS).map((name) =>
    h("div", {}, icon(name, 24), h("code", {}, name))))),
  ...KIT.map(([title, text, examples]) => section(title, text, examples.map((example) =>
    h("div", { className: "example" }, h("div", { className: "card" }, example()), h("pre", { tabIndex: 0 }, code(example)))))));

if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
