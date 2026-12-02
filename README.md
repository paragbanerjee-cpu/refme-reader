# RefME Reader (iPad)

Read and annotate the papers of your RefME libraries on an iPad, offline (on a plane, abroad).
It is a web app: it is installed from Safari onto the Home Screen and then runs like an app.
Your papers are stored on the iPad only; this site holds nothing but the app's code.

## How it works
1. **PC → iPad.** In RefME on the PC: **File → Send to iPad…**, tick libraries, **Make travel packs**.
   Each library gets one `Name.refmepack` file in a **RefME iPad** folder next to the library's
   `.refme` file (so it is in the same Dropbox or OneDrive folder).
2. **On the iPad.** Open RefME Reader → **+ Add travel pack** → in the Files picker open Dropbox or
   OneDrive → the library's **RefME iPad** folder → the `.refmepack` file. All references, notes,
   Saved Claude Notes and PDFs are copied onto the iPad.
3. **Read and annotate.** Outline (abstract, sections, figures, tables) · Info · Notes · Marks · Find.
   Highlighter (snaps to text), pen for Apple Pencil, sticky notes, eraser, undo. Reading status
   (To read / Reading / Read) and the last page are remembered.
4. **iPad → PC.** **Send back** → **Save…** → *Save to Files* → the library's **RefME iPad** folder.
   RefME on the PC takes the `.refmereturn` file in by itself: annotated PDFs replace the library's
   copies (the old copy goes to the library's `trash` folder) and notes are added to each reference's
   notes. If a PDF was changed on the PC meanwhile, the iPad copy is added as a supplementary file.
5. Make a new pack whenever you want the iPad brought up to date; adding it keeps your iPad work, and
   annotations that went to the PC come back editable.

Annotations are written into the PDFs as standard PDF annotations (Highlight, Ink, Text), named
`refme-ipad-…`, so RefME's preview, Adobe Acrobat and other readers show them.

## Putting it online (GitHub Pages, free)
Safari only installs web apps from an `https` address. GitHub Pages provides one.

**With GitHub Desktop (easiest; later updates are one click):**
1. Install **GitHub Desktop** from https://desktop.github.com and sign in with your GitHub account.
2. **File → Add local repository…** → choose this `ipad-app` folder → it offers to
   **create a repository** here → *Create repository* (name: `refme-reader`).
3. **Publish repository** → untick *Keep this code private* (GitHub Pages is free for public
   repositories; only the app's code is in it) → *Publish*.
4. On github.com open the repository → **Settings → Pages** → *Source: Deploy from a branch*,
   *Branch: main*, folder */ (root)* → **Save**. After a minute the address appears:
   `https://<your-user-name>.github.io/refme-reader/`.

**Updating later:** after the app files change, open GitHub Desktop → *Commit to main* → *Push origin*.
(Change `VERSION` in `sw.js` so iPads pick the new version up; the app then shows "Update now".)

**Without GitHub Desktop:** create the repository on github.com, then *Add file → Upload files* and
drag the files in. The website takes at most 100 files per upload, so upload everything except
`vendor/pdfjs/cmaps` first, then the `cmaps` files in two halves (keep the folder names).

## On the iPad
1. Open the address in **Safari**.
2. Tap **Share → Add to Home Screen**, then open **RefME Reader** from the Home Screen. Used this way,
   iPadOS keeps its papers permanently and it opens without internet.

## Files
`index.html`, `app.css`, `js/` (app.js: screens; viewer.js: PDF pages and tools; annots.js: writing
annotations into PDFs; zip.js: travel packs and return files; db.js: storage on the iPad),
`sw.js` (offline), `manifest.webmanifest`, `icons/`, `vendor/` (Mozilla pdf.js 4.10.38,
Apache-2.0; pdf-lib 1.17.1, MIT; licences included).

MIT License, like RefME.
