// Saving a recorded run straight into src/data/recorded/ (admin only).
//
// Chrome and Edge let a page write into a folder the user picks (File System Access API). The first save
// asks for the folder; the choice is remembered in this browser (IndexedDB), so later saves write the run
// file and rebuild index.json with no further steps. Other browsers fall back to a normal download, and
// `npm start` (or the Pages deploy) rebuilds index.json from whatever is in the folder.
import { buildIndex, indexJson, memberOfFile } from "./recorded.js";

const DB = "kp-run-store",
  KEY = "recorded-dir";
export const canWriteFolder = () =>
  typeof window !== "undefined" && "showDirectoryPicker" in window;

function idb(mode, fn) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore("h");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction("h", mode),
        req = fn(tx.objectStore("h"));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
    };
  });
}
const getDir = () => idb("readonly", (s) => s.get(KEY)).catch(() => null);
const putDir = (h) => idb("readwrite", (s) => s.put(h, KEY)).catch(() => {});
export const forgetFolder = () => idb("readwrite", (s) => s.delete(KEY)).catch(() => {});

// A folder counts as the recorded-runs folder if it is named "recorded" and holds the README or index.
async function looksRight(dir) {
  if (dir.name !== "recorded") return false;
  for (const f of ["README.md", "index.json"]) {
    try {
      await dir.getFileHandle(f);
      return true;
    } catch {
      /* try the next one */
    }
  }
  return false;
}

async function folder() {
  let dir = await getDir();
  if (dir && (await dir.queryPermission({ mode: "readwrite" })) !== "granted") {
    if ((await dir.requestPermission({ mode: "readwrite" })) !== "granted") dir = null;
  }
  if (!dir) {
    dir = await window.showDirectoryPicker({ id: "kp-recorded", mode: "readwrite" });
    if (!(await looksRight(dir)))
      throw new Error(
        "That is not the recorded-runs folder. Choose src/data/recorded in the project.",
      );
    await putDir(dir);
  }
  return dir;
}

async function write(dir, name, text) {
  const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
  await w.write(text);
  await w.close();
}

// Writes `file` and rebuilds index.json from every run file in the folder.
// Returns { ok, file, replaced, problems } or { ok: false, cancelled | error }.
// confirmReplace(file): asked before an existing file is overwritten; false cancels the save.
export async function saveToFolder(file, json, confirmReplace) {
  let dir;
  try {
    dir = await folder();
  } catch (e) {
    if (e?.name === "AbortError") return { ok: false, cancelled: true };
    return { ok: false, error: e.message || "The folder could not be opened." };
  }
  try {
    let replaced = false;
    try {
      await dir.getFileHandle(file);
      replaced = true;
    } catch {
      /* new file */
    }
    if (replaced && confirmReplace && !(await confirmReplace(file)))
      return { ok: false, cancelled: true };
    await write(dir, file, json);
    const entries = [],
      problems = [];
    for await (const [name, h] of dir.entries()) {
      if (h.kind !== "file" || !memberOfFile(name)) continue;
      try {
        entries.push({ file: name, raw: JSON.parse(await (await h.getFile()).text()) });
      } catch {
        problems.push(`${name}: not valid JSON.`);
      }
    }
    const r = buildIndex(entries.sort((a, b) => a.file.localeCompare(b.file)));
    await write(dir, "index.json", indexJson(r.index));
    return { ok: true, file, replaced, problems: [...problems, ...r.problems] };
  } catch (e) {
    if (e?.name === "NotAllowedError") await forgetFolder();
    return { ok: false, error: "Could not write to the folder: " + (e.message || e.name) };
  }
}
