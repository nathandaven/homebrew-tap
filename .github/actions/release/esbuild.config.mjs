import { chmod } from "node:fs/promises"

import { build } from "esbuild"

/** The settings both bundles share, which produce one runnable file with no dependencies */
const shared = {
  bundle: true,
  platform: "node",
  target: "node24",
  format: "esm",
  legalComments: "none",
  logLevel: "info",
}

await build({ ...shared, entryPoints: ["src/index.ts"], outfile: "dist/index.js" })
await build({ ...shared, entryPoints: ["src/cli.ts"], outfile: "dist/cli.js" })

// the cli is a bin entry, so it needs to stay executable
await chmod("dist/cli.js", 0o755)
