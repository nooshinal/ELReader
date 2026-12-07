# ElevenReader Bridge for Obsidian

Connects Obsidian Desktop directly to your **ElevenReader Ultra** account (`elevenreader.io`) inside an Obsidian sidebar/pane, with live word and line highlighting in your active note, playback controls, voice and speed customization, and full-note, selection, or from-cursor reading.

## Installation (No Build Step Required)

1. Unzip `elevenreader-obsidian-bridge.zip`.
2. Copy the `elevenreader-obsidian-bridge` folder (containing `manifest.json`, `main.js`, and `styles.css`) into your vault's plugins directory:
   ```
   <YourVault>/.obsidian/plugins/elevenreader-obsidian-bridge/
   ```
3. In Obsidian, go to **Settings → Community plugins** and reload plugins (or restart Obsidian).
4. Enable **ElevenReader Bridge**.
5. Click the **headphones** ribbon icon (or run `ElevenReader: Open ElevenReader Panel` from the Command Palette) and sign in to your **ElevenReader Ultra** account once. Your login session is saved persistently in `persist:elevenreader`.

## Features

- **Persistent ElevenReader Ultra Session:** Embeds `elevenreader.io` inside an Electron `<webview>` with `partition="persist:elevenreader"` so your Ultra subscription stays signed in.
- **Live Note Highlighting (KaTeX/MathJax & RTL Safe):**
  - Uses native CodeMirror 6 decorations (`Decoration.line` + `Decoration.mark`) in **Live Preview** and **Source Mode** without mutating DOM nodes—so LaTeX/KaTeX equations, tables, callouts, and Persian/Arabic RTL text never break.
  - Supports **Reading View** with non-destructive block highlighting.
  - Supports **Word + Line**, **Line Only**, or **Off** highlight modes, plus customizable colors and **Auto-Scroll**.
- **Playback Controls UI:** Play/Pause, Stop, -10s / +10s seek, Previous/Next Paragraph, Speed slider (`0.5x`–`3.0x`), and Voice selector in the panel and optional Obsidian status bar.
- **Read Scope Options:**
  - **Full Note:** Cleans Markdown (configurable frontmatter/code-block stripping) and sends/copies the note to ElevenReader.
  - **Selection Only:** Reads only the currently highlighted text and constrains live highlighting to that exact selection range.
  - **From Cursor:** Sends text starting from your cursor position to the end of the note—or use **Jump to Cursor** if the note is already open in ElevenReader to jump straight to that word.
- **Editor Right-Click Menu & Command Palette:** Right-click anywhere in a note to read selection, read from cursor, or jump ElevenReader to the clicked word.

## Typical Workflow

1. Open your note in Obsidian and open the **ElevenReader Bridge** pane on the right.
2. Click **Full Note**, **Selection**, or **From Cursor** in the ElevenReader Bridge panel.
   - The plugin cleans the text, copies it to your clipboard, and attempts to open ElevenReader's text-import/paste flow automatically.
   - If ElevenReader's UI changes and does not auto-paste, simply press `Ctrl+V` / `Cmd+V` into ElevenReader's text box and press **Play**.
3. As ElevenReader reads, Obsidian highlights the active line and word in real time and scrolls smoothly with the narration.
4. Use **Play/Pause**, **Stop**, **Speed**, **Voice**, or **Jump to Cursor** directly from Obsidian at any time.

## Troubleshooting

- **Highlighting doesn't start after opening a cached item in ElevenReader:** Click **Re-inject** (`↻ Bridge`) in the panel header or reload the ElevenReader view so the stream & DOM observer hooks attach before playback starts.
- **Voice dropdown is empty:** Click **Refresh Voices** (`⟳`) after opening a document in ElevenReader, or add your favorite ElevenReader voice names in **Settings → ElevenReader Bridge → Favorite Voices**.
- **Desktop only:** Because this plugin uses Electron's `<webview>` to host `elevenreader.io`, it is supported on Obsidian Desktop (Windows, macOS, Linux) only.
