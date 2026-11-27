## Summary
<!-- Keep the PR title in Conventional Commit format (e.g. `fix(pack): ...`, `feat(script): ...`). -->
Fixes #

## Oracle / specification
- **Oracle:** <!-- Client-Java 377 file:line, RuneScript opcode spec, or exact defect reproduced. -->
- **Impact on client cache:** `None` (both 377 client cache SHA-256s unchanged) / `Intentional` (explain why)

## Verification
Paste exact commands and results run locally:
- [ ] `npm test` (exit 0)
- [ ] Falsifiable test added/updated — **failed before the change, passes after**
- [ ] `BUILD_SRC_DIR=../content BUILD_VERIFY=false npm run build` (exit 0)
- [ ] `npx tsx tools/rs2check.ts --content ../content` (0 errors)
- [ ] `npx tsx tools/rs2check-verify.ts` (if `tools/pack/` changed)
- [ ] `shasum -a 256 data/pack/client/config data/pack/client/versionlist` matches pinned 377 hashes

```text
<!-- Paste exact verification commands and summary output here -->
```

## Hygiene
- [ ] Generated `data/pack/`, `db.sqlite`, and scratch player saves removed
- [ ] No bot/harness hooks added; no local paths, keys, or secrets added
- [ ] Authored by: Human / Human + Coding agent (specify if desired)
