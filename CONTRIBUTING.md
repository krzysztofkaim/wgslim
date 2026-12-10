# Contributing

You need Node 22.18 or newer, and a GPU or a software Vulkan driver (`mesa-vulkan-drivers` on Linux).

```sh
npm install
npm run corpus   # downloads the test shaders, once
npm run verify   # lint, types, build, tests, package checks
npm run bench    # sizes against other tools
```

A wrong result needs a test in `test/minify.test.ts` with the smallest shader that shows it. A new
optimization has to pass the corpus and earn its lines in `npm run bench`, after gzip.

## Releasing

1. Set the version in `package.json` and the date in `CHANGELOG.md`, commit, tag `v<version>`, push the tag.
2. The release workflow runs every check and publishes to npm with provenance, through
   [trusted publishing](https://docs.npmjs.com/trusted-publishers). No token is stored anywhere.

npm can only trust a workflow for a package that exists, so the first version is published by hand.
