# Agent & Contributor Rules — Fairy Ring Engine (Revision 377)

Fairy Ring preserves RuneScape 2 **revision 377** (about **2 May 2006**). This repository (`FR-engine`) is an independent fork derived from Lost City / LostCityRS `Engine-TS` (`NOTICE.md`). Never present Fairy Ring as official Lost City, and never push or open PRs against `LostCityRS/*`.

Both humans and coding agents are welcome to contribute under the same correctness and proof bar.

## 1. Authority and purity boundaries

- **Protocol & packet oracle:** **Client-Java 377** (`Client.java` / `Packet.java` / `p1isaac` callsites) defines the revision-377 wire format. See `src/network/game/client/ClientGameProt377.test.ts` (80 descriptors, 64 golden bodies).
- **No content hacks in the engine:** gameplay rules belong in `FR-content` RuneScript unless a real missing engine primitive, protocol opcode, packer bug, or runtime defect is proven.
- **No bot or test-harness hooks in the engine:** keep the server clean of client-automation cheats.
- **Preserve authentic 377 client pack bytes:** packing `FR-content` (`rs2-r377`) with `BUILD_SRC_DIR=../content BUILD_VERIFY=false npm run build` must keep exact `data/pack/client/config` (`b6ec704421650ee5527e77c635b8b3a8036f6eb042c572516ac0696cfbce19a8`) and `data/pack/client/versionlist` (`18f6effb30302b8a27704e2d53154b44676d0befc7a1163edf59e7850b011bf4`) SHA-256s unless a packer change is explicitly scoped to repair a proven cache bug.
- **PR titles:** `.github/workflows/pr-convention.yml` enforces Conventional Commits (`fix:`, `feat:`, `test:`, `docs:`, `refactor:`, `chore:`).

## 2. Local verification loop

Pair this checkout with a sibling `../content` checkout on `FR-content` `rs2-r377`:

```sh
npm ci
npm test
npx tsx tools/rs2check.ts --content ../content
BUILD_SRC_DIR=../content BUILD_VERIFY=false npm run build
shasum -a 256 data/pack/client/config data/pack/client/versionlist
```

If you edit anything under `tools/pack/`, also run:

```sh
npx tsx tools/rs2check-verify.ts
```

Clean generated packs (`git clean -fdXq -- data/pack`) and scratch databases (`db.sqlite`, `data/players/`) before committing.

## 3. Tests and hygiene

- **Falsifiable tests:** every fix must include a unit or integration test (`*.test.ts` or content regression) that **fails before the change and passes after**.
- **No weakening checks:** never loosen protocol golden tests, compiler diagnostics, or pack checks to get a green build.
- **Hygiene:** never commit `data/pack/`, `db.sqlite`, `.env`, keys, local machine or home-directory paths, or IP addresses.
