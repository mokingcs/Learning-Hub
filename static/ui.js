"use strict";
// The building blocks of every screen. See them all, with example code, on /ui-kit.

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
  edit: "M4 20l1-4L16 5l3 3L8 19zM14 7l3 3",
  sound: "M4 9v6h4l5 4V5L8 9zM16.5 9a4 4 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11",
  settings: "M4 7h9M17 7h3M4 17h3M11 17h9M15 5a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM9 15a2 2 0 1 0 0 4 2 2 0 0 0 0-4z",
  play: "M8 5l11 7-11 7z",
  pause: "M8 5v14M16 5v14",
  stop: "M6 6h12v12H6z",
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
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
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

const card = (title, side, ...children) =>
  h("section", { className: "card" },
    title && h("div", { className: "head" }, h("h2", {}, title), h("span", { className: "mute" }, side)),
    ...children);
// A short list of choices of which one is on, like the segmented control on an iPhone.
const segmented = (label, options, current, onchange) =>
  h("div", { className: "segmented", role: "group", "aria-label": label }, options.map(([value, name]) =>
    h("button", { type: "button", id: `choose-${value}`, "aria-pressed": String(value === current), onclick: () => onchange(value) }, name)));
// A switch with its label, for a setting that is on or off.
const toggleRow = (label, checked, onchange) =>
  h("label", { className: "row switch-row" }, h("span", { className: "grow" }, label),
    h("input", { type: "checkbox", className: "switch", role: "switch", checked, onchange: (e) => onchange(e.target.checked) }));
const field = (label, input) => h("label", {}, label, input);
const cols = (a, b) => h("div", { className: "cols" }, h("div", {}, a), h("div", {}, b));
const header = (title, sub, side, onrename) => h("header", { className: "page-head" },
  h("div", {}, h("div", { className: "title" }, h("h1", {}, title), onrename && iconButton("edit", `Rename ${title}`, onrename)),
    h("div", { className: "mute" }, sub)), side);
const bar = (part, total, color) => {
  const percent = total ? Math.round((100 * part) / total) : 0;
  return h("div", { className: "bar", role: "img", "aria-label": `${percent} percent` },
    h("div", { style: `width:${percent}%;background:${color}` }));
};
const button = (label, onclick, className) => h("button", { type: "button", onclick, className }, label);
const iconButton = (name, label, onclick) =>
  h("button", { type: "button", onclick, className: "icon-button", title: label, "aria-label": label }, icon(name, 18));

const key = (n) => h("span", { className: "key", "aria-hidden": "true" }, n);
const badge = (name, color) => h("span", { className: "badge", style: `--tint:${color}` }, icon(name));

let toastTimer = null;
function clearToast() {
  clearTimeout(toastTimer);
  document.querySelector(".toast")?.remove();
}

// A short message at the bottom. `action` is an optional [label, function], such as Undo.
function toast(message, { error = false, action, seconds } = {}) {
  clearToast();
  document.body.append(h("div", { className: error ? "toast error" : "toast", role: error ? "alert" : "status" }, message,
    action && button(action[0], () => { clearToast(); action[1](); }, "link"),
    iconButton("close", "Dismiss", clearToast)));
  if (seconds) toastTimer = setTimeout(clearToast, seconds * 1000);
}
const showError = (error) => toast(`That did not work: ${error.message}`, { error: true });

// A sheet over the page. `submit` gets called on the main button and returns the result, or null to stay open.
function sheet({ title, message, body = [], action, danger, submit }) {
  return new Promise((resolve) => {
    let result = null;
    const dialog = h("dialog", { "aria-label": title, onclose: () => { dialog.remove(); resolve(result); } },
      h("form", {
        onsubmit: (e) => {
          e.preventDefault();
          result = submit();
          if (result !== null) dialog.close();
        },
      },
        h("h2", {}, title),
        message && h("p", { className: "mute" }, message),
        body,
        h("div", { className: "actions" }, button("Cancel", () => dialog.close()),
          h("button", { className: danger ? "danger" : "primary" }, action))));
    document.body.append(dialog);
    dialog.showModal();
    dialog.querySelector("input, select, textarea")?.focus();
  });
}

// Asks for a name (when `field` is set) or for a yes. Gives null when cancelled.
function ask({ title, message, field: placeholder, value = "", action, danger }) {
  const input = placeholder && h("input", { required: true, maxLength: 60, value, placeholder, "aria-label": placeholder, autocomplete: "off" });
  return sheet({ title, message, body: input ? [input] : [], action, danger, submit: () => (input ? input.value.trim() || null : true) });
}

// A row to tick off. The text can be changed in place: Enter saves, Escape cancels.
function checkRow({ id, label, done, onchange, onedit, onremove }) {
  const row = h("div", { className: done ? "row done" : "row" });
  const show = () => row.replaceChildren(
    h("input", { type: "checkbox", id, checked: done, onchange, "aria-label": `Done: ${label}` }),
    h("span", { className: "grow" }, label),
    iconButton("edit", `Edit ${label}`, edit),
    iconButton("close", `Delete ${label}`, onremove));
  const edit = () => {
    const input = h("input", { value: label, required: true, maxLength: 200, autocomplete: "off", "aria-label": `New text for ${label}` });
    row.replaceChildren(h("form", {
      className: "inline grow",
      onsubmit: (e) => { e.preventDefault(); if (input.value.trim() === label) show(); else onedit(input.value); },
      onkeydown: (e) => { if (e.key === "Escape") show(); },
    }, input, h("button", { className: "primary" }, "Save"), button("Cancel", show)));
    input.focus();
    input.select();
  };
  show();
  return row;
}

function addForm(placeholder, submit) {
  const input = h("input", { id: "add", placeholder, required: true, maxLength: 200, autocomplete: "off", "aria-label": placeholder });
  return h("form", {
    className: "inline",
    onsubmit: async (e) => {
      e.preventDefault();
      const text = input.value;
      input.value = "";
      if (!(await submit(text))) input.value = text;
      document.getElementById("add")?.focus();
    },
  }, input, h("button", {}, "Add"));
}
