# Audiobook Player

A lightweight, web-based audiobook and music player designed for simplicity and accessibility—ideal for elderly users or dedicated kiosk/tablet setups controlled via physical buttons and an RFID card reader.

The player runs completely in the browser, remembers playback positions per album using `localStorage`, supports offline mirroring via a local manifest, and automatically detects updates from the server.

## Features

- **RFID & Card-Switch Controlled:** Place a physical card in the slot to load an album (controlled via an NC microswitch mapped to `F4` and a USB HID RFID reader). Removing the card stops playback and resets the screen.
- **No Unwanted Autoplay:** Loading a new card always starts paused (stop state) so the listener is never startled. Playback resumes 5 seconds earlier on the first resume after a pause/switch.
- **High-Contrast, Accessible UI:** Large typography with a persistent left-hand Table of Contents (30% width) and a clean playback view on the right (70% width).
- **Chapter & Section Header Support:** Supports multi-track folders as well as single large audio files with `.json` chapter timestamps. Files that have a companion `.json` file automatically become non-selectable section headers.
- **Logarithmic Volume Control & Boost:** Uses the Web Audio API (`GainNode`) with an exponential volume curve up to 200% gain (`MAX_GAIN = 2.0`), making quiet recordings easy to hear.
- **Smart Accelerating Seek:** Time-based forward/rewind seeking that starts smoothly at 1-second steps and accelerates linearly, snapping to 5-second intervals at higher speeds.
- **Auto-Sync & Reload:** Polls `sync.php` (or local `manifest.json` when running on `localhost`) every 5 seconds. When `index.html`, `style.css`, or `app.js` changes on the server, the player reloads seamlessly while preserving the current album, position, volume, and play/pause state.

## Project Structure

```text
audiobook/
├── .htaccess          # Disables directory listing, sets CORS and no-cache headers
├── .gitignore         # Excludes large media files from Git while keeping media/.gitkeep
├── app.js             # Player logic, Web Audio boost, keyboard/RFID handling, seeking
├── config.yaml        # Main settings (media directory, fallback text, keybindings, formats)
├── index.html         # Main layout (chapter sidebar, player display, audio element)
├── library.csv        # Semicolon-separated mapping of RFID tag IDs to media folder names
├── style.css          # High-contrast, kiosk-friendly styling
├── sync.php           # Backend scanner that reads config, CSV, and media folders into JSON
└── media/
    └── .gitkeep       # Keeps the media folder in Git; actual audio files live on the server
```

## Configuration

### `config.yaml`
Controls core behavior, default fallback text, media format priority, and keyboard mappings:
- `media_dir`: Folder containing audiobook/music subfolders (e.g., `media`).
- `fallback_title`: Text displayed when no card is inserted (default: `Aseta kortti lokeroon`).
- `keys`: Keyboard/button mappings for physical controls (`play`, `stop`, `rewind`, `fast_forward`, `volume_up`, `volume_down`, `prev_chapter`, `next_chapter`, `card_switch`).
- `media_priority`: Preferred file extension order when multiple files share the same base name (`mp3`, `m4b`, `m4a`, `ogg`, `flac`, `wav`, `mp4`, `webm`, `mkv`).

### `library.csv`
Maps numeric RFID tag IDs to folder names inside `media/`. Uses semicolons (`;`) as delimiters with a header row:

```csv
RFID;folder_name
9283578;Free_music
```

Folder names are case-sensitive on Linux servers (e.g., Hostinger). Underscores (`_`) are automatically formatted as spaces in the UI.

## Default Controls

| Action | Default Key | Behavior |
| :--- | :--- | :--- |
| **Play** | `PageUp` | Starts/resumes playback |
| **Stop / Pause** | `ArrowUp` | Pauses playback and saves position |
| **Rewind** | `Home` | Hold to rewind (accelerating, 1 s → 5 s snap) |
| **Fast Forward** | `+` | Hold to fast forward (accelerating, 1 s → 5 s snap) |
| **Volume Up** | `ArrowRight` | Increases volume by 5% step |
| **Volume Down** | `PageDown` | Decreases volume by 5% step |
| **Previous Chapter** | `ArrowLeft` | Jumps to previous selectable track/chapter |
| **Next Chapter** | `End` | Jumps to next selectable track/chapter |
| **Card Switch (NC)** | `F4` | Held down = slot empty (stops & clears); released = loads last RFID after 2 s |

## Adding Media & Chapters

1. Create a subfolder inside `media/` (e.g., `media/My_Audiobook/`).
2. Add your audio files. They are sorted naturally by title.
3. Add a matching entry in `library.csv` linking the RFID tag to the folder name.
4. *(Optional)* To add sub-chapters and metadata to an audio file, create a `.json` file with the exact same base name in the same folder:

```json
{
  "title": "Kalevala Runot 1–23",
  "author": "Elias Lönnrot",
  "year": "1849",
  "artist": "Narrator Name",
  "chapters": [
    { "title": "1. runo", "time": 0 },
    { "title": "2. runo", "time": 412 }
  ]
}
```

When a `.json` file with chapters is present, the parent audio file is displayed as a non-selectable section header in the sidebar, and navigation jumps directly between the sub-chapters.

## Deployment Notes

- Upload all repository files (excluding actual audio files) to your PHP-enabled web host (e.g., Hostinger).
- Upload your audiobook folders directly into the `media/` directory on the server.
- Because `.gitignore` excludes `media/*` (except `.gitkeep`), large audio files stay safely out of version control.
- For offline kiosk/tablet setups, the frontend automatically switches to reading `./manifest.json` when served from `localhost` or `127.0.0.1`.
