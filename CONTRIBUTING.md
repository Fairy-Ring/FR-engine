# Contributing to Fairy Ring — Engine

Thank you for helping improve **Fairy Ring** (`FR-engine`, TypeScript server engine, protocol, RuneScript compiler, and packer for RuneScape 2 revision **377**, ~2 May 2006).

Fairy Ring is an independent open-source project derived from Lost City / LostCityRS (`NOTICE.md`). It is **not** official Lost City and is **not** endorsed by Jagex Ltd. Never push or open pull requests against `LostCityRS/*`.

## Who can contribute

Everyone — developers, protocol researchers, and coding agents acting in good faith. Changes are evaluated on **correctness, oracle grounding, and falsifiable tests**, not authorship.

If you are pointing a coding agent at this repository, have it read **[`AGENTS.md`](AGENTS.md)** first.

## Maintainer review policy (honest expectations)

- **Issues** with reproducible protocol, compiler, packer, or runtime evidence are always welcome.
- **Pull requests** are welcome as concrete proposals. Review and merge are **best-effort**; small, focused PRs with a clear oracle citation and failing-before/passing-after test are fastest to review.
- **PR titles** must follow Conventional Commits (`fix:`, `feat:`, `test:`, `docs:`, etc.), checked automatically by `.github/workflows/pr-convention.yml`.

## Which repository?

| Change | Repository |
|---|---|
| Protocol packets, cycle simulation, RuneScript opcodes/compiler, packer, collision/regions, friend/login server | **This repo (`FR-engine`)** |
| Quests, NPCs, items, RuneScript gameplay, dialogues, skills, minigames, content tests | [FR-content](https://github.com/Fairy-Ring/FR-content) |
| Pure 1:1 Java 377 → TypeScript browser client | [FR-client-ts](https://github.com/Fairy-Ring/FR-client-ts) |
| Process docs, research methodology, scoped context requests | [fairy-ring-workspace](https://github.com/Fairy-Ring/fairy-ring-workspace) |

## Local setup & checks

Clone sibling `content/` (`FR-content` `rs2-r377`) alongside `engine/`:

```sh
npm ci
npm test
npx tsx tools/rs2check.ts --content ../content
BUILD_SRC_DIR=../content BUILD_VERIFY=false npm run build
shasum -a 256 data/pack/client/config data/pack/client/versionlist
```

If you touch `tools/pack/`, also run `npx tsx tools/rs2check-verify.ts`. Clean `data/pack/` (`git clean -fdXq -- data/pack`) before opening a PR.

## License

Licensed under [MIT](LICENSE) (as upstream Lost City). Do not commit cache blobs, `.env`, keys, or local paths.
