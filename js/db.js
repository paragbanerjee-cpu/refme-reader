// Everything RefME Reader keeps lives in IndexedDB on the iPad, so it all works offline.
//   libraries  {id, name, path, packCreated, importedAt, folders, paperIds, style, size}
//   papers     key "lib:pid" -> {lib, ...details from RefME, structure, pdf:{size, sha1}}
//   pdfs       key "lib:pid" -> {blob, sha1}
//   work       key "lib:pid" -> {annots:[], notes:[], dirty, reading:{status, page, y, opened}, sentSha1}
const DB_NAME = "refme-reader", DB_VERSION = 1;
let dbp = null;

export function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, DB_VERSION);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains("libraries")) db.createObjectStore("libraries", { keyPath: "id" });
      if (!db.objectStoreNames.contains("papers")) db.createObjectStore("papers").createIndex("lib", "lib");
      if (!db.objectStoreNames.contains("pdfs")) db.createObjectStore("pdfs");
      if (!db.objectStoreNames.contains("work")) db.createObjectStore("work");
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return dbp;
}

const done = tx => new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); });
const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export async function get(store, key) {
  const db = await open();
  return req(db.transaction(store).objectStore(store).get(key));
}
export async function put(store, value, key) {
  const db = await open();
  const tx = db.transaction(store, "readwrite");
  key === undefined ? tx.objectStore(store).put(value) : tx.objectStore(store).put(value, key);
  return done(tx);
}
export async function del(store, key) {
  const db = await open();
  const tx = db.transaction(store, "readwrite");
  tx.objectStore(store).delete(key);
  return done(tx);
}
export async function all(store) {
  const db = await open();
  return req(db.transaction(store).objectStore(store).getAll());
}
export async function papersOf(lib) {
  const db = await open();
  return req(db.transaction("papers").objectStore("papers").index("lib").getAll(lib));
}
export async function workOf(lib) {
  // {pid: work} for one library
  const db = await open();
  const out = {};
  const range = IDBKeyRange.bound(lib + ":", lib + ":￿");
  return new Promise((res, rej) => {
    const c = db.transaction("work").objectStore("work").openCursor(range);
    c.onsuccess = () => {
      const cur = c.result;
      if (!cur) return res(out);
      out[cur.key.slice(lib.length + 1)] = cur.value;
      cur.continue();
    };
    c.onerror = () => rej(c.error);
  });
}
export async function removeLibrary(lib) {
  const db = await open();
  const range = IDBKeyRange.bound(lib + ":", lib + ":￿");
  const tx = db.transaction(["libraries", "papers", "pdfs", "work"], "readwrite");
  tx.objectStore("libraries").delete(lib);
  tx.objectStore("papers").delete(range);
  tx.objectStore("pdfs").delete(range);
  tx.objectStore("work").delete(range);
  return done(tx);
}

export const emptyWork = () => ({ annots: [], notes: [], dirty: false, reading: { status: "unread", page: 1, y: 0 }, sentSha1: "" });
export async function getWork(lib, pid) { return (await get("work", `${lib}:${pid}`)) || emptyWork(); }
export async function putWork(lib, pid, w) { w.updated = new Date().toISOString(); return put("work", w, `${lib}:${pid}`); }

export async function storageInfo() {
  try {
    const persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : false;
    const est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : {};
    return { persisted, usage: est.usage || 0, quota: est.quota || 0 };
  } catch (e) { return { persisted: false, usage: 0, quota: 0 }; }
}
export async function askPersist() {
  try { return navigator.storage && navigator.storage.persist ? await navigator.storage.persist() : false; }
  catch (e) { return false; }
}
