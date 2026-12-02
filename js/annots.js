// Annotations are kept on the iPad as simple records, in PDF coordinates (points, origin at the
// bottom left of the page), and written into the PDF as standard PDF annotations when sent
// back, so RefME's preview, Adobe and any PDF reader show them:
//   {id, type: "highlight", page, color, opacity, rects: [[x1,y1,x2,y2], ...], excerpt, comment}
//   {id, type: "ink",       page, color, opacity, width, paths: [[[x,y], ...], ...], comment}
//   {id, type: "note",      page, color, point: [x,y], comment}
// Each written annotation is named "refme-ipad-<id>" (/NM), so a PDF that comes back from the
// PC can be turned back into editable records, and re-saving never duplicates them.
export const PREFIX = "refme-ipad-";
export const COLORS = { yellow: "#ffd400", green: "#7fdb6a", blue: "#6cb6ff", pink: "#ff7eb6", orange: "#ffa24a", red: "#e5484d", black: "#1f2937" };

export const newId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

const hexToRgb = hex => {
  const h = hex.replace("#", "");
  return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255);
};
const rgbToHex = arr => "#" + (arr || [1, 0.83, 0]).slice(0, 3).map(v => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, "0")).join("");
const f = n => (Math.round(n * 100) / 100).toString();

export function bbox(a) {
  if (a.type === "highlight") {
    const xs = a.rects.flatMap(r => [r[0], r[2]]), ys = a.rects.flatMap(r => [r[1], r[3]]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }
  if (a.type === "ink") {
    const pts = a.paths.flat();
    const w = (a.width || 2) / 2 + 1;
    return [Math.min(...pts.map(p => p[0])) - w, Math.min(...pts.map(p => p[1])) - w,
            Math.max(...pts.map(p => p[0])) + w, Math.max(...pts.map(p => p[1])) + w];
  }
  const [x, y] = a.point;
  return [x, y - 20, x + 20, y];
}

// ------------------------------------------------------------------ writing into a PDF
/** The PDF bytes with these annotations written in (any earlier RefME Reader ones are replaced). */
export async function bake(pdfBytes, annots) {
  const L = window.PDFLib;
  const doc = await L.PDFDocument.load(pdfBytes, { ignoreEncryption: true, updateMetadata: false });
  stripOwn(doc);
  const pages = doc.getPages();
  for (const a of annots) {
    const page = pages[a.page - 1];
    if (!page) continue;
    try { addAnnot(doc, page, a); } catch (e) { console.warn("could not write annotation", a, e); }
  }
  // no object streams: keeps our annotation names findable when the PDF comes back
  return doc.save({ useObjectStreams: false, updateFieldAppearances: false });
}

function stripOwn(doc) {
  const L = window.PDFLib;
  for (const page of doc.getPages()) {
    const arr = page.node.Annots();
    if (!arr) continue;
    for (let i = arr.size() - 1; i >= 0; i--) {
      const ref = arr.get(i);
      const d = doc.context.lookup(ref);
      const nm = d && d.get && d.get(L.PDFName.of("NM"));
      const name = nm && nm.decodeText ? nm.decodeText() : "";
      if (name.startsWith(PREFIX)) {
        arr.remove(i);
        if (ref instanceof L.PDFRef) doc.context.delete(ref);
      }
    }
  }
}

function addAnnot(doc, page, a) {
  const L = window.PDFLib, ctx = doc.context;
  const [r, g, b] = hexToRgb(a.color || COLORS.yellow);
  const box = bbox(a);
  const now = new Date();
  const pdfDate = "D:" + now.toISOString().replace(/[-:T]/g, "").slice(0, 14) + "Z";
  let ap, extra = {};
  const opacity = a.type === "highlight" ? (a.opacity ?? 0.4) : (a.opacity ?? 1);
  const gs = ctx.register(ctx.obj({ Type: "ExtGState", CA: opacity, ca: opacity, BM: a.type === "highlight" ? "Multiply" : "Normal" }));
  const formDict = { Type: "XObject", Subtype: "Form", BBox: box, Resources: { ExtGState: { GS0: gs } } };
  if (a.type === "highlight") {
    const quads = [];
    let ops = `/GS0 gs ${f(r)} ${f(g)} ${f(b)} rg\n`;
    for (const [x1, y1, x2, y2] of a.rects) {
      quads.push(x1, y2, x2, y2, x1, y1, x2, y1);
      ops += `${f(x1)} ${f(y1)} ${f(x2 - x1)} ${f(y2 - y1)} re f\n`;
    }
    extra = { Subtype: "Highlight", QuadPoints: quads };
    ap = ctx.register(ctx.stream(ops, formDict));
  } else if (a.type === "ink") {
    let ops = `/GS0 gs ${f(r)} ${f(g)} ${f(b)} RG ${f(a.width || 2)} w 1 J 1 j\n`;
    for (const path of a.paths) {
      if (!path.length) continue;
      ops += `${f(path[0][0])} ${f(path[0][1])} m\n`;
      for (const [x, y] of path.slice(1)) ops += `${f(x)} ${f(y)} l\n`;
      if (path.length === 1) ops += `${f(path[0][0] + 0.1)} ${f(path[0][1])} l\n`;
      ops += "S\n";
    }
    extra = { Subtype: "Ink", InkList: a.paths.map(p => p.flat()), BS: { W: a.width || 2, S: "S" } };
    ap = ctx.register(ctx.stream(ops, formDict));
  } else {
    const [x, y] = a.point;
    const ops = `/GS0 gs ${f(r)} ${f(g)} ${f(b)} rg 0.35 0.35 0.35 RG 0.8 w\n` +
      `${f(x + 1)} ${f(y - 19)} 18 18 re B\n0 0 0 RG 1 w\n` +
      `${f(x + 5)} ${f(y - 6)} m ${f(x + 15)} ${f(y - 6)} l S\n${f(x + 5)} ${f(y - 10)} m ${f(x + 15)} ${f(y - 10)} l S\n${f(x + 5)} ${f(y - 14)} m ${f(x + 12)} ${f(y - 14)} l S\n`;
    extra = { Subtype: "Text", Name: "Comment", Open: false };
    ap = ctx.register(ctx.stream(ops, formDict));
  }
  const dict = ctx.obj({ Type: "Annot", ...extra, Rect: box, C: [r, g, b], CA: opacity, F: 4, AP: { N: ap }, P: page.ref });
  dict.set(L.PDFName.of("NM"), L.PDFString.of(PREFIX + a.id));
  dict.set(L.PDFName.of("T"), L.PDFHexString.fromText("RefME Reader"));
  dict.set(L.PDFName.of("M"), L.PDFString.of(pdfDate));
  const text = a.comment || (a.type === "highlight" ? a.excerpt || "" : "");
  if (text) dict.set(L.PDFName.of("Contents"), L.PDFHexString.fromText(text));
  page.node.addAnnot(ctx.register(dict));
}

// ------------------------------------------------------------------ reading back from a PDF
const hasMarker = async blob => {
  // quick check before parsing: our annotation names are stored as plain text
  const needle = new TextEncoder().encode(PREFIX);
  const step = 4 << 20;
  for (let pos = 0; pos < blob.size; pos += step - needle.length) {
    const chunk = new Uint8Array(await blob.slice(pos, pos + step).arrayBuffer());
    outer: for (let i = 0; i <= chunk.length - needle.length; i++) {
      for (let j = 0; j < needle.length; j++) if (chunk[i + j] !== needle[j]) continue outer;
      return true;
    }
  }
  return false;
};

/** If the PDF holds RefME Reader annotations, take them out and return {bytes, annots};
 *  otherwise null (the PDF is used as it is). */
export async function extractOwn(blob) {
  if (!(await hasMarker(blob))) return null;
  const L = window.PDFLib;
  const doc = await L.PDFDocument.load(await blob.arrayBuffer(), { ignoreEncryption: true, updateMetadata: false });
  const annots = [];
  const num = o => (o && o.asNumber ? o.asNumber() : o && o.numberValue !== undefined ? o.numberValue : Number(o));
  const nums = arr => (arr && arr.asArray ? arr.asArray().map(x => num(doc.context.lookup(x) || x)) : []);
  const text = o => (o && o.decodeText ? o.decodeText() : "");
  doc.getPages().forEach((page, pi) => {
    const arr = page.node.Annots();
    if (!arr) return;
    for (let i = arr.size() - 1; i >= 0; i--) {
      const ref = arr.get(i);
      const d = doc.context.lookup(ref);
      if (!d || !d.get) continue;
      const name = text(d.get(L.PDFName.of("NM")));
      if (!name.startsWith(PREFIX)) continue;
      const sub = d.get(L.PDFName.of("Subtype"));
      const kind = sub ? sub.asString().replace("/", "") : "";
      const color = rgbToHex(nums(doc.context.lookup(d.get(L.PDFName.of("C")))));
      const comment = text(d.get(L.PDFName.of("Contents")));
      const base = { id: name.slice(PREFIX.length), page: pi + 1, color, comment };
      const ca = d.get(L.PDFName.of("CA"));
      if (kind === "Highlight") {
        const q = nums(doc.context.lookup(d.get(L.PDFName.of("QuadPoints"))));
        const rects = [];
        for (let k = 0; k + 7 < q.length; k += 8) {
          const xs = [q[k], q[k + 2], q[k + 4], q[k + 6]], ys = [q[k + 1], q[k + 3], q[k + 5], q[k + 7]];
          rects.push([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
        }
        annots.push({ ...base, type: "highlight", rects, opacity: ca ? num(ca) : 0.4, excerpt: comment, comment: "" });
      } else if (kind === "Ink") {
        const ink = doc.context.lookup(d.get(L.PDFName.of("InkList")));
        const paths = (ink && ink.asArray ? ink.asArray() : []).map(p => {
          const v = nums(doc.context.lookup(p) || p), pts = [];
          for (let k = 0; k + 1 < v.length; k += 2) pts.push([v[k], v[k + 1]]);
          return pts;
        });
        const bs = doc.context.lookup(d.get(L.PDFName.of("BS")));
        const w = bs && bs.get ? num(bs.get(L.PDFName.of("W"))) : 2;
        annots.push({ ...base, type: "ink", paths, width: w || 2, opacity: ca ? num(ca) : 1 });
      } else if (kind === "Text") {
        const rect = nums(doc.context.lookup(d.get(L.PDFName.of("Rect"))));
        annots.push({ ...base, type: "note", point: [rect[0], rect[3]] });
      }
      arr.remove(i);
      if (ref instanceof L.PDFRef) doc.context.delete(ref);
    }
  });
  annots.reverse();
  const bytes = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });
  return { bytes, annots };
}
