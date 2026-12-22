# Changelog

This project follows [semantic versioning](https://semver.org). Output that is smaller, or merely
different, is not a breaking change; a shader that means something else is always a bug.

## 0.2.0 (2026-12-22)

- Fixed: a shader that uses names from another file such as `r2`, `textureNoise` or `read()` was taken as
  complete, and lost what it does not use itself.
- Fixed: `keep: 'name'` was read as a list of letters.
- Smaller output: names use the letters WGSL uses most, locals may be called like globals their function
  does not mention, redundant parentheses go, `vec2f(1., 0.)` becomes `vec2f(1, 0)`.
- New: `members` (`--mangle-members`) shortens struct member names. Off by default.

## 0.1.0 (2026-12-10)

First version: `minify()`, the `wgslim` command, scope-aware renaming, dead code removal.
