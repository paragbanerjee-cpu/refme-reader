// RefME Reader: read and annotate papers from RefME libraries on the iPad, offline.
import * as db from "./db.js";
import { readZip, entryBlob, entryText, writeZip, sha1Hex } from "./zip.js";
import { bake, extractOwn, COLORS, newId } from "./annots.js";
import { Viewer } from "./viewer.js";

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtMB = n => n >= 1e9 ? (n / 1e9).toFixed(1) + " GB" : (Math.max(0.1, n / 1e6)).toFixed(1) + " MB";
const today = () => new Date().toISOString();

let state = { lib: null, papers: [], work: {}, filter: "all", folder: null, query: "", paper: null, viewer: null };

function toast(msg, ms = 3500) {
  const t = $("#toast");
  t.textContent = msg; t.classList.remove("hidden");
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add("hidden"), ms);
}
function show(id) { $$(".screen").forEach(s => s.classList.toggle("hidden", s.id !== id)); closePop(); }
function modal(html, onOpen) {
  const m = $("#modal"), box = m.querySelector(".modal-box");
  box.innerHTML = html;
  m.classList.remove("hidden");
  const close = () => m.classList.add("hidden");
  m.onclick = e => { if (e.target === m) close(); };
  if (onOpen) onOpen(box, close);
  return close;
}
function ask(title, text = "", placeholder = "") {
  return new Promise(res => {
    modal(`<h3>${esc(title)}</h3><textarea rows="5" placeholder="${esc(placeholder)}">${esc(text)}</textarea>
      <div class="btns"><button data-x>Cancel</button><button class="primary" data-ok>Save</button></div>`, (box, close) => {
      const ta = box.querySelector("textarea"); setTimeout(() => ta.focus(), 50);
      box.querySelector("[data-x]").onclick = () => { close(); res(null); };
      box.querySelector("[data-ok]").onclick = () => { close(); res(ta.value.trim()); };
    });
  });
}
function confirmBox(title, text, okLabel = "OK", danger = false) {
  return new Promise(res => {
    modal(`<h3>${esc(title)}</h3><p>${text}</p><div class="btns"><button data-x>Cancel</button>
      <button class="${danger ? "danger" : "primary"}" data-ok>${esc(okLabel)}</button></div>`, (box, close) => {
      box.querySelector("[data-x]").onclick = () => { close(); res(false); };
      box.querySelector("[data-ok]").onclick = () => { close(); res(true); };
    });
  });
}

// ------------------------------------------------------------------ home: libraries
async function renderHome() {
  show("home");
  const libs = (await db.all("libraries")).sort((a, b) => a.name.localeCompare(b.name));
  const cards = [];
  for (const l of libs) {
    const work = await db.workOf(l.id);
    const changed = Object.values(work).filter(w => w.dirty || (w.notes || []).some(n => !n.sent)).length;
    const annotated = Object.values(work).filter(w => (w.annots || []).length).length;
    const read = Object.values(work).filter(w => w.reading && w.reading.status === "read").length;
    cards.push(`<div class="lib-card">
      <h3>${esc(l.name)}</h3>
      <div class="stats">${l.paperIds.length} references · ${l.pdfCount} PDFs · ${fmtMB(l.size || 0)}<br>
        Pack made ${esc(String(l.packCreated || "").replace("T", " ").slice(0, 16))} · added here ${esc(String(l.importedAt || "").slice(0, 10))}<br>
        ${read} read · ${annotated} annotated${changed ? ` · <span class="unsent">${changed} with changes not yet sent back</span>` : ""}</div>
      <div class="acts">
        <button class="primary" data-open="${l.id}">Open</button>
        <button data-send="${l.id}" ${changed ? "" : "disabled"}>Send back</button>
        <button class="ghost danger" data-remove="${l.id}">Remove</button>
      </div></div>`);
  }
  $("#libList").innerHTML = cards.join("") || `<p class="muted">No libraries yet. Add a travel pack made by RefME on your PC.</p>`;
  const s = await db.storageInfo();
  $("#storageInfo").textContent = s.quota ? `Space used on this iPad: ${fmtMB(s.usage)} of about ${fmtMB(s.quota)} available to RefME Reader` +
    (s.persisted ? " · kept permanently" : " · tip: add RefME Reader to the Home Screen so iPadOS keeps the papers") : "";
}
$("#libList").addEventListener("click", async e => {
  const o = e.target.closest("[data-open]"), s = e.target.closest("[data-send]"), r = e.target.closest("[data-remove]");
  if (o) openLibrary(o.dataset.open);
  if (s) { await loadLibrary(s.dataset.send); sendBack(); }
  if (r) {
    const l = await db.get("libraries", r.dataset.remove);
    const work = await db.workOf(l.id);
    const unsent = Object.values(work).filter(w => w.dirty || (w.notes || []).some(n => !n.sent)).length;
    const ok = await confirmBox("Remove from this iPad?", `“${esc(l.name)}” and its PDFs are removed from the iPad (RefME on the PC is not touched).` +
      (unsent ? ` <b>${unsent} paper(s) have annotations or notes that were not sent back yet and will be lost.</b>` : ""), "Remove", true);
    if (ok) { await db.removeLibrary(l.id); toast("Removed"); renderHome(); }
  }
});

// ------------------------------------------------------------------ importing a travel pack
$("#packInput").addEventListener("change", async e => {
  const file = e.target.files[0];
  e.target.value = "";
  if (file) importPack(file).catch(err => { progress(null); toast("Could not add the pack: " + err.message, 8000); console.error(err); });
});
function progress(text, frac) {
  const p = $("#importProgress");
  if (text === null) return p.classList.add("hidden");
  p.classList.remove("hidden");
  p.querySelector(".progress-text").textContent = text;
  p.querySelector(".progress-bar span").style.width = Math.round((frac || 0) * 100) + "%";
}
async function importPack(file) {
  progress(`Reading ${file.name}…`, 0);
  db.askPersist();
  const toc = await readZip(file);
  const metaEntry = toc.get("pack.json");
  if (!metaEntry) throw new Error("This file is not a RefME travel pack.");
  const meta = JSON.parse(await entryText(file, metaEntry));
  if (meta.format !== "refme-travel") throw new Error("This file is not a RefME travel pack.");
  const lid = meta.library.id;
  const old = await db.get("libraries", lid);
  const oldPapers = old ? Object.fromEntries((await db.papersOf(lid)).map(p => [p.id, p])) : {};
  const work = old ? await db.workOf(lid) : {};
  let size = 0, pdfCount = 0, i = 0, kept = 0;
  const ids = [];
  for (const p of meta.papers) {
    i++;
    progress(`${meta.library.name}: ${i} of ${meta.papers.length} — ${p.title || ""}`.slice(0, 140), i / meta.papers.length);
    ids.push(p.id);
    const key = `${lid}:${p.id}`;
    const rec = { ...p, lib: lid };
    if (p.pdf && toc.get(p.pdf.file)) {
      pdfCount++; size += p.pdf.size;
      const prev = oldPapers[p.id];
      // (v: 2 = stored as its own copy; older copies may all be the pack's first PDF, so they are replaced)
      const stored = prev && prev.pdf && prev.pdf.sha1 === p.pdf.sha1 && await db.get("pdfs", key);
      const have = stored && stored.v === 2;
      if (!have) {
        let blob = await entryBlob(file, toc.get(p.pdf.file), "application/pdf");
        if (blob.size !== p.pdf.size) throw new Error(`The PDF of “${(p.title || p.id).slice(0, 60)}” came out the wrong size; try adding the pack again.`);
        // a PDF that went to the PC with iPad annotations in it: make them editable here again
        const got = await extractOwn(blob).catch(() => null);
        if (got) {
          blob = new Blob([got.bytes], { type: "application/pdf" });
          const w = work[p.id] || db.emptyWork();
          const mine = new Set((w.annots || []).map(a => a.id));
          if (!w.dirty) w.annots = got.annots;  // the PC's copy is the latest
          else w.annots = [...w.annots, ...got.annots.filter(a => !mine.has(a.id))];
          await db.putWork(lid, p.id, w);
          kept++;
        }
        await db.put("pdfs", { blob, sha1: p.pdf.sha1, v: 2 }, key);
      }
    }
    await db.put("papers", rec, key);
  }
  // papers deleted on the PC: drop them, unless they hold unsent work
  for (const pid of Object.keys(oldPapers)) {
    if (ids.includes(pid)) continue;
    const w = work[pid];
    if (w && (w.dirty || (w.notes || []).some(n => !n.sent))) { ids.push(pid); continue; }
    await db.del("papers", `${lid}:${pid}`); await db.del("pdfs", `${lid}:${pid}`); await db.del("work", `${lid}:${pid}`);
  }
  await db.put("libraries", { id: lid, name: meta.library.name, path: meta.library.path, packCreated: meta.created,
    importedAt: today(), folders: meta.folders || [], paperIds: ids, size, pdfCount, style: meta.library.style || "" });
  progress(null);
  toast(`${old ? "Updated" : "Added"} “${meta.library.name}”: ${meta.papers.length} references, ${pdfCount} PDFs` +
    (kept ? ` (${kept} PDF(s) with your annotations made editable again)` : ""), 6000);
  renderHome();
}

// ------------------------------------------------------------------ library: list of papers
async function loadLibrary(id) {
  state.lib = await db.get("libraries", id);
  state.papers = await db.papersOf(id);
  state.work = await db.workOf(id);
}
async function openLibrary(id) {
  await loadLibrary(id);
  state.filter = "all"; state.folder = null; state.query = ""; $("#libSearch").value = "";
  $("#libTitle").textContent = state.lib.name;
  show("library");
  renderLibrary();
}
const authorsShort = p => {
  const a = p.authors || [];
  if (!a.length) return "";
  const n = x => x.family || x.literal || x.name || "";
  return a.length === 1 ? n(a[0]) : a.length === 2 ? `${n(a[0])} & ${n(a[1])}` : `${n(a[0])} et al.`;
};
const statusOf = p => (state.work[p.id] && state.work[p.id].reading && state.work[p.id].reading.status) || "unread";
const unsentOf = p => { const w = state.work[p.id]; return !!(w && (w.dirty || (w.notes || []).some(n => !n.sent))); };
const marksOf = p => ((state.work[p.id] && state.work[p.id].annots) || []).length;

function folderIds(node) {
  if (!node) return null;
  if (node.type === "group") return null;
  const ids = new Set(node.paper_ids || []);
  for (const c of node.children || []) { const s = folderIds(c); if (s) s.forEach(x => ids.add(x)); }
  return ids;
}
function findFolder(nodes, id) {
  for (const n of nodes || []) { if (n.id === id) return n; const c = findFolder(n.children, id); if (c) return c; }
  return null;
}
function visiblePapers() {
  let list = state.papers;
  const f = state.filter;
  if (f === "unread" || f === "reading" || f === "read") list = list.filter(p => statusOf(p) === f);
  if (f === "marked") list = list.filter(p => marksOf(p));
  if (f === "unsent") list = list.filter(unsentOf);
  if (state.folder) {
    if (state.folder.startsWith("year:")) list = list.filter(p => String(p.year || "?") === state.folder.slice(5));
    else if (state.folder.startsWith("author:")) list = list.filter(p => ((p.authors || [])[0] || {}).family === state.folder.slice(7));
    else { const ids = folderIds(findFolder(state.lib.folders, state.folder)); if (ids) list = list.filter(p => ids.has(p.id)); }
  }
  const q = state.query.toLowerCase().trim();
  if (q) {
    const words = q.split(/\s+/);
    list = list.filter(p => {
      const hay = [p.title, p.journal, p.year, p.doi, (p.keywords || []).join(" "), p.abstract, p.notes,
        (p.authors || []).map(a => `${a.given || ""} ${a.family || ""}`).join(" ")].join(" ").toLowerCase();
      return words.every(w => hay.includes(w));
    });
  }
  const sort = $("#listSort").value;
  const key = {
    read: p => -(Date.parse((state.work[p.id] || {}).reading?.opened || 0) || 0),
    added: p => -(Date.parse(p.added || 0) || 0),
    year: p => -(+p.year || 0),
    title: p => (p.title || "").toLowerCase(),
    author: p => authorsShort(p).toLowerCase(),
  }[sort];
  return list.slice().sort((a, b) => { const x = key(a), y = key(b); return x < y ? -1 : x > y ? 1 : 0; });
}
function renderLibrary() {
  const P = state.papers;
  const count = fn => P.filter(fn).length;
  const filters = [["all", "All references", P.length], ["unread", "To read", count(p => statusOf(p) === "unread")],
    ["reading", "Reading", count(p => statusOf(p) === "reading")], ["read", "Read", count(p => statusOf(p) === "read")],
    ["marked", "Annotated", count(p => marksOf(p))], ["unsent", "Not sent back", count(unsentOf)]];
  $("#libFilters").innerHTML = filters.map(([k, label, n]) =>
    `<button data-filter="${k}" class="${state.filter === k && !state.folder ? "on" : ""}">${label}<span class="n">${n}</span></button>`).join("");
  const folderBtns = [];
  const walk = (nodes, depth) => {
    for (const n of nodes || []) {
      if (n.type === "group") {
        folderBtns.push(`<div class="side-head">${esc(n.name)}</div>`);
        const by = n.groupBy === "year" ? "year" : "author";
        const vals = {};
        for (const p of P) {
          const v = by === "year" ? String(p.year || "?") : ((p.authors || [])[0] || {}).family;
          if (v) vals[v] = (vals[v] || 0) + 1;
        }
        Object.entries(vals).sort((a, b) => by === "year" ? b[0].localeCompare(a[0]) : a[0].localeCompare(b[0])).slice(0, 300)
          .forEach(([v, c]) => folderBtns.push(`<button data-folder="${by}:${esc(v)}" class="${state.folder === `${by}:${v}` ? "on" : ""}">${esc(v)}<span class="n">${c}</span></button>`));
        continue;
      }
      const ids = folderIds(n);
      folderBtns.push(`<button data-folder="${esc(n.id)}" class="${depth ? "fold-child " : ""}${state.folder === n.id ? "on" : ""}">📁 ${esc(n.name)}<span class="n">${ids ? ids.size : ""}</span></button>`);
      walk(n.children, depth + 1);
    }
  };
  walk(state.lib.folders, 0);
  $("#libFolders").innerHTML = folderBtns.join("") || '<span class="muted small">No folders</span>';
  const list = visiblePapers();
  $("#listCount").textContent = `${list.length} of ${P.length}`;
  $("#paperList").innerHTML = list.slice(0, 1500).map(p => {
    const st = statusOf(p), n = marksOf(p);
    return `<div class="paper" data-pid="${esc(p.id)}">
      <span class="dot ${st}" title="${st}"></span>
      <div><div class="t">${esc(p.title || p.original_filename || "(no title)")}</div>
        <div class="m">${esc(authorsShort(p))}${p.year ? " · " + esc(p.year) : ""}${p.journal ? " · " + esc(p.journal) : ""}</div>
        <div class="badges">${p.pdf ? "" : '<span class="badge nopdf">no PDF</span>'}${n ? `<span class="badge">${n} mark${n > 1 ? "s" : ""}</span>` : ""}
          ${unsentOf(p) ? '<span class="badge warn">not sent back</span>' : ""}${(p.claude_notes || []).length ? '<span class="badge">Claude notes</span>' : ""}</div></div>
    </div>`;
  }).join("") || '<p class="muted" style="padding:16px">Nothing here.</p>';
  $("#libSend").disabled = !P.some(unsentOf);
}
$("#libFilters").addEventListener("click", e => { const b = e.target.closest("[data-filter]"); if (!b) return; state.filter = b.dataset.filter; state.folder = null; renderLibrary(); });
$("#libFolders").addEventListener("click", e => {
  const b = e.target.closest("[data-folder]"); if (!b) return;
  state.folder = state.folder === b.dataset.folder ? null : b.dataset.folder; state.filter = "all"; renderLibrary();
  if (innerWidth <= 820) $("#libSide").classList.add("closed");
});
$("#libSearch").addEventListener("input", e => { state.query = e.target.value; clearTimeout(renderLibrary.t); renderLibrary.t = setTimeout(renderLibrary, 150); });
$("#listSort").addEventListener("change", () => { try { localStorage.setItem("rr.sort", $("#listSort").value); } catch (e) { } renderLibrary(); });
try { const s = localStorage.getItem("rr.sort"); if (s) $("#listSort").value = s; } catch (e) { }
$("#paperList").addEventListener("click", e => { const r = e.target.closest("[data-pid]"); if (r) openPaper(r.dataset.pid); });
$("#libBack").onclick = () => renderHome();
$("#libSend").onclick = () => sendBack();
$("#sideToggle").onclick = () => $("#libSide").classList.toggle("closed");
if (innerWidth <= 820) $("#libSide").classList.add("closed");

// ------------------------------------------------------------------ reader
let saveTimer = null;
async function saveWork() {
  const p = state.paper;
  if (!p) return;
  await db.putWork(state.lib.id, p.id, state.work[p.id]);
}
function saveSoon() { clearTimeout(saveTimer); saveTimer = setTimeout(saveWork, 400); }

async function openPaper(pid) {
  const p = state.papers.find(x => x.id === pid);
  if (!p) return;
  if (!p.pdf) {
    state.paper = p;
    show("reader"); $("#readTitle").textContent = p.title || "";
    $("#pdfScroll").innerHTML = '<p style="color:#fff;padding:24px">This reference has no PDF in the travel pack. Its details and notes are in the panel.</p>';
    if (!state.work[pid]) state.work[pid] = db.emptyWork();
    renderPanel();
    return;
  }
  const rec = await db.get("pdfs", `${state.lib.id}:${pid}`);
  if (!rec) return toast("The PDF is missing on this iPad. Add the travel pack again.");
  const w = state.work[pid] || (state.work[pid] = db.emptyWork());
  if (w.reading.status === "unread") w.reading.status = "reading";
  w.reading.opened = today();
  state.paper = p;
  show("reader");
  $("#readTitle").textContent = p.title || p.original_filename || "";
  if (state.viewer) state.viewer.destroy();
  const v = state.viewer = new Viewer($("#pdfScroll"), {
    onChange: annots => { w.annots = annots; w.dirty = true; saveSoon(); if (activePtab() === "marks") renderMarks(); },
    onPage: (page, y) => {
      $("#pageInd").textContent = `${page} / ${v.pages.length}`;
      w.reading.page = page; w.reading.y = +y.toFixed(3); saveSoon();
    },
    onSelect: (a, x, y) => showMarkPop(a, x, y),
    onNote: async (page, point) => {
      const text = await ask("Sticky note", "", "Your note (it is saved in the PDF)");
      if (text) v.add({ id: newId(), type: "note", page, point, color: v.color, comment: text, created: today() });
    },
  });
  v.color = localStorage.getItem("rr.color") || COLORS.yellow;
  v.penColor = localStorage.getItem("rr.pen") || COLORS.red;
  setTool("hand");
  renderSwatches();
  await v.open(rec.blob, (w.annots || []).map(a => ({ ...a })), w.reading.page || 1, w.reading.y || 0);
  saveWork();
  renderPanel();
}
function setTool(t) {
  if (!state.viewer) return;
  state.viewer.setTool(t);
  $$("#tools [data-tool]").forEach(b => b.classList.toggle("on", b.dataset.tool === t));
  renderSwatches();
}
function renderSwatches() {
  const v = state.viewer; if (!v) return;
  const t = v.tool;
  const set = t === "pen" ? ["black", "red", "blue", "green"] : ["yellow", "green", "blue", "pink", "orange"];
  const cur = t === "pen" ? v.penColor : v.color;
  $("#swatches").innerHTML = (t === "hand" || t === "eraser") ? "" :
    set.map(k => `<button data-color="${COLORS[k]}" style="background:${COLORS[k]}" class="${cur === COLORS[k] ? "on" : ""}" title="${k}"></button>`).join("") +
    (t === "pen" ? `<button data-width title="Pen width" style="width:auto;border-radius:10px;padding:0 8px">${v.penWidth <= 1 ? "Fine" : v.penWidth <= 2 ? "Medium" : "Thick"}</button>` : "");
}
$("#tools").addEventListener("click", e => {
  const b = e.target.closest("[data-tool]");
  if (b) setTool(b.dataset.tool);
});
$("#undo").onclick = () => { if (state.viewer && !state.viewer.undo()) toast("Nothing to undo", 1500); };
$("#swatches").addEventListener("click", e => {
  const v = state.viewer; if (!v) return;
  const c = e.target.closest("[data-color]"), w = e.target.closest("[data-width]");
  if (c) {
    if (v.tool === "pen") { v.penColor = c.dataset.color; localStorage.setItem("rr.pen", v.penColor); }
    else { v.color = c.dataset.color; localStorage.setItem("rr.color", v.color); }
  }
  if (w) v.penWidth = v.penWidth <= 1 ? 1.6 : v.penWidth <= 2 ? 3 : 0.8;
  renderSwatches();
});
$("#zoomIn").onclick = () => state.viewer && state.viewer.setZoom(state.viewer.zoom * 1.2);
$("#zoomOut").onclick = () => state.viewer && state.viewer.setZoom(state.viewer.zoom / 1.2);
$("#zoomFit").onclick = () => state.viewer && state.viewer.setZoom(1);
$("#panelToggle").onclick = () => { $("#panel").classList.toggle("closed"); setTimeout(() => state.viewer && state.viewer.layout(true), 50); };
if (innerWidth <= 900) $("#panel").classList.add("closed");
$("#readBack").onclick = async () => {
  clearTimeout(saveTimer); await saveWork();
  if (state.viewer) { state.viewer.destroy(); state.viewer = null; }
  state.paper = null;
  show("library"); renderLibrary();
};
document.addEventListener("keydown", e => {
  if (!state.viewer || $("#reader").classList.contains("hidden")) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); state.viewer.undo(); }
});

// tapping a mark: comment, colour, delete
function closePop() { $("#pop").classList.add("hidden"); }
function showMarkPop(a, x, y) {
  const pop = $("#pop");
  const kind = { highlight: "Highlight", ink: "Drawing", note: "Note" }[a.type];
  const colors = a.type === "ink" ? ["black", "red", "blue", "green"] : ["yellow", "green", "blue", "pink", "orange"];
  pop.innerHTML = `<b>${kind} · page ${a.page}</b>
    ${a.excerpt ? `<div class="excerpt">“${esc(a.excerpt)}”</div>` : ""}
    <textarea rows="3" placeholder="${a.type === "note" ? "Note" : "Add a comment"}">${esc(a.comment || "")}</textarea>
    <div class="swatches">${colors.map(k => `<button data-c="${COLORS[k]}" style="background:${COLORS[k]}" class="${a.color === COLORS[k] ? "on" : ""}"></button>`).join("")}</div>
    <div class="row"><button class="danger" data-del>Delete</button><span class="grow"></span><button data-close>Close</button><button class="primary" data-save>Save</button></div>`;
  pop.classList.remove("hidden");
  const w = 300, h = pop.offsetHeight;
  pop.style.left = Math.max(8, Math.min(innerWidth - w - 8, x - w / 2)) + "px";
  pop.style.top = Math.max(8, Math.min(innerHeight - h - 8, y + 14)) + "px";
  pop.onclick = e => {
    const v = state.viewer;
    if (e.target.closest("[data-c]")) { v.update(a.id, { color: e.target.closest("[data-c]").dataset.c }); pop.querySelectorAll("[data-c]").forEach(b => b.classList.toggle("on", b === e.target.closest("[data-c]"))); }
    if (e.target.closest("[data-del]")) { v.remove(a.id); closePop(); }
    if (e.target.closest("[data-close]")) closePop();
    if (e.target.closest("[data-save]")) { v.update(a.id, { comment: pop.querySelector("textarea").value.trim() }); closePop(); }
  };
}
$("#pdfScroll").addEventListener("scroll", () => closePop(), { passive: true });

// ------------------------------------------------------------------ the side panel
const activePtab = () => ($$(".panel-tabs .on")[0] || {}).dataset?.ptab || "outline";
$$(".panel-tabs button").forEach(b => b.onclick = () => {
  $$(".panel-tabs button").forEach(x => x.classList.toggle("on", x === b));
  $$(".ptab").forEach(x => x.classList.toggle("hidden", x.id !== "ptab-" + b.dataset.ptab));
  renderPanel();
});
function renderPanel() {
  const t = activePtab();
  if (t === "outline") renderOutline();
  if (t === "info") renderInfo();
  if (t === "notes") renderNotes();
  if (t === "marks") renderMarks();
}
function renderOutline() {
  const p = state.paper, s = p.structure || {};
  const jump = (it, cls = "") => `<button class="jump ${cls}" data-page="${it.page}" data-y="${it.y || 0}"><span class="pg">p. ${it.page}</span>${esc(it.title || it.label)}${it.caption ? `<span class="cap">${esc(it.caption.slice(0, 160))}</span>` : ""}</button>`;
  let html = "";
  if (p.abstract) html += `<h4>Abstract</h4><p class="small">${esc(p.abstract.slice(0, 1800))}</p>`;
  html += `<h4>Sections</h4>` + ((s.outline || []).length ? s.outline.map(o => jump(o, o.level > 1 ? "l2" : "")).join("") : '<p class="muted small">No section headings found in this PDF.</p>');
  if ((s.figures || []).length) html += `<h4>Figures</h4>` + s.figures.map(f => jump(f)).join("");
  if ((s.tables || []).length) html += `<h4>Tables</h4>` + s.tables.map(f => jump(f)).join("");
  $("#ptab-outline").innerHTML = html;
}
function renderInfo() {
  const p = state.paper, w = state.work[p.id] || db.emptyWork();
  const auth = (p.authors || []).map(a => `${a.given || ""} ${a.family || a.literal || ""}`.trim()).join(", ");
  const st = w.reading.status;
  $("#ptab-info").innerHTML = `<div class="info">
    <div class="status-row">${["unread", "reading", "read"].map(k => `<button data-status="${k}" class="${st === k ? "on" : ""}">${{ unread: "To read", reading: "Reading", read: "Read ✓" }[k]}</button>`).join("")}</div>
    <h3 style="margin:6px 0">${esc(p.title || "")}</h3>
    <dl>
      ${auth ? `<dt>Authors</dt><dd>${esc(auth)}</dd>` : ""}
      ${p.journal ? `<dt>Journal</dt><dd>${esc(p.journal)}${p.volume ? ", " + esc(p.volume) : ""}${p.issue ? "(" + esc(p.issue) + ")" : ""}${p.pages ? ", " + esc(p.pages) : ""}${p.year ? " (" + esc(p.year) + ")" : ""}</dd>` : p.year ? `<dt>Year</dt><dd>${esc(p.year)}</dd>` : ""}
      ${p.doi ? `<dt>DOI</dt><dd><a href="https://doi.org/${esc(p.doi)}" target="_blank" rel="noopener">${esc(p.doi)}</a></dd>` : ""}
      ${p.times_cited != null ? `<dt>Times cited</dt><dd>${esc(p.times_cited)} ${p.citations_updated ? `<span class="muted small">(as of ${esc(p.citations_updated)})</span>` : ""}
        ${p.wos_url ? ` · <a href="${esc(p.wos_url)}" target="_blank" rel="noopener">Web of Science</a>` : ""}</dd>` : ""}
      ${(p.keywords || []).length ? `<dt>Keywords</dt><dd>${p.keywords.map(k => `<span class="badge">${esc(k)}</span>`).join(" ")}</dd>` : ""}
      ${p.abstract ? `<dt>Abstract</dt><dd class="small">${esc(p.abstract)}</dd>` : ""}
      ${p.structure && p.structure.pages ? `<dt>Pages in the PDF</dt><dd>${p.structure.pages}</dd>` : ""}
    </dl></div>`;
}
$("#ptab-info").addEventListener("click", e => {
  const b = e.target.closest("[data-status]"); if (!b || !state.paper) return;
  const w = state.work[state.paper.id]; w.reading.status = b.dataset.status; saveWork(); renderInfo();
});
const mdLite = s => esc(s).replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>").replace(/(^|\n)#+\s*([^\n]+)/g, "$1<b>$2</b>").replace(/\n/g, "<br>");
function renderNotes() {
  const p = state.paper, w = state.work[p.id] || db.emptyWork();
  const when = d => { try { return new Date(d).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }); } catch (e) { return String(d).slice(0, 16); } };
  const mine = (w.notes || []).slice().reverse().map(n => `<div class="note-card"><div class="meta">iPad · ${esc(when(n.date))}
      ${n.sent ? "· sent" : '· <span class="unsent">not sent yet</span>'}<span class="grow"></span>
      ${n.sent ? "" : `<button data-edit="${n.id}">Edit</button><button class="danger" data-del="${n.id}">Delete</button>`}</div>
      <div class="body">${esc(n.text)}</div></div>`).join("");
  const claude = (p.claude_notes || []).slice().reverse().map(n => `<div class="note-card"><div class="meta">${esc(n.q || "Claude")} · ${esc(String(n.date || "").slice(0, 10))}${n.source ? " · " + esc(n.source) : ""}</div>
      <div class="body">${mdLite(n.a || "")}</div></div>`).join("");
  $("#ptab-notes").innerHTML = `<button class="primary" id="addNote">+ New note</button>
    <p class="muted small">Notes go back to RefME with <b>Send back</b> and are added to the reference's notes.</p>
    ${mine}
    ${p.notes ? `<h4>Notes in RefME</h4><div class="note-card"><div class="body">${esc(p.notes)}</div></div>` : ""}
    ${claude ? `<h4>Saved Claude Notes</h4>${claude}` : ""}`;
}
$("#ptab-notes").addEventListener("click", async e => {
  const p = state.paper; if (!p) return;
  const w = state.work[p.id] || (state.work[p.id] = db.emptyWork());
  w.notes = w.notes || [];
  if (e.target.closest("#addNote")) {
    const t = await ask("New note", "", "Write your note about this paper");
    if (t) { w.notes.push({ id: newId(), text: t, date: today(), sent: false }); await saveWork(); renderNotes(); }
  }
  const ed = e.target.closest("[data-edit]"), del = e.target.closest("[data-del]");
  if (ed) {
    const n = w.notes.find(x => x.id === ed.dataset.edit);
    const t = await ask("Edit note", n.text);
    if (t !== null) { n.text = t; await saveWork(); renderNotes(); }
  }
  if (del && await confirmBox("Delete this note?", "It hasn't been sent to RefME yet.", "Delete", true)) {
    w.notes = w.notes.filter(x => x.id !== del.dataset.del); await saveWork(); renderNotes();
  }
});
function renderMarks() {
  const v = state.viewer;
  const list = (v ? v.annots : (state.work[state.paper.id] || {}).annots || []).slice().sort((a, b) => a.page - b.page);
  $("#ptab-marks").innerHTML = list.length ? list.map(a => `<div class="mark-item" data-mark="${a.id}">
      <span class="sw" style="background:${esc(a.color)}"></span>
      <div><div class="small"><b>${{ highlight: "Highlight", ink: "Drawing", note: "Note" }[a.type]}</b> · page ${a.page}</div>
        ${a.excerpt ? `<div class="small">“${esc(a.excerpt.slice(0, 220))}”</div>` : ""}
        ${a.comment ? `<div class="small muted">${esc(a.comment)}</div>` : ""}</div></div>`).join("")
    : '<p class="muted small">No marks yet. Use the highlighter 🖍, pen ✒️ or sticky note 🗒 in the toolbar.</p>';
}
$("#ptab-marks").addEventListener("click", e => {
  const m = e.target.closest("[data-mark]"); if (!m || !state.viewer) return;
  const a = state.viewer.annots.find(x => x.id === m.dataset.mark);
  if (!a) return;
  const p = state.viewer.pages[a.page - 1];
  const yTop = a.type === "note" ? a.point[1] : a.type === "highlight" ? Math.max(...a.rects.map(r => r[3])) : Math.max(...a.paths.flat().map(q => q[1]));
  const v = p.vp.convertToViewportPoint(0, yTop);
  state.viewer.goTo(a.page, Math.max(0, v[1] / p.vp.height - 0.05));
});
$("#ptab-outline").addEventListener("click", e => {
  const j = e.target.closest("[data-page]"); if (!j || !state.viewer) return;
  state.viewer.goTo(+j.dataset.page, +j.dataset.y);
  if (innerWidth <= 900) $("#panel").classList.add("closed");
});
$("#findForm").onsubmit = async e => {
  e.preventDefault();
  const q = $("#findInput").value;
  if (!state.viewer) return;
  $("#findResults").innerHTML = '<p class="muted small">Searching…</p>';
  const hits = await state.viewer.find(q);
  const low = q.toLowerCase();
  $("#findResults").innerHTML = hits.length ? `<p class="muted small">${hits.length} found</p>` + hits.map((h, i) => {
    const k = h.snippet.toLowerCase().indexOf(low);
    const s = k >= 0 ? esc(h.snippet.slice(0, k)) + "<mark>" + esc(h.snippet.slice(k, k + q.length)) + "</mark>" + esc(h.snippet.slice(k + q.length)) : esc(h.snippet);
    return `<button class="find-hit" data-hit="${i}"><b>p. ${h.page}</b> …${s}…</button>`;
  }).join("") : '<p class="muted small">Not found (scanned PDFs have no searchable text).</p>';
  $("#findResults")._hits = hits;
};
$("#findResults").addEventListener("click", e => {
  const b = e.target.closest("[data-hit]"); if (!b) return;
  const h = $("#findResults")._hits[+b.dataset.hit];
  state.viewer.flash(h.page, h.at, h.len);
});

// ------------------------------------------------------------------ sending changes back to RefME
async function sendBack() {
  const lib = state.lib;
  const work = await db.workOf(lib.id);
  const changed = Object.entries(work).filter(([, w]) => w.dirty || (w.notes || []).some(n => !n.sent));
  if (!changed.length) return toast("Nothing to send: no new annotations or notes.");
  const files = [], papers = {}, baked = {};
  let i = 0;
  modal(`<h3>Preparing changes for RefME…</h3><p class="muted" id="sbProg"></p>`);
  try {
    for (const [pid, w] of changed) {
      i++;
      $("#sbProg") && ($("#sbProg").textContent = `${i} of ${changed.length}`);
      const p = state.papers.find(x => x.id === pid) || (await db.get("papers", `${lib.id}:${pid}`)) || {};
      const entry = { base_sha1: p.pdf ? p.pdf.sha1 : "", notes: (w.notes || []).filter(n => !n.sent).map(n => ({ id: n.id, text: n.text, date: n.date })),
                      annotations: (w.annots || []).length, title: p.title || "" };
      if (w.dirty && p.pdf) {
        const rec = await db.get("pdfs", `${lib.id}:${pid}`);
        if (rec) {
          const bytes = await bake(await rec.blob.arrayBuffer(), w.annots || []);
          files.push({ name: `pdfs/${pid}.pdf`, data: bytes });
          entry.pdf = `pdfs/${pid}.pdf`;
          baked[pid] = await sha1Hex(bytes);
        }
      }
      papers[pid] = entry;
    }
  } catch (err) {
    $("#modal").classList.add("hidden");
    return toast("Could not prepare the changes: " + err.message, 8000);
  }
  const stamp = new Date();
  const pad = n => String(n).padStart(2, "0");
  const st = `${stamp.getFullYear()}-${pad(stamp.getMonth() + 1)}-${pad(stamp.getDate())} ${pad(stamp.getHours())}${pad(stamp.getMinutes())}`;
  const meta = { format: "refme-return", version: 1, library_id: lib.id, library_name: lib.name, pack_created: lib.packCreated,
                 created: today(), device: "RefME Reader (iPad)", papers };
  files.unshift({ name: "return.json", data: new TextEncoder().encode(JSON.stringify(meta)) });
  const blob = writeZip(files);
  const name = `${lib.name.replace(/[\\/:*?"<>|]+/g, "_")} - iPad changes ${st}.refmereturn`;
  const file = new File([blob], name, { type: "application/octet-stream" });
  const markSent = async () => {
    for (const [pid, w] of changed) {
      if (baked[pid]) { w.dirty = false; w.sentSha1 = baked[pid]; }
      else if (w.dirty && !papers[pid].pdf) w.dirty = false;
      (w.notes || []).forEach(n => n.sent = true);
      await db.putWork(lib.id, pid, w);
    }
    state.work = await db.workOf(lib.id);
  };
  modal(`<h3>Send back to RefME</h3>
    <p>${changed.length} paper(s): ${Object.keys(baked).length} annotated PDF(s), ${Object.values(papers).reduce((n, x) => n + x.notes.length, 0)} note(s) · ${fmtMB(blob.size)}</p>
    <p class="small">Tap <b>Save…</b>, choose <b>Save to Files</b>, and save it into the <b>RefME iPad</b> folder of this library
      (the folder the travel pack came from, in Dropbox or OneDrive). RefME on the PC takes it in by itself.</p>
    <div class="btns"><button data-x>Cancel</button><button class="primary" data-go>Save…</button></div>`, (box, close) => {
    box.querySelector("[data-x]").onclick = close;
    box.querySelector("[data-go]").onclick = async () => {
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        try {
          await navigator.share({ files: [file], title: name });
          await markSent(); close(); toast("Sent. RefME takes the changes in when it sees the file.", 6000);
          refreshAfterSend();
        } catch (err) { if (err.name !== "AbortError") toast("Could not share: " + err.message, 6000); }
      } else {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(file); a.download = name; document.body.appendChild(a); a.click();
        setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
        close();
        if (await confirmBox("Did the file save?", `If <b>${esc(name)}</b> is now in the library's <b>RefME iPad</b> folder (move it there from Downloads if needed), mark these changes as sent.`, "Mark as sent")) {
          await markSent(); refreshAfterSend();
        }
      }
    };
  });
}
function refreshAfterSend() {
  if (!$("#library").classList.contains("hidden")) renderLibrary();
  if (!$("#home").classList.contains("hidden")) renderHome();
  if (state.paper && activePtab() === "notes") renderNotes();
}

// ------------------------------------------------------------------ help
$("#btnHelp").onclick = () => modal(`<div class="help"><h3>RefME Reader</h3>
  <h4>Getting your libraries onto the iPad</h4>
  <ol><li>On the PC, in RefME: <b>File → Send to iPad…</b>, tick the libraries, <b>Make travel packs</b>. Each library gets a
    <code>.refmepack</code> file in a <b>RefME iPad</b> folder next to the library (in Dropbox or OneDrive).</li>
  <li>Here: <b>+ Add travel pack</b> → in the Files app, open Dropbox or OneDrive and choose the file. Everything is copied onto the iPad, so it works with no internet.</li>
  <li>To bring the iPad up to date later, make a new pack on the PC and add it again. Your annotations, notes and reading progress are kept.</li></ol>
  <h4>Reading</h4>
  <ul><li><b>Outline</b> (▤ panel): abstract, sections, figures and tables. Tap one to jump there.</li>
  <li><b>Info</b>: details, DOI, times cited, and To read / Reading / Read.</li>
  <li><b>Find</b> searches the text of the paper. Pinch or use − ⤢ + to zoom.</li></ul>
  <h4>Annotating</h4>
  <ul><li>🖍 <b>Highlighter</b>: drag across the text with your finger or Apple Pencil; it snaps to the lines.</li>
  <li>✒️ <b>Pen</b>: write or draw with the Apple Pencil. Once the Pencil is used, fingers scroll and only the Pencil draws.</li>
  <li>🗒 <b>Sticky note</b>: tap where it goes. ⌫ <b>Eraser</b>: touch a mark. ↶ undoes.</li>
  <li>In ✋ reading mode, tap a mark to comment on it, change its colour or delete it.</li>
  <li>Annotations are saved into the PDF as standard PDF annotations, so they show in RefME, Adobe and other PDF readers.</li></ul>
  <h4>Sending changes back</h4>
  <p><b>Send back</b> makes one <code>.refmereturn</code> file with your annotated PDFs and new notes. Save it into the
    library's <b>RefME iPad</b> folder; RefME on the PC takes it in automatically (or use <b>File → Bring in iPad changes…</b>).
    If a PDF was also changed on the PC meanwhile, RefME keeps both (the iPad copy is added as a supplementary file).</p>
  <h4>Keep the app and papers</h4>
  <p>In Safari, tap Share → <b>Add to Home Screen</b> and open RefME Reader from there: iPadOS then keeps its papers permanently and it opens without internet.</p>
  <div class="btns"><button class="primary" data-x>Close</button></div></div>`, (box, close) => box.querySelector("[data-x]").onclick = close);

// ------------------------------------------------------------------ offline + updates
if ("serviceWorker" in navigator && location.protocol !== "file:") {
  navigator.serviceWorker.register("sw.js").then(reg => {
    reg.addEventListener("updatefound", () => {
      const nw = reg.installing;
      nw && nw.addEventListener("statechange", () => {
        if (nw.state === "installed" && navigator.serviceWorker.controller) $("#update").classList.remove("hidden");
      });
    });
  }).catch(() => { });
  $("#updateGo").onclick = () => location.reload();
}
addEventListener("pagehide", () => { clearTimeout(saveTimer); saveWork(); });
document.addEventListener("visibilitychange", () => { if (document.hidden) { clearTimeout(saveTimer); saveWork(); } });

// for automated tests on the developer's own computer only
if (location.hostname === "localhost" || location.hostname === "127.0.0.1") window.__rr = { state, db, openLibrary, openPaper, sendBack, renderHome };

renderHome();
