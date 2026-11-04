# NOTICE — rs2-r377 Engine

Attribution and provenance for this **engine** fork.

## Independent project, derived from Lost City

**rs2-r377 Engine** is an independent preservation / engineering fork of
[LostCityRS/Engine-TS](https://github.com/LostCityRS/Engine-TS).

```text
LostCityRS/Engine-TS@94fcfa2d2c2fc5812e6d448a5e4a04fd73879fd3  (branch 377-wip)
```

It is a **derivation** of open Lost City work under its license, with our own residual process and branding.  
**Pinned details + verify commands:** [PROVENANCE.md](PROVENANCE.md).

**Not** official Lost City / LostCityRS and **not** endorsed by Jagex Ltd. Related bot/rs2b2t tooling is credited separately; this tree is not their product.

Do **not** present this repository as official Lost City Engine-TS.

## Shoulders of giants

| Source | Role |
|--------|------|
| **Lost City / LostCityRS Engine-TS** | Primary upstream derivation |
| **Lost City Content / Server shell** | Matching stack pieces |
| **Period RuneScape (Jagex)** | Protocol and behaviour being simulated |
| **rs2-r377 workspace** | Process, residual bar, harness (separate repo) |
| **Contributors** | Humans who review and ship |
| **AI tools / coding agents** | Used openly — tools, not authenticity oracles |

`tools/rs2-lsp/` ports tokenization, two-pass indexing, and identifier matching from
[LostCityRS/RuneScriptLanguage](https://github.com/LostCityRS/RuneScriptLanguage)
at `d965f1e725be09aab23d7a12b0fb09f86149483a` (MIT).
Its copyright and license are retained in
[`tools/rs2-lsp/LICENSE.RuneScriptLanguage`](tools/rs2-lsp/LICENSE.RuneScriptLanguage).

The engine installs the Fairy Ring compiler fork, version `0.9.7-fr.1`, from
`tools/vendor/lostcityrs-runescript-0.9.7-fr.1.tgz`. It derives from
[LostCityRS/RuneScriptTS](https://github.com/LostCityRS/RuneScriptTS) at
`c4545540015e49e21b0747099d65132c697e5a42`. The archive retains Lost City's MIT
`LICENSE` and Joshua Filby's MIT `LICENSE.neptune`, and documents the fork.
Its retained `@lostcityrs/runescript` name is a local dependency identity only;
do not publish this fork under Lost City's npm scope.

## AI use

This fork **uses AI** in day-to-day development. Product claims require evidence (logs, SHAs, residual labels), not model assertion.

## License reminder

- Source under [LICENSE](LICENSE) (MIT) as upstream.  
- Do not relicense Lost City code as original rs2-r377 invention.  
- Prebuilt clients / caches are not a license grant for Jagex assets.

## Contact / adoption

Upstream adoption of patches is **welcome and not assumed**.  
Do not open PRs to `LostCityRS/*` from this experiment without coordination.
