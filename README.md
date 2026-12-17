# AegisChat

Open-source Discord bot for real-time scam detection using hybrid analysis (heuristic rules + OpenRouter AI).

## Requirements

- [Node.js](https://nodejs.org) >= 22 installed (required by `better-sqlite3` and `sharp`)
- A Discord Bot Token with **Message Content Intent** enabled
- An [OpenRouter](https://openrouter.ai) account

## Installation

```bash
git clone https://github.com/Ruimmp/AegisChat.git
cd AegisChat
npm install
```

## Configuration

1. Copy `.env.example` to `.env`
2. Fill in your values:

```env
# Discord
DISCORD_BOT_TOKEN=your_discord_bot_token_here
GUILD_ID=your_guild_id_here
LOG_CHANNEL_ID=your_log_channel_id_here

# OpenRouter (AI)
OPENROUTER_API_KEY=your_openrouter_api_key_here
OPENROUTER_MODEL=openrouter/free

# Detection thresholds
CONFIDENCE_THRESHOLD=85
REVIEW_THRESHOLD=60
PHASH_THRESHOLD=8

# Logging
LOG_LEVEL=info

# Storage (optional, defaults to aegis.db in the project root)
DB_PATH=

# Learned scam image archive (optional, defaults to learned-images/ in the project root)
LEARNED_IMAGES_DIR=
```

## Discord Bot Setup

1. Go to [Discord Developer Portal](https://discord.com/developers/applications)
2. Create a new application, then go to the "Bot" tab
3. Create a bot and copy the token
4. Enable **Message Content Intent** under the Bot tab
5. Invite the bot to your server with the following permissions:
   - **View Channels**
   - **Read Message History**
   - **Send Messages**
   - **Embed Links**
   - **Manage Messages**

### Channels covered

The bot does not filter by channel type. Every channel that can carry messages inside the configured guild is monitored:

- regular text channels and announcement channels;
- the text chat built into voice and stage channels;
- threads, including forum posts (a forum post is a thread).

Coverage is therefore a matter of permissions, not configuration. For the bot to act in a given place it needs **View Channels**, **Read Message History** and **Manage Messages** there, either server-wide or through the channel and category overwrites. Two cases need attention:

- **Voice and stage channels**: the text chat follows the channel's own **View Channels** overwrite, so a voice channel hidden from the bot's role is not monitored.
- **Private threads**: Discord only delivers them to members of the thread or to apps with **Manage Threads** on the parent channel. Without one of the two, the bot never sees the messages.

## OpenRouter API Setup (Free)

1. Sign up at [openrouter.ai](https://openrouter.ai)
2. Go to Keys and generate an API key
3. Paste it into `.env` as `OPENROUTER_API_KEY`
4. Use `OPENROUTER_MODEL=openrouter/free` to automatically route to available free models that support the required features (text, image understanding, etc.). You can also use specific free models if preferred. See [OpenRouter Free Models](https://openrouter.ai/models?order=top_gpus&q=free) for options.

## How It Works

Text-only messages are never analyzed and never cost a token: the bot only looks at messages that include image attachments, since that is where this kind of scam actually lives.

- **Layer 0 - Image count gate**: messages with fewer than 2 image attachments are ignored outright, before any download or hash lookup happens. This kind of scam is almost always posted as a multi-image "proof" burst, so a single image never touches the local DB or the AI.
- **Layer 1 - Local DB check**: every image attachment (once 2+ are present) is checked against the local SQLite database, by exact SHA-256 hash and by perceptual hash (pHash) similarity. A match deletes the message instantly at zero AI cost. See [Local Scam Image Database](#local-scam-image-database).
- **Layer 2 - AI escalation**: unrecognized images reach OpenRouter for analysis.
- **Layer 3 - Action**:
  - Clear scams (high confidence + delete action): message is silently deleted.
  - Ambiguous scams (medium confidence): message is kept, but logged to the admin channel for manual review.

```mermaid
---
config:
  layout: dagre
  theme: neutral
  look: neo
---
flowchart LR
    A["User sends message"] --> B{"Is bot?"}
    B -- Yes --> Z["Ignore"]
    B -- No --> C{"Guild matches?"}
    C -- No --> Z
    C -- Yes --> D{"Has images?"}
    D -- No --> Z
    D -- Yes --> F{"2 or more images?"}
    F -- No --> Z
    F -- Yes --> H{"Check SQLite local DB"}
    H -- Exact SHA-256 match --> I["Delete message confidence=100"]
    H -- Similar pHash match --> I
    H -- Unknown --> K["Send image + text to OpenRouter AI"]
    K --> L{"AI response?"}
    L -- Rate limit 429 --> M["Add URL to pending queue"]
    M --> Z
    L -- Error --> N["Fallback heuristics only confidence=50"]
    L -- Success --> O{"Parse JSON"}
    O -- Invalid --> N
    O -- Valid --> P{"isScam = true?"}
    P -- No --> Z
    P -- Yes --> Q{"confidence >= 85?"}
    Q -- Yes --> R["Delete message"]
    Q -- No --> S{"confidence >= 60?"}
    S -- Yes --> T["Log to admin channel keep message"]
    S -- No --> Z
    R --> V["Save SHA-256 + pHash to SQLite"]
    V --> W["End"]
    T --> W
    I --> W
    N --> W
    Z --> W
```

## Running the Bot

Development (with auto-restart on file change):

```bash
npm run dev
```

Production:

```bash
npm run start
```

## Confidence Thresholds

- `CONFIDENCE_THRESHOLD` (default: 85): Messages above this confidence with delete action are deleted automatically.
- `REVIEW_THRESHOLD` (default: 60): Messages between this and `CONFIDENCE_THRESHOLD` are logged to the admin channel for manual review but are NOT deleted.
- `PHASH_THRESHOLD` (default: 8): Max Hamming distance (0-64) for two images to be considered the same scam image. Lower = stricter matching (more AI calls), higher = looser matching (more cache hits, higher risk of false-positive matches). See [Local Scam Image Database](#local-scam-image-database).

## Logging

Set `LOG_LEVEL` in `.env` to control console output:

- `debug`: all logs
- `info`: info, warn, error (default)
- `warn`: warn, error only
- `error`: errors only

## Local Scam Image Database

To reduce API calls and avoid rate limits, AegisChat uses a local SQLite database ([`better-sqlite3`](https://github.com/WiseLibs/better-sqlite3)) with WAL mode for durability. On hosts where the app folder doesn't persist between redeploys, point `DB_PATH` at a directory that does, otherwise the local scam-image cache resets every time. The database stores:

- `scam_images`: SHA-256 hash + perceptual hash (pHash) of confirmed scam images
- `pending_queue`: images waiting for AI analysis when rate-limited

**How it works:**

1. First time a new scam image is detected, the AI analyzes it and both its SHA-256 hash and perceptual hash (pHash) are saved in SQLite.
2. Future messages are checked against the local DB in two steps before ever calling the AI:
   - **Exact match**: SHA-256 hash lookup (byte-for-byte identical file).
   - **Similarity match**: perceptual hash (dHash) compared via Hamming distance against every stored image. Scammers rarely repost the exact same file, since they recompress, resize, or slightly crop it, so the exact hash alone misses most reposts. The perceptual hash catches these near-duplicates (distance ≤ `PHASH_THRESHOLD`) without needing the AI again.
3. If either check matches, the message is deleted immediately with confidence 100 and no AI call is made.
4. If OpenRouter is rate-limited, image URLs are queued in SQLite and retried every 5 minutes automatically.
5. Once the AI recovers and confirms a queued image as scam, it is added to the local database (both hashes) for instant future blocking.

### Pre-seeding known scam images

The bot ships with a `seed-images/` folder containing confirmed scam samples, so a fresh install already has a starting local database instead of needing the AI to (re)learn every scam from scratch. Drop your own confirmed scam images in there and they'll be hashed and added to the local database automatically, without ever calling the AI.

- Runs automatically every time the bot starts (safe to run repeatedly, duplicates are skipped).
- Can also be run standalone: `npm run seed`.
- Override the folder with `SEED_IMAGES_DIR=/path/to/images` (useful if you'd rather keep your own samples out of git).

### Adding a scam image by hand

When a scam slips through, teach the bot without waiting for the AI to see it again:

```bash
npm run scam
```

With no arguments it asks for the images and reads what you paste, one per line, until you press Enter on an empty line. This is the recommended way: the shell never parses what you paste, so Discord links keep their `&` separators and paths keep their spaces. Both would otherwise be split before the script ever ran.

Links and paths can still be passed as arguments when they are quoted, which is what scripts should do:

```bash
npm run scam -- "https://cdn.discordapp.com/attachments/.../image.png?ex=...&is=...&hm=..."
npm run scam -- ./samples/fake-giveaway.png ./samples/fake-airdrop.jpg
```

Each image is downloaded (or read from disk), hashed with SHA-256 and pHash, written to `scam_images` and archived in `learned-images/`, exactly as if the AI had confirmed it, and with no AI call. Images already in the database are reported and skipped.

- An unquoted argument that arrives as a Discord link stripped of its signature is recognised, and the script asks you to paste the whole one instead of failing with an unexplained 404. An unquoted path with spaces is reassembled when the pieces only exist as a single file.
- Discord CDN links are signed and expire about 24 hours after they're issued, so use them while they're fresh. The link is only stored as a label; what makes the knowledge durable is the archived file.
- If the new image is already within `PHASH_THRESHOLD` of a stored one, the script says so: the bot was probably catching it already.

### Removing a wrongly-flagged hash

If an image gets flagged incorrectly (false positive), remove it from the local database with:

```bash
npm run unscam
```

Running it with no arguments lists every hash currently stored (hash, date, source URL) so you can identify the wrong one. Then remove it by hash:

```bash
npm run unscam -- <hash>
```

This deletes the hash from `scam_images` **and** removes the matching file from `learned-images/`. Both steps are necessary: since `learned-images/` is reseeded into the database on every boot (see [Learned image archive](#learned-image-archive)), removing only the database row would let the same wrong hash come back on the next restart.

### Learned image archive

`scam_images` only stores hashes plus the original Discord CDN URL, and that URL expires after a while (it's a signed link). If the SQLite database is ever lost or reset, hashes learned at runtime can't be recovered from the URL alone. To make that knowledge durable, every image confirmed as a scam (whether by pHash similarity or by a fresh AI call) is also saved to disk in `learned-images/`, keyed by its SHA-256 hash.

- Seeded back into the database automatically on every boot, alongside `seed-images/`.
- Not tracked in git and excluded from Discloud deploys, same treatment as `aegis.db`, since it's data the bot accumulates in production rather than a curated sample set.
- Override the folder with `LEARNED_IMAGES_DIR=/path/to/images`.

Perceptual hashing is computed with [`sharp`](https://sharp.pixelplumbing.com/) (image resize/grayscale).

**Note on the perceptual hash**: it's robust to recompression and resizing, but not to aggressive cropping or heavy overlays. A scam image cropped down significantly may still trigger a fresh AI call. Raise `PHASH_THRESHOLD` in `.env` if similar reposts are still slipping through, keeping in mind that raising it too far increases the (still small) risk of two unrelated images being treated as the same scam.

## Project Structure

```
AegisChat/
├── aegis.db                    # Local SQLite database (scam hashes + pending queue)
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.md
│   │   ├── feature_request.md
│   │   └── false_detection.md
│   ├── workflows/
│   │   └── ci.yml
│   └── PULL_REQUEST_TEMPLATE.md
├── scripts/
│   ├── seedScamImages.js       # Pre-populates the local DB from seed-images/ and learned-images/
│   ├── addScamImage.js         # Adds an image to the local DB by URL or path (npm run scam)
│   └── removeScamImage.js      # Lists/removes a wrongly-flagged hash (npm run unscam)
├── seed-images/                # Bundled scam image samples used to pre-populate the local DB
├── learned-images/             # Scam images archived at runtime
├── src/
│   ├── config/
│   │   └── index.js
│   ├── services/
│   │   ├── ai.service.js
│   │   ├── scamDetector.js
│   │   └── scamDatabase.js
│   ├── events/
│   │   └── messageCreate.js
│   ├── utils/
│   │   ├── imageDownloader.js
│   │   ├── imageArchive.js
│   │   ├── perceptualHash.js
│   │   └── logger.js
│   └── index.js
├── .env.example
├── .gitignore
├── LICENSE
├── package.json
├── PRIVACY.md
└── README.md
```

## Contributing

1. Fork the repository
2. Create a feature branch (`git checkout -b feature/my-feature`)
3. Commit your changes (`git commit -m 'Add my feature'`)
4. Run `npm run format` before committing
5. Push to the branch (`git push origin feature/my-feature`)
6. Open a Pull Request

## Privacy

What the bot processes, what it stores, for how long, and how to request deletion: [PRIVACY.md](PRIVACY.md).

## License

[MIT](LICENSE)
