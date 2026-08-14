# Book Manager (Obsidian plugin)

A personal reading tracker for Obsidian: a bookshelf view with cover-driven spine colors, a day/month/year reading-time dashboard, start/stop reading timers, and native detail pages for books / reading logs / time slices. Single-file plain JS, no build step, no external plugin dependencies (doesn't need Dataview).

This was built for my own vault, not designed from day one as a public plugin — see the caveats below before you rely on it.

## Install

Copy `main.js`, `manifest.json`, `styles.css` into `<your vault>/.obsidian/plugins/book-manager/`, then enable it in Obsidian's Community Plugins settings.

## Before you use it

- **`apiBaseUrl` / `appPassword` in settings** are for my own private novel-parsing backend (the "貼網址建書" / clip-from-URL command). They're blank by default in this repo — leave them blank, or delete that whole feature if you don't want it. Nothing else in the plugin depends on it; everything else (manual book entry, timers, bookshelf, stats) works with zero configuration.
- **Frontmatter field names are hardcoded in Traditional Chinese** (標題/作者/類型/平台/標籤/字數/簡介/封面/連結 for books, similar for reading logs and time slices). There's no field-mapping layer — if you want different field names or folder paths, you'll need to edit `main.js` directly (the folder paths are at least settings-configurable).
- **It assumes a specific folder layout** (`Bookshelf/Books`, `Bookshelf/Reading Logs`, `Bookshelf/Time Slices`, configurable in settings; cover cache under `Bookshelf/Cover Cache/V2`, not configurable).
- Not internationalized — all UI strings are Traditional Chinese.

## If you're getting an AI to help you set this up or extend it

- It's one big `main.js` (~5000 lines), organized with section comments (`// ---------- ... ----------`) rather than split into modules — point your AI at those instead of asking it to guess structure.
- Data model is plain frontmatter read via Obsidian's `metadataCache`, not Dataview — don't let it "helpfully" reintroduce a Dataview dependency.
- No test suite. Changes are validated with `node -c main.js` (syntax only) — actually verify behavior in a real vault before trusting anything.

## License / if you make this public

MIT — see [LICENSE](LICENSE). Do whatever you want with it. If you do turn this into a proper, polished public plugin, a mention of where it came from would genuinely make my day 🙂 — [@broodfish](https://github.com/broodfish).
