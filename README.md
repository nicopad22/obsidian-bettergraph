# BetterGraph

An Obsidian plugin for a cleaner, calmer **Global Graph View**.

## Features

1. **Graph-Only Folder Exclude List**
   - Exclude noisy folders (e.g., `Daily Notes`, `Templates`, `Archive`) directly per preset without touching Obsidian's global *Excluded files* setting.
   - Choose per folder between **Connections only** (keeps the notes visible as nodes, removes their edges) or **Nodes & connections** (hides them completely from the graph).
   - Search, Quick Switcher, and Backlinks remain completely unaffected.

2. **Silent Wikilinks (`[[Note|*]]` / `[[Note|*Alias]]`)**
   - Add the `*` modifier prefix inside a wikilink's alias (e.g., `[[Project Hub|*]]` or `[[Project Hub|*Back to Hub]]`) to hide its edge from Global Graph View.
   - Because it uses Obsidian's native wikilink syntax, silent links remain **100% clickable**, support **hover previews**, **autocomplete**, **automatic file rename updates**, and **still appear in Obsidian's Backlinks pane**.
   - In Reading View and Live Preview, the `*` prefix is hidden so `[[Project Hub|*]]` renders cleanly as `Project Hub` and `[[Project Hub|*Back to Hub]]` renders as `Back to Hub`.
   - Use the command **Toggle silent link under cursor** (or right-click a wikilink in the editor) to toggle `*` in one step.

3. **One-Click Preset Viewing Modes**
   - Save multiple Global Graph configurations (filters, color groups & colors, forces, display settings, folder exclusions, and silent-link visibility).
   - Switch between presets in **one click** from the floating overlay bar at the top-left of Global Graph View, via the Command Palette (`Switch Global Graph preset...` / `Cycle to next Global Graph preset`), or with hotkeys (`Switch to Global Graph preset 1..5`).
   - Right-click any preset pill to update it from your current graph, edit its excluded folders, rename, duplicate, or delete it.

4. **Focus Mode (Current Note's Group Only)**
   - Toggle **Focus** on the Global Graph overlay bar (or via command) to show only the **Color Group** containing your current/last active Markdown note.
   - Includes a **Pin** button to lock the currently focused group while you browse notes in other groups.
   - If the active note does not match any color group, BetterGraph automatically falls back to showing the full graph.

5. **Isolated Folders (separate clusters)**
   - Per preset, pick folders to **Isolate** (overlay bar button, preset row in settings, or the command *Manage isolated folders for active preset*). Each isolated folder becomes its own cluster; every non-isolated note stays in one shared, normally-behaving cluster.
   - Links that cross a cluster boundary pull nothing. By default they're also hidden, so you get separate graphs; turn on *Show links between isolated clusters* to keep drawing them anyway.
   - A cluster-level repulsion keeps clusters apart. It only kicks in when two cluster outlines (plus *Cluster spacing*) overlap, and it moves whole clusters without changing their shape. The native forces still decide the layout inside each cluster, and the center force keeps the clusters together on screen.
   - Colors, exclusions, silent links, and Focus Mode keep working as before. To add the extra force, BetterGraph runs Obsidian's own graph simulation (`sim.js`) inside a small wrapper worker. It only does this once a preset isolates something, and when the plugin unloads it switches back to a native worker.

## Development & Building

```bash
npm install
npm run typecheck
npm test
npm run build
```

## Installing Manually in a Vault

1. Run `npm run build` (generates `main.js`).
2. Copy `manifest.json`, `main.js`, and `styles.css` into:
   `<your-vault>/.obsidian/plugins/obsidian-bettergraph/`
3. Reload Obsidian and enable **BetterGraph** under **Settings → Community plugins**.
