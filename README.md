# Anki Embed Revamped

> Forked from and built on the original **[Anki Embed](https://github.com/devsdocs/anki_embed)** by **devsdocs**.

Review Anki flashcards inside Obsidian notes or a full workspace tab, link cards to notes, and sync offline markdown/cached decks via [AnkiConnect](https://git.sr.ht/~foosoft/anki-connect).

## What's Changed from Original Anki Embed

- **Cached Decks (Offline & Markdown):** Added `src/cached/` supporting both JSON snapshots of external Anki decks (`_data/anki-quiz/`) and Obsidian-native markdown decks (`Quiz/Decks/`, `#quiz` notes, or a configured **Cached deck folder**) with zero duplicate JSON copies.
- **Two-Way Cached Sync + Auto-Sync:** Added `Sync cached deck with Anki` (creates missing `"Obsidian Quiz"` notes in Anki, pushes offline FSRS progress, pulls Anki-side reviews back) plus `src/auto-sync.ts` for interval/on-open AnkiWeb syncing.
- **Obsidian-Native Inline Embed UI:** Redesigned inline ```` ```anki ```` note embeds with a compact header/footer, constant `300px` card height (keeping original Anki card CSS), a floating `↓` scroll indicator, and a direct **Open in Anki Browser** (`search`) header button.
- **Streamlined Mirror vs Independent Mode:** Replaced multi-button deck-conflict prompts with a 2-choice **Mirror Anki** vs **Independent** flow, and auto-starts when Anki and Obsidian already have the same deck open.
- **Card-to-Note Linking:** Link Anki cards directly to Obsidian notes via `linked-cards` frontmatter, `obsidian://anki-card?cardId=...` backlinks, or `anki-tags` (with hierarchical subtag matching), backed by a shared `findLinkedNotesForCard()` service in `src/link-service.ts`.

## Images:
<img width="3414" height="2164" alt="image" src="https://github.com/user-attachments/assets/a4b0ae13-6fc0-4407-9e4a-7cfae6236e44" />

<img width="3420" height="2146" alt="image" src="https://github.com/user-attachments/assets/b0fc0785-3191-4034-8323-303fea086bd6" />

<img width="3420" height="2088" alt="image" src="https://github.com/user-attachments/assets/0af0125f-fb78-432d-beb1-6ca6488dcf14" />




## Quick Start (60 seconds)

1. Open **Anki** desktop with **AnkiConnect** installed (add-on code `2055492159`).
2. Enable **Anki Embed** in Obsidian → Settings → Community plugins.
3. Either:
   - Click the **Anki Embed** ribbon icon (or run **`Open Anki review in full view`**), **or**
   - Paste an embed block into any note:
     ````markdown
     ```anki
     deck: Medical::Pharmacology
     ```
     ````

## Review Modes (At a Glance)

| Mode | What it does | Needs Anki open? | Changes Anki schedule? |
| --- | --- | --- | --- |
| **Mirror** (`live: true`) | Mirrors Anki desktop's active screen in real time | Yes | Yes |
| **Independent** (`learning: true`) | Reviews the chosen deck directly in Obsidian via AnkiConnect | Yes | Yes |
| **Browse** (`learning: false`) | Linear preview of cards | Yes | No |
| **Cached** | Reviews JSON snapshots or Obsidian markdown decks offline, then syncs | No (sync needs Anki) | On sync |

> [!TIP]
> If Anki has a different deck open when you start **Mirror** mode, pick **`Switch Anki to <deck>`** to mirror it or **`Review <deck> independently`** to leave Anki's window alone.

## Code Block Syntax

- **Specific deck:**
  ````markdown
  ```anki
  deck: Japanese::Kanji
  limit: 20
  filter: due
  randomize: true
  ```
  ````
- **Interactive deck picker:** `select: true` (or `deck: ?`)
- **Custom search query:** `query: deck:"Default" is:due tag:vocab`
- **Mirror Anki desktop:** `live: true`
- **Card timer:** `timer: true` and `timer_limit: 10`
- **Single card:** `card: 1721832603417`
- **Paste `anki://` URI:** pasting an `anki://` link auto-converts into an ```` ```anki ```` block.

## Cached Decks (Offline & Markdown)

Both types sync with **`Sync cached deck with Anki`**:

| Type | Where cards live | How to set up | How sync works |
| --- | --- | --- | --- |
| **External Anki Deck** | `_data/anki-quiz/decks/` (JSON snapshot) | Run **`Cache Anki deck for offline use`** | Replays offline reviews to Anki without overwriting newer Anki reviews |
| **Markdown Deck** | `Quiz/Decks/`, `#quiz` notes, or **Cached deck folder** | Write `> [!question]- Question` callouts or `## Take-Home Answers` tables | Creates deck + `"Obsidian Quiz"` notes in Anki, pushes FSRS reviews, and pulls Anki reviews back |

Markdown decks are never duplicated into JSON.

## Note Linking & Exporting

- **Automatic links:** click **🔗** on any card to open notes linked via `linked-cards` frontmatter, `obsidian://anki-card?cardId=...` backlinks, or `anki-tags` (hierarchical tags like `AK_Step1_v12::Pathoma` match all subtags).
- **Export card to note:** press **`C`** to create a new note from a card, or **`A`** to append it to your daily/custom note.

## Keyboard Shortcuts

| Key | Action |
| --- | --- |
| `Space` / `Enter` | Reveal answer, or rate **Good** |
| `1` `2` `3` `4` | **Again** / **Hard** / **Good** / **Easy** |
| `J` `K` `L` `;` | Reveal + rate **Again** / **Hard** / **Good** / **Easy** |
| `Z` / `U` | Undo last rating |
| `F` / `S` / `B` | Flag / Suspend / Bury |
| `C` / `A` | Create note / Append to note |
| `F11` / `Esc` | Toggle / Exit fullscreen (`R` refreshes) |

## Key Commands

- **Review & Embed:** `Open Anki review in full view`, `Open Anki deck in full view`, `Insert Anki deck embed`, `Insert interactive Anki deck picker`, `Toggle Anki fullscreen review mode`
- **Sync & Cache:** `Sync Anki with AnkiWeb`, `Cache Anki deck for offline use`, `Sync cached deck with Anki`, `Clear cached Anki decks`, `Test AnkiConnect connection`
- **Notes & Tags:** `Link Anki tag to current note`, `Insert Anki tag into editor`, `Manage linked Anki cards for active note`, `Import Anki notes from CSV/TSV`
- **Controls:** `Customize Anki remote and controller buttons` (supports gamepads / 8BitDo / Anki Remote)

## Prerequisites & Mobile

1. Obsidian **1.13.0+**
2. [Anki](https://apps.ankiweb.net/) + **AnkiConnect** (`2055492159`)
3. For Obsidian Mobile or headless use, point **AnkiConnect URL** to [anki-docker-server](https://github.com/devsdocs/anki-docker-server).

## Known Limitation: Review Time Stats

Official AnkiConnect logs review time as `0s`. Install the **[Custom AnkiConnect Fork](https://github.com/devsdocs/anki-connect/releases)** and enable **Use custom AnkiConnect** in settings for accurate time tracking.

## License

MIT
