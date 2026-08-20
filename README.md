# Novel Reader — Phase 1

Local-first frontend foundation for the approved personal novel-reading UI. This phase uses mock data and browser storage only; it has no backend, database, authentication, cloud integration, or deployment configuration.

## Run locally

Requires Node.js 22+.

```bash
npm install
npm run dev
```

The app is served at `http://localhost:3000`.

## Verify

```bash
npm run lint
npm run build
```

## Architecture

- `src/pages`: Library, Book Detail, and Reader routes.
- `src/components`: shared header, covers, chapter drawer, and audio-player UI.
- `src/data`: typed mock books/chapters plus a repository abstraction.
- `src/services/storage.ts`: versioned localStorage access for reading progress, audio progress, and Reader settings.
- `src/types`: domain contracts prepared for a future API-backed repository.
- `src/styles`: production-foundation additions layered over the approved prototype design system.

## Routes

- `/` — Library
- `/truyen/:bookSlug` — Book detail
- `/truyen/:bookSlug/chuong-:chapterNumber` — Reader (shareable per chapter)

## Local persistence

Reading and audio progress are deliberately independent. The browser stores the current reading chapter/percentage, listening chapter/timestamp, playback rate, Auto Next preference, Reader theme, font size, and reading width under versioned `novel-reader:*:v1` keys.

The audio layer in Phase 1 is a deterministic player-state mock. It exercises playback controls, seeking, persistence, resume, and Auto Next UI without bundling or streaming a production audio source.
