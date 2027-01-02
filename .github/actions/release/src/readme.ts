import type { PackageManifest } from "./release.ts"

/** The line a generated package list starts after */
export const PACKAGES_START = "<!-- packages:start -->"

/** The line a generated package list ends before */
export const PACKAGES_END = "<!-- packages:end -->"

/** The file the package list lives in */
export const README_PATH = "README.md"

/**
 * Turns the repository a run writes to into the tap name a brew command names.
 * `nathandaven/homebrew-tap` is tapped as `nathandaven/tap`, because brew drops the `homebrew-` prefix.
 * @param repository the owner and repository the tap lives in
 * @returns the tap name
 */
export function tapNameFromRepository(repository: string): string {
  const parts = repository.split("/")
  if (parts.length !== 2 || parts.some((part) => part === "")) {
    throw new Error(`${repository} is not an owner and a repository`)
  }
  const [owner, name] = parts as [string, string]
  return `${owner}/${name.replace(/^homebrew-/, "")}`
}

/**
 * Builds the command that installs one package from the tap.
 * @param tapName the tap a brew command names
 * @param manifest the package manifest
 * @returns the install command
 */
export function installCommand(tapName: string, manifest: PackageManifest): string {
  const kind = manifest.kind === "cask" ? "--cask " : ""
  return `brew install ${kind}${tapName}/${manifest.package}`
}

/**
 * Keeps a pipe inside a description from splitting the table cell it sits in.
 * @param text the text to escape
 * @returns the text, safe in a cell
 */
function cell(text: string): string {
  return text.replaceAll("|", "\\|").trim()
}

/**
 * Renders the package list a readme carries between its markers, one row per package.
 * The packages are sorted, so a run on any machine renders the same bytes.
 * @param manifests every package the tap holds
 * @param tapName the tap a brew command names
 * @returns the markdown table
 */
export function packageTable(manifests: PackageManifest[], tapName: string): string {
  const rows = [...manifests]
    .sort((left, right) => left.package.localeCompare(right.package))
    .map((manifest) => {
      const name = manifest.homepage ? `[${manifest.package}](${manifest.homepage})` : manifest.package
      return `| ${cell(name)} | ${cell(manifest.description)} | \`${installCommand(tapName, manifest)}\` |`
    })

  return [
    "| package | what it does | install |",
    "| --- | --- | --- |",
    ...rows,
  ].join("\n")
}

/**
 * Swaps the package list in a readme for a fresh one, leaving every other line alone.
 * @param readme the readme as it stands
 * @param table the table to put between the markers
 * @returns the readme with a fresh list
 */
export function replacePackages(readme: string, table: string): string {
  const start = readme.indexOf(PACKAGES_START)
  const end = readme.indexOf(PACKAGES_END)
  if (start === -1 || end === -1) {
    throw new Error(`${README_PATH} needs ${PACKAGES_START} and ${PACKAGES_END} around the package list`)
  }
  if (end < start) {
    throw new Error(`${README_PATH} ends the package list before it starts it`)
  }
  return `${readme.slice(0, start + PACKAGES_START.length)}\n${table}\n${readme.slice(end)}`
}
