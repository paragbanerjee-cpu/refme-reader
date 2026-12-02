// The PDF reader: pages drawn with pdf.js (only those near the screen, to spare the iPad's
// memory), with the annotations drawn on top as SVG and the tools that make them.
import * as pdfjsLib from "../vendor/pdfjs/pdf.min.mjs";
import { newId } from "./annots.js";

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL("../vendor/pdfjs/pdf.worker.min.mjs", import.meta.url).href;
const VENDOR = new URL("../vendor/pdfjs/", import.meta.url).href;
const SVG = "http://www.w3.org/2000/svg";
const MAX_CANVAS_PIXELS = 4096 * 4096;  // iPad Safari refuses bigger canvases
const KEEP_RENDERED = 7;                 // pages kept drawn at once

export class Viewer {
  constructor(scroller, hooks = {}) {
    this.scroller = scroller;
    this.hooks = hooks;  // onChange(annots), onPage(page, y), onSelect(annot, clientX, clientY), onNote(page, point)
    this.tool = "hand";
    this.color = "#ffd400";
    this.penColor = "#e5484d";
    this.penWidth = 1.6;
    this.zoom = 1;
    this.annots = [];
    this.undoStack = [];
    this.pencilSeen = false;
    this.pages = [];
    this.textCache = new Map();
    this.rendered = new Map();  // page number -> render generation
    this.gen = 0;
    this.wrap = document.createElement("div");
    this.wrap.className = "pages";
    scroller.innerHTML = "";
    scroller.appendChild(this.wrap);
    this._onScroll = () => this._scrolled();
    scroller.addEventListener("scroll", this._onScroll, { passive: true });
    // Apple Pencil: stop it from scrolling the page while a drawing tool is on; fingers still scroll
    this._touch = e => {
      if (this.tool === "hand") return;
      if ([...e.touches].some(t => t.touchType === "stylus")) e.preventDefault();
    };
    scroller.addEventListener("touchstart", this._touch, { passive: false });
    scroller.addEventListener("touchmove", this._touch, { passive: false });
    // pinch to zoom (Safari) and Ctrl + wheel (desktop)
    this._gStart = e => { e.preventDefault(); this._pinch = this.zoom; };
    this._gChange = e => { e.preventDefault(); this.wrap.style.transformOrigin = "50% 0"; this.wrap.style.transform = `scale(${e.scale})`; };
    this._gEnd = e => { e.preventDefault(); this.wrap.style.transform = ""; this.setZoom(this._pinch * e.scale); };
    scroller.addEventListener("gesturestart", this._gStart);
    scroller.addEventListener("gesturechange", this._gChange);
    scroller.addEventListener("gestureend", this._gEnd);
    this._wheel = e => { if (e.ctrlKey) { e.preventDefault(); this.setZoom(this.zoom * (e.deltaY < 0 ? 1.1 : 0.9)); } };
    scroller.addEventListener("wheel", this._wheel, { passive: false });
    this._resize = () => { clearTimeout(this._rt); this._rt = setTimeout(() => this.layout(true), 200); };
    addEventListener("resize", this._resize);
  }

  async open(blob, annots, page = 1, y = 0) {
    this.annots = annots || [];
    const data = new Uint8Array(await blob.arrayBuffer());
    this.doc = await pdfjsLib.getDocument({
      data, cMapUrl: VENDOR + "cmaps/", cMapPacked: true, standardFontDataUrl: VENDOR + "standard_fonts/",
      isEvalSupported: false, enableXfa: false,
    }).promise;
    this.pages = [];
    for (let i = 1; i <= this.doc.numPages; i++) {
      const p = await this.doc.getPage(i);
      const vp = p.getViewport({ scale: 1 });
      const el = document.createElement("div");
      el.className = "page";
      el.dataset.page = i;
      el.innerHTML = `<canvas></canvas><svg class="marks" xmlns="${SVG}"></svg><div class="page-num">${i}</div>`;
      this.wrap.appendChild(el);
      this.pages.push({ n: i, page: p, base: vp, el, canvas: el.querySelector("canvas"), svg: el.querySelector("svg") });
      this._bind(this.pages[i - 1]);
    }
    this.layout();
    this.goTo(page, y, false);
    this._scrolled();
  }

  destroy() {
    this.scroller.removeEventListener("scroll", this._onScroll);
    this.scroller.removeEventListener("touchstart", this._touch);
    this.scroller.removeEventListener("touchmove", this._touch);
    this.scroller.removeEventListener("gesturestart", this._gStart);
    this.scroller.removeEventListener("gesturechange", this._gChange);
    this.scroller.removeEventListener("gestureend", this._gEnd);
    this.scroller.removeEventListener("wheel", this._wheel);
    removeEventListener("resize", this._resize);
    for (const p of this.pages) { p.canvas.width = p.canvas.height = 0; }
    if (this.doc) this.doc.destroy();
    this.scroller.innerHTML = "";
  }

  // ------------------------------------------------------------------ layout and drawing
  fitScale(p) {
    const avail = Math.max(200, this.scroller.clientWidth - 30);
    return avail / p.base.width;
  }
  layout(keepPlace = false) {
    if (!this.pages.length) return;
    const place = keepPlace ? this.currentPlace() : null;
    const s = this.fitScale(this.pages[0]) * this.zoom;
    this.scale = s;
    for (const p of this.pages) {
      p.vp = p.page.getViewport({ scale: s });
      p.el.style.width = p.vp.width + "px";
      p.el.style.height = p.vp.height + "px";
      p.svg.setAttribute("viewBox", `0 0 ${p.vp.width} ${p.vp.height}`);
      p.svg.setAttribute("width", p.vp.width);
      p.svg.setAttribute("height", p.vp.height);
      this.drawMarks(p);
    }
    this.gen++;
    this.rendered.clear();
    if (place) this.goTo(place.page, place.y, false);
    this._scrolled();
  }
  setZoom(z) {
    this.zoom = Math.max(0.5, Math.min(4, z));
    this.layout(true);
  }
  currentPlace() {
    const mid = this.scroller.scrollTop + 60;
    for (const p of this.pages) {
      const top = p.el.offsetTop, h = p.el.offsetHeight;
      if (mid < top + h) return { page: p.n, y: Math.max(0, Math.min(1, (mid - top) / h)) };
    }
    return { page: this.pages.length, y: 0 };
  }
  goTo(page, y = 0, smooth = true) {
    const p = this.pages[Math.max(0, Math.min(this.pages.length - 1, page - 1))];
    if (!p) return;
    const top = p.el.offsetTop + (y || 0) * p.el.offsetHeight - (y ? 40 : 8);
    this.scroller.scrollTo({ top: Math.max(0, top), behavior: smooth ? "smooth" : "auto" });
  }
  _scrolled() {
    clearTimeout(this._st);
    this._st = setTimeout(() => {
      const place = this.currentPlace();
      if (this.hooks.onPage) this.hooks.onPage(place.page, place.y);
      this._renderVisible();
    }, 60);
  }
  async _renderVisible() {
    const top = this.scroller.scrollTop, bottom = top + this.scroller.clientHeight;
    const want = this.pages.filter(p => p.el.offsetTop + p.el.offsetHeight > top - 800 && p.el.offsetTop < bottom + 800);
    // free pages far away
    const keep = new Set(want.map(p => p.n));
    if (this.rendered.size > KEEP_RENDERED) {
      for (const n of [...this.rendered.keys()]) {
        if (!keep.has(n)) { const p = this.pages[n - 1]; p.canvas.width = p.canvas.height = 0; this.rendered.delete(n); }
      }
    }
    for (const p of want) {
      if (this.rendered.get(p.n) === this.gen) continue;
      this.rendered.set(p.n, this.gen);
      await this._render(p, this.gen);
    }
  }
  async _render(p, gen) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let s = this.scale * dpr;
    if (p.base.width * s * p.base.height * s > MAX_CANVAS_PIXELS) s = Math.sqrt(MAX_CANVAS_PIXELS / (p.base.width * p.base.height));
    const vp = p.page.getViewport({ scale: s });
    const c = document.createElement("canvas");
    c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
    try {
      if (p.task) p.task.cancel();
      p.task = p.page.render({ canvasContext: c.getContext("2d"), viewport: vp, annotationMode: pdfjsLib.AnnotationMode.ENABLE });
      await p.task.promise;
    } catch (e) { return; }
    if (gen !== this.gen) return;
    c.style.width = p.vp.width + "px"; c.style.height = p.vp.height + "px";
    p.canvas.replaceWith(c);
    p.canvas.width = p.canvas.height = 0;
    p.canvas = c;
  }

  // ------------------------------------------------------------------ coordinates
  toPdf(p, clientX, clientY) {
    const r = p.el.getBoundingClientRect();
    const sx = p.vp.width / r.width;  // during a pinch the page is scaled by CSS
    return p.vp.convertToPdfPoint((clientX - r.left) * sx, (clientY - r.top) * sx);
  }
  toView(p, x, y) { return p.vp.convertToViewportPoint(x, y); }
  rectToView(p, [x1, y1, x2, y2]) {
    const [ax, ay] = this.toView(p, x1, y1), [bx, by] = this.toView(p, x2, y2);
    return { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay) };
  }

  // ------------------------------------------------------------------ annotations on screen
  drawMarks(p) {
    if (!p.vp) return;
    p.svg.innerHTML = "";
    for (const a of this.annots.filter(a => a.page === p.n)) p.svg.appendChild(this._markEl(p, a));
  }
  redrawPage(n) { const p = this.pages[n - 1]; if (p) this.drawMarks(p); }
  _markEl(p, a) {
    const g = document.createElementNS(SVG, "g");
    g.dataset.id = a.id;
    g.classList.add("mark", "mark-" + a.type);
    if (a.type === "highlight") {
      for (const r of a.rects) {
        const v = this.rectToView(p, r);
        const el = document.createElementNS(SVG, "rect");
        Object.entries({ x: v.x, y: v.y, width: v.w, height: v.h, fill: a.color, "fill-opacity": a.opacity ?? 0.4 }).forEach(([k, val]) => el.setAttribute(k, val));
        el.style.mixBlendMode = "multiply";
        g.appendChild(el);
      }
      if (a.comment) {
        const r = this.rectToView(p, a.rects[0]);
        const dot = document.createElementNS(SVG, "circle");
        Object.entries({ cx: r.x - 6, cy: r.y + 4, r: 4, fill: a.color, stroke: "#333", "stroke-width": 0.6 }).forEach(([k, val]) => dot.setAttribute(k, val));
        g.appendChild(dot);
      }
    } else if (a.type === "ink") {
      for (const path of a.paths) {
        const el = document.createElementNS(SVG, "polyline");
        el.setAttribute("points", path.map(([x, y]) => this.toView(p, x, y).join(",")).join(" "));
        Object.entries({ fill: "none", stroke: a.color, "stroke-width": (a.width || 2) * this.scale, "stroke-linecap": "round", "stroke-linejoin": "round", "stroke-opacity": a.opacity ?? 1 }).forEach(([k, val]) => el.setAttribute(k, val));
        g.appendChild(el);
      }
    } else {
      const [x, y] = this.toView(p, a.point[0], a.point[1]);
      const s = 20 * this.scale;
      const el = document.createElementNS(SVG, "rect");
      Object.entries({ x, y, width: s, height: s, rx: 3 * this.scale, fill: a.color, stroke: "#444", "stroke-width": 0.8 }).forEach(([k, val]) => el.setAttribute(k, val));
      const t = document.createElementNS(SVG, "text");
      Object.entries({ x: x + s / 2, y: y + s * 0.72, "text-anchor": "middle", "font-size": s * 0.7 }).forEach(([k, val]) => t.setAttribute(k, val));
      t.textContent = "✎";
      g.append(el, t);
    }
    return g;
  }

  // ------------------------------------------------------------------ editing
  _snapshot() {
    this.undoStack.push(JSON.stringify(this.annots));
    if (this.undoStack.length > 60) this.undoStack.shift();
  }
  _changed(pages) {
    for (const n of new Set(pages)) this.redrawPage(n);
    if (this.hooks.onChange) this.hooks.onChange(this.annots);
  }
  add(a) { this._snapshot(); this.annots.push(a); this._changed([a.page]); }
  update(id, fields) {
    const a = this.annots.find(x => x.id === id);
    if (!a) return;
    this._snapshot(); Object.assign(a, fields); this._changed([a.page]);
  }
  remove(id) {
    const a = this.annots.find(x => x.id === id);
    if (!a) return;
    this._snapshot(); this.annots = this.annots.filter(x => x.id !== id); this._changed([a.page]);
  }
  undo() {
    if (!this.undoStack.length) return false;
    const before = this.annots;
    this.annots = JSON.parse(this.undoStack.pop());
    this._changed([...before, ...this.annots].map(a => a.page));
    return true;
  }
  setTool(t) {
    this.tool = t;
    this.scroller.dataset.tool = t;
    for (const p of this.pages) p.el.style.touchAction = t === "hand" || this.pencilSeen ? "" : "none";
  }

  // ------------------------------------------------------------------ text (for the highlighter and Find)
  async textItems(p) {
    if (this.textCache.has(p.n)) return this.textCache.get(p.n);
    let items = [];
    try {
      const tc = await p.page.getTextContent();
      for (const it of tc.items) {
        if (!it.str || !it.str.trim()) continue;
        const [a, b, c, d, e, f] = it.transform;
        if (Math.abs(b) > 0.01 || Math.abs(c) > 0.01) continue;  // rotated text
        const h = Math.abs(d) || Math.hypot(c, d) || 8;
        items.push({ str: it.str, x1: e, x2: e + (it.width || h * it.str.length * 0.5), y1: f - h * 0.22, y2: f + h * 0.82 });
      }
    } catch (e) { items = []; }
    this.textCache.set(p.n, items);
    return items;
  }
  _nearest(items, [x, y]) {
    let best = -1, bd = Infinity;
    items.forEach((it, i) => {
      const dx = x < it.x1 ? it.x1 - x : x > it.x2 ? x - it.x2 : 0;
      const dy = y < it.y1 ? it.y1 - y : y > it.y2 ? y - it.y2 : 0;
      const d = dx * dx * 0.3 + dy * dy * 4;  // stay on the line the finger is on
      if (d < bd) { bd = d; best = i; }
    });
    return best;
  }
  _selection(items, s, e) {
    let i0 = this._nearest(items, s), i1 = this._nearest(items, e);
    if (i0 < 0) return null;
    if (i0 > i1) { [i0, i1] = [i1, i0]; [s, e] = [e, s]; }
    const rects = [], text = [];
    for (let i = i0; i <= i1; i++) {
      const it = items[i];
      let x1 = it.x1, x2 = it.x2;
      if (i === i0) x1 = Math.max(it.x1, Math.min(it.x2, s[0]));
      if (i === i1) x2 = Math.min(it.x2, Math.max(it.x1, e[0]));
      if (i0 === i1) { x1 = Math.max(it.x1, Math.min(s[0], e[0])); x2 = Math.min(it.x2, Math.max(s[0], e[0])); }
      if (x2 - x1 < 0.5) continue;
      const n = it.str.length, w = it.x2 - it.x1 || 1;
      let c1 = Math.max(0, Math.min(n - 1, Math.floor((x1 - it.x1) / w * n)));
      let c2 = Math.max(c1 + 1, Math.min(n, Math.ceil((x2 - it.x1) / w * n)));
      // snap to whole words, as a highlighter pen is used
      while (c1 > 0 && /\S/.test(it.str[c1 - 1])) c1--;
      while (c2 < n && /\S/.test(it.str[c2])) c2++;
      x1 = it.x1 + c1 / n * w; x2 = it.x1 + c2 / n * w;
      text.push(it.str.slice(c1, c2));
      const last = rects[rects.length - 1];
      if (last && Math.abs(last[1] - it.y1) < 2 && Math.abs(last[3] - it.y2) < 2 && x1 - last[2] < 4 && x1 >= last[0]) last[2] = Math.max(last[2], x2);
      else rects.push([x1, it.y1, x2, it.y2]);
    }
    return rects.length ? { rects, text: text.join(" ").replace(/\s+/g, " ").replace(/- /g, "").trim() } : null;
  }

  async find(q) {
    const want = q.toLowerCase().trim();
    if (!want) return [];
    const out = [];
    for (const p of this.pages) {
      const items = await this.textItems(p);
      const full = items.map(i => i.str).join(" ");
      const low = full.toLowerCase();
      let k = low.indexOf(want);
      while (k >= 0 && out.length < 200) {
        out.push({ page: p.n, snippet: full.slice(Math.max(0, k - 60), k + want.length + 80), at: k, len: want.length });
        k = low.indexOf(want, k + want.length);
      }
    }
    return out;
  }
  async flash(page, at, len) {
    const p = this.pages[page - 1];
    if (!p) return;
    const items = await this.textItems(p);
    let pos = 0;
    const hits = [];
    for (const it of items) {
      const end = pos + it.str.length;
      if (end > at && pos < at + len) hits.push(it);
      pos = end + 1;
    }
    if (!hits.length) return this.goTo(page, 0);
    const r = this.rectToView(p, [hits[0].x1, hits[0].y1, hits[0].x2, hits[0].y2]);
    this.goTo(page, Math.max(0, (r.y - 80) / p.vp.height));
    for (const it of hits) {
      const v = this.rectToView(p, [it.x1, it.y1, it.x2, it.y2]);
      const el = document.createElementNS(SVG, "rect");
      Object.entries({ x: v.x - 2, y: v.y - 2, width: v.w + 4, height: v.h + 4, class: "find-flash" }).forEach(([k, val]) => el.setAttribute(k, val));
      p.svg.appendChild(el);
      setTimeout(() => el.remove(), 2500);
    }
  }

  // ------------------------------------------------------------------ pointer input on a page
  _bind(p) {
    const el = p.el;
    let mode = null, start = null, live = null, pts = [];
    const accept = e => {
      if (e.pointerType === "pen") { if (!this.pencilSeen) { this.pencilSeen = true; this.setTool(this.tool); } return true; }
      if (e.pointerType === "touch" && this.pencilSeen) return false;  // with a Pencil, fingers scroll
      return true;
    };
    el.addEventListener("pointerdown", e => {
      if (this.tool === "hand") return;
      if (e.button > 0 || !accept(e)) return;
      e.preventDefault();
      try { el.setPointerCapture(e.pointerId); } catch (err) { /* keep drawing without capture */ }
      const pt = this.toPdf(p, e.clientX, e.clientY);
      mode = this.tool; start = pt; pts = [pt];
      if (mode === "highlight") {
        live = document.createElementNS(SVG, "g"); live.classList.add("live"); p.svg.appendChild(live);
        this.textItems(p);
      } else if (mode === "pen") {
        live = document.createElementNS(SVG, "polyline");
        Object.entries({ fill: "none", stroke: this.penColor, "stroke-width": this.penWidth * this.scale, "stroke-linecap": "round", "stroke-linejoin": "round" }).forEach(([k, v]) => live.setAttribute(k, v));
        p.svg.appendChild(live);
      } else if (mode === "eraser") {
        this._eraseAt(p, pt);
      }
    });
    el.addEventListener("pointermove", async e => {
      if (!mode) return;
      const co = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
      const evs = co.length ? co : [e];
      if (mode === "pen") {
        for (const ev of evs) {
          const pt = this.toPdf(p, ev.clientX, ev.clientY);
          const last = pts[pts.length - 1];
          if (Math.hypot(pt[0] - last[0], pt[1] - last[1]) > 0.4 / this.zoom) pts.push(pt);
        }
        live.setAttribute("points", pts.map(([x, y]) => this.toView(p, x, y).join(",")).join(" "));
      } else if (mode === "highlight") {
        const pt = this.toPdf(p, e.clientX, e.clientY);
        pts = [start, pt];
        const items = await this.textItems(p);
        const sel = items.length ? this._selection(items, start, pt) : { rects: [[Math.min(start[0], pt[0]), Math.min(start[1], pt[1]), Math.max(start[0], pt[0]), Math.max(start[1], pt[1])]] };
        if (!live) return;
        live.innerHTML = "";
        for (const r of (sel && sel.rects) || []) {
          const v = this.rectToView(p, r);
          const re = document.createElementNS(SVG, "rect");
          Object.entries({ x: v.x, y: v.y, width: v.w, height: v.h, fill: this.color, "fill-opacity": 0.4 }).forEach(([k, val]) => re.setAttribute(k, val));
          live.appendChild(re);
        }
      } else if (mode === "eraser") {
        this._eraseAt(p, this.toPdf(p, e.clientX, e.clientY));
      }
    });
    const finish = async e => {
      if (!mode) return;
      const m = mode; mode = null;
      if (live) { live.remove(); live = null; }
      const end = this.toPdf(p, e.clientX, e.clientY);
      if (m === "pen" && pts.length) {
        this.add({ id: newId(), type: "ink", page: p.n, color: this.penColor, width: this.penWidth, paths: [pts.map(([x, y]) => [+x.toFixed(2), +y.toFixed(2)])], created: new Date().toISOString() });
      } else if (m === "highlight") {
        const items = await this.textItems(p);
        let sel = items.length ? this._selection(items, start, end) : null;
        if (!sel && Math.abs(end[0] - start[0]) > 4 && Math.abs(end[1] - start[1]) > 4) {  // no text (a scan): mark the area
          sel = { rects: [[Math.min(start[0], end[0]), Math.min(start[1], end[1]), Math.max(start[0], end[0]), Math.max(start[1], end[1])]], text: "" };
        }
        if (sel && sel.rects.length) this.add({ id: newId(), type: "highlight", page: p.n, color: this.color, opacity: 0.4, rects: sel.rects.map(r => r.map(v => +v.toFixed(2))), excerpt: sel.text || "", comment: "", created: new Date().toISOString() });
      } else if (m === "note") {
        if (this.hooks.onNote) this.hooks.onNote(p.n, [+(end[0] - 10).toFixed(2), +(end[1] + 10).toFixed(2)]);
      }
    };
    el.addEventListener("pointerup", finish);
    el.addEventListener("pointercancel", () => { mode = null; if (live) { live.remove(); live = null; } });
    // tap on a mark (in the reading tool) to comment on it, recolour or delete it
    el.addEventListener("click", e => {
      if (this.tool !== "hand") return;
      const g = e.target.closest && e.target.closest("g.mark");
      if (!g) return;
      const a = this.annots.find(x => x.id === g.dataset.id);
      if (a && this.hooks.onSelect) this.hooks.onSelect(a, e.clientX, e.clientY);
    });
  }
  _eraseAt(p, [x, y]) {
    const tol = 6 / this.scale;
    const hit = this.annots.find(a => {
      if (a.page !== p.n) return false;
      if (a.type === "highlight") return a.rects.some(r => x >= r[0] - tol && x <= r[2] + tol && y >= r[1] - tol && y <= r[3] + tol);
      if (a.type === "note") return x >= a.point[0] - tol && x <= a.point[0] + 20 + tol && y <= a.point[1] + tol && y >= a.point[1] - 20 - tol;
      return a.paths.some(path => path.some((pt, i) => {
        const q = path[i + 1] || pt;
        const dx = q[0] - pt[0], dy = q[1] - pt[1], L = dx * dx + dy * dy || 1;
        const t = Math.max(0, Math.min(1, ((x - pt[0]) * dx + (y - pt[1]) * dy) / L));
        return Math.hypot(x - (pt[0] + t * dx), y - (pt[1] + t * dy)) < tol + (a.width || 2);
      }));
    });
    if (hit) this.remove(hit.id);
  }
}
