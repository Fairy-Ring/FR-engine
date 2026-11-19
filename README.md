# Fairy Ring — Engine

**Server engine** (TypeScript) for **RuneScape revision 377** (~2 May 2006): cycle simulation, protocol, pack tools, management.

| | |
|--|--|
| **Public brand** | **Fairy Ring** (engine tree) |
| **Branch** | `rs2-r377` |
| **Upstream lineage** | [LostCityRS/Engine-TS](https://github.com/LostCityRS/Engine-TS) **`377-wip`** @ `94fcfa2d2c2fc5812e6d448a5e4a04fd73879fd3` |
| **Provenance** | [PROVENANCE.md](PROVENANCE.md) — full SHA pin + history note |
| **Companion workspace** | [Fairy Ring workspace](https://github.com/Fairy-Ring/fairy-ring-workspace) |
| **Matching content** | Content fork on branch `rs2-r377` |

## Derived from Lost City — not Lost City

This repository is a **derivation** of open **Lost City / LostCityRS Engine-TS** work. We build on that tree under its license, with our own residual bar, isolation defaults, and process.

**Derivation does not mean official.** This is **not** official Lost City / LostCityRS and is **not** endorsed by Jagex Ltd. rs2b0t/rs2b2t patterns may be used as tools; this fork is not their product layer.

Do **not** present this repo as “Lost City Engine,” “LC,” or official LostCityRS.  
See [NOTICE.md](NOTICE.md).

## AI use (explicit)

Development of this fork **uses AI tools and coding agents**. Humans own product judgment and authenticity claims. Test harness and prep cheats belong in the **workspace** (`tools/harness/`), not as purity claims in this tree.

## What this tree is

Reverse-engineered engine code designed to simulate early RS2 cycle behaviour, with data tools and a compatible network protocol. **Game data** lives in the **Content** repository (matching branch required).

Upstream organizes historical versions into branches; **rs2-r377** is this project’s 377 working branch (may diverge from Lost City `377-wip` / tips).

## Companion repos

Public under **Fairy Ring** (separate remotes):

| Repo | Role |
|------|------|
| [FR-content](https://github.com/Fairy-Ring/FR-content) | Period scripts/configs/maps |
| [FR-client-ts](https://github.com/Fairy-Ring/FR-client-ts) | Pure browser client (no harness hooks) |
| [fairy-ring-workspace](https://github.com/Fairy-Ring/fairy-ring-workspace) | Docs, residual bar, harness toys, isolation scripts |

## Getting started

> Prefer the **workspace** runbooks for the full experiment stack (ports, pack policy, isolation). Below is a bare manual layout.

### Manual setup

```sh
# same parent folder
git clone <content-fork> -b rs2-r377 content
git clone <this-engine-fork> -b rs2-r377 engine
cd engine
npm start
```

Open the management/setup UI (Lost City default often `http://localhost:8898/setup`; **rs2-r377 isolation** uses different ports — see workspace `scripts/apply-isolation-config.sh` and runbooks).

### Client

- **Client-TS** fork (this project): pure 1:1 Java 377 → TypeScript for browsers.  
- **Client-Java** (upstream Lost City): deob research client.  
- Prebuilt client assets may be present under `public/` depending on build; treat workspace harness builds as **toys** when present.

### Dependencies

- [Node.js 24+](https://nodejs.org) (align with upstream Engine-TS expectations)

> Tip: VS Code RuneScript extension (upstream marketplace): `2004scape.runescriptlanguage`

### Workflow (upstream-compatible)

| Audience | Command |
|----------|---------|
| Content developers | `npm start` — watch scripts/configs, repack |
| Engine developers | `npm run dev` — same + restart on engine changes |

**Check scripts without packing.** `npx tsx tools/rs2check.ts --content ../content` runs only the RuneScript compiler and prints `path:line:col: severity: message` (exit 1 on errors; `--only <glob>` narrows the report, `--json` gives machine output). It reads the content tree and writes nothing: no pack, no `script.dat`, nothing under `data/`, so it is safe next to a running engine. Its symbol tables come from the config sources instead of the pack. `npx tsx tools/rs2check-verify.ts` diffs them against the real build's tables after a change to `tools/pack/`. It does not run the rest of `npm run build` (config value checks, interfaces, maps).

**Language server and compiler.** The engine installs the vendored Fairy Ring
compiler fork `0.9.7-fr.1` through a repository-relative `file:` dependency.
`npm ci` installs it without a separate compiler checkout. The packer and
`rs2check` use its unchanged `CompileServerScript` entry point; the
[RuneScript LSP](tools/rs2-lsp/README.md) automatically uses its
`createCheckSession` API for per-file diagnostic ranges and cached parsing.
Install the LSP's separate package with `npm ci` in `tools/rs2-lsp`.

### Revision-377 client packets

Client-Java 377 defines the client-to-server wire layout. Public chat uses
negated colour and add-128 effect bytes. All six Java effects (0–5) are accepted.
Camera pitch and yaw use little-endian unsigned words. Pause-button messages
retain the unsigned component word, while script resumption remains unchanged.
Abuse reports accept all thirteen Java rules (wire reasons 0–12), including
asking for personal details; a valid thirteenth-rule report does not ban its sender.

`src/network/game/client/ClientGameProt377.test.ts` covers all 80 descriptors.
It checks independent Java golden bodies for the 64 interpreted packets.
The other 16 packets are framed and deliberately discarded, including name
dialogue responses and telemetry that has no engine handler.

### Private messages

With the friend server enabled, private-message delivery uses the recipient's
private mode, friend list and ignore list. Online status uses a separate named
predicate that currently keeps the same ignore rule as delivery.
Both predicates require an online, fully loaded recipient. Registered senders
with `staffLvl > 1` retain the existing privacy bypass only after that check.
Rejected messages stay silent. Mode and list changes notify online followers
without requiring a relog. Registration loads both lists before marking the
recipient loaded. An in-flight load cannot overwrite concurrent list updates.
On SQLite, loaded means both queries returned, not that both lists are correct.
The existing driver reports failed reads as empty rows, which become empty lists.

Run the friend-server regression tests with
`node --import tsx --test src/server/friend/FriendServer.test.ts`.
They use an isolated SQLite database and capture the real relay output.

### Private region templates

Every assigned region zone copies static collision from the collision store.
A source does not need a live World zone object.
Both source paths use the same rotation, entity-occupancy mask and outbound wall mirrors.
Region teardown removes assigned and mirror-only zones and deallocates their collision.
Run the real-map regression from the engine directory after a full content build:
`node --import tsx ../content/tests/instance-collision/test_instance_collision.mjs`.

### Multi-form NPC operations

`npc_hasop` checks the form seen by the script's active player, like `npc_name`
and `npc_type`. Without an active player, it checks the base type.
Hidden or invalid selections retain the existing resolver's base-type fallback.
NPC stats remain shared and are not selected per player.
Run the regression with
`node --import tsx --test --test-force-exit src/engine/script/handlers/NpcHasop.test.ts`.


### Common issues

* `'"java"' is not recognized...` — Java not installed (some pack steps may need it).  
* Class file version errors — wrong Java major; set `JAVA_PATH` in `.env` if needed.  
* Pack orphans under `BUILD_VERIFY=true` — known experiment friction; see workspace pack notes (do not treat soft skip as authenticity).


## Completeness disclaimer

We do **not** claim this tree **is** authentic, original, or complete. Work is ongoing under an accuracy bar; humans and agents make mistakes. **Good-faith contributions from all** are welcome and will not be dismissed without clear rationale (see companion workspace `CONTRIBUTING.md`).

## License

This project is licensed under the [MIT License](LICENSE) as upstream.  
Do **not** relicense Lost City–originated code as original work of this project.  
See [NOTICE.md](NOTICE.md).

## Upstream

- Engine-TS: https://github.com/LostCityRS/Engine-TS  
- Content: https://github.com/LostCityRS/Content  
- Server (simplified setup, upstream): https://github.com/LostCityRS/Server  
- Lost City forum: https://lostcity.rs/

**Never push experiment work to `LostCityRS/*` without explicit permission.**  
Push remote (operator): `private` → [Fairy-Ring/FR-engine](https://github.com/Fairy-Ring/FR-engine).
