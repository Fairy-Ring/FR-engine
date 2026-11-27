# Fairy Ring — Engine

**Server engine for RuneScape revision 377 (~2 May 2006).** It runs the game simulation, the revision-377 network protocol, and the pack tool that builds the client cache from the content tree.

| | |
|--|--|
| **Public beta** | [www.fairyring.rs](https://www.fairyring.rs/) |
| **Progress & gaps** | [Progress Chronicle](https://fairy-ring.github.io/) · [Open Accuracy Gaps](https://fairy-ring.github.io/gaps.html) |
| **Branch** | `rs2-r377` |
| **Upstream** | [LostCityRS/Engine-TS](https://github.com/LostCityRS/Engine-TS) |
| **Content** | [FR-content](https://github.com/Fairy-Ring/FR-content), branch `rs2-r377` |
| **Provenance** | [PROVENANCE.md](PROVENANCE.md) |
| **Notices** | [NOTICE.md](NOTICE.md) |
| **Contributing** | [CONTRIBUTING.md](CONTRIBUTING.md) |
| **Agent brief** | [AGENTS.md](AGENTS.md) |

## Derived from Lost City — not Lost City

Fairy Ring's engine is a fork of [LostCityRS/Engine-TS](https://github.com/LostCityRS/Engine-TS). It keeps the upstream licenses and attribution described in [NOTICE.md](NOTICE.md).

This repository is **not** official Lost City or LostCityRS software, and it is **not** endorsed by Jagex Ltd. Do not present it as "Lost City Engine" or as official LostCityRS work.

## AI-assisted development

We use AI tools and coding agents openly as part of development, alongside human review, compiled tests, and live verification. AI does not lower the authenticity bar:

- Protocol behavior is checked against Client-Java 377, the wire-format oracle. See [AGENTS.md](AGENTS.md), section 1.
- Humans review and ship every change.

## Companion repositories

| Repository | Role |
|------------|------|
| [FR-engine](https://github.com/Fairy-Ring/FR-engine) | This repository: server, protocol, and pack tool. |
| [FR-content](https://github.com/Fairy-Ring/FR-content) | Period game content: RuneScript, configs, maps, and assets. Pair it with this engine at the commit in `.github/fr-engine-ref`. |
| [FR-client-ts](https://github.com/Fairy-Ring/FR-client-ts) | Browser client, a TypeScript port of Client-Java 377. |
| [fairy-ring-workspace](https://github.com/Fairy-Ring/fairy-ring-workspace) | Project overview, documentation index, and public status. |
| [Fairy-Ring.github.io](https://github.com/Fairy-Ring/Fairy-Ring.github.io) | Public Progress Chronicle and open accuracy-gap tracker. |

## Getting started

You need [Node.js 24 or later](https://nodejs.org) (`engines` in `package.json`; CI uses Node 24). Clone the engine and the content side by side in one parent folder. The engine reads the content tree from `../content` by default (`BUILD_SRC_DIR`):

```sh
git clone -b rs2-r377 https://github.com/Fairy-Ring/FR-engine.git engine
git clone -b rs2-r377 https://github.com/Fairy-Ring/FR-content.git content
git -C engine checkout "$(tr -d '\r\n' < content/.github/fr-engine-ref)"
cd engine
npm ci
npm start
```

Content runs only with the engine commit it is pinned to, so the third line checks out that commit. `npm start` installs dependencies and runs `src/app.ts`.

### Scripts

| Command | What it does |
|---------|--------------|
| `npm start` | Install dependencies, then run `src/app.ts`. |
| `npm run dev` | Run `src/app.ts` under `tsx watch`. |
| `npm run setup` | Run `tools/server/setup.ts`. |
| `npm run build` | Run the pack tool (`tools/pack/Build.ts`). |
| `npm run friend` | Run `src/friend.ts`. |
| `npm run lint` | ESLint over `src` and `tools`. |
| `npx tsc --noEmit` | Type-check the project. |
| `npx tsx tools/rs2check.ts --content ../content` | Compile-check RuneScript in `../content` without writing packs. |

### Playing locally

Environment settings are read in `src/util/Environment.ts`. Copy `.env.example` to `.env` to change them.

With the server running, open `rs2.html` on `WEB_PORT` (defaults to `80` on macOS/Windows and `8888` on Linux). The engine serves `rs2.html` from `public/` and the [FR-client-ts](https://github.com/Fairy-Ring/FR-client-ts) bundle from `public/client/`; copy built client assets there by hand because the engine does not build the client.

## Running checks

CI ([`.github/workflows/engine.yml`](.github/workflows/engine.yml)) runs these steps:

```sh
cd engine
npm ci
npm ci --prefix tools/rs2-lsp
npm run lint
npx tsc --noEmit
node --import tsx --test --test-force-exit src/io/GZip.test.ts
```

To pack the content tree locally, with FR-content checked out beside this repository, run `npm run build`.

This package has no `npm test` script. The revision-377 client-protocol audit is [`src/network/game/client/ClientGameProt377.test.ts`](src/network/game/client/ClientGameProt377.test.ts), named in [AGENTS.md](AGENTS.md), section 1. Run any test file directly with `node --import tsx --test --test-force-exit <path>`.

Do not commit `.env` files.

## RuneScript language server

[`tools/rs2-lsp`](tools/rs2-lsp/README.md) is a language server for RuneScript. Install its dependencies with `npm ci --prefix tools/rs2-lsp`.

The engine's compiler is `@lostcityrs/runescript` `0.9.7-fr.1`, a Fairy Ring build vendored as a tarball in `tools/vendor/` and installed through a `file:` dependency in `package.json`. `npm ci` installs it with no separate checkout.

## Key revision-377 features

- **Client protocol.** [`src/network/game/client/ClientGameProt377.test.ts`](src/network/game/client/ClientGameProt377.test.ts) audits the 80 Client-Java 377 packet descriptors against 64 golden bodies.
- **Singleworld database.** `DB_BACKEND` defaults to `sqlite`. The singleworld migrations are checked in CI ([`.github/workflows/migrations.yml`](.github/workflows/migrations.yml)), which runs them against MySQL 8.

## Accuracy & completeness

We do **not** claim this tree is authentic, original, or complete. Work continues under an accuracy bar, and people and agents make mistakes.

- Read [CONTRIBUTING.md](CONTRIBUTING.md) for contribution templates, review expectations, and local setup.
- Report problems through issues on the repository.

## License & IP

- **Source authored here:** [MIT](LICENSE). See the `LICENSE` file for the full text.
- **Lost City–originated code:** keeps its upstream attribution. Do not relicense it as original work of this project. See [NOTICE.md](NOTICE.md).
- **Jagex material:** RuneScape is a trademark of Jagex Ltd. Jagex material is not covered by MIT. See [NOTICE.md](NOTICE.md).
