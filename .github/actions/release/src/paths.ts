/** The folder each kind of tap file lives in */
const OUTPUT_FOLDERS: Record<string, string> = { formula: "Formula", cask: "Casks" }

/** A package name, which is also a file name, so it stays to plain lowercase letters */
const PACKAGE_NAME = /^[a-z0-9][a-z0-9._-]*$/

/** A repository reference, which is always owner/name */
const REPOSITORY = /^[a-zA-Z0-9][a-zA-Z0-9._-]*\/[a-zA-Z0-9][a-zA-Z0-9._-]*$/

/** Characters that would change what a path means to the api or to a shell */
const FORBIDDEN = /[\\?#'"%\u0000-\u001f\u007f\s]/

/**
 * Refuses a package name that could step outside packages/, or land somewhere else.
 * @param name the package name the caller asked for
 * @returns the name, once it checks out
 */
export function checkPackageName(name: string): string {
  if (!PACKAGE_NAME.test(name) || name === "." || name === "..") {
    throw new Error(`the package name ${JSON.stringify(name)} is not plain lowercase letters, digits, a dot, a dash or an underscore`)
  }
  return name
}

/**
 * Refuses a repository that is not a plain owner/name pair.
 * @param repository the repository the caller named
 * @returns the repository, once it checks out
 */
export function checkRepository(repository: string): string {
  if (!REPOSITORY.test(repository) || repository.split("/").some((part) => part === "." || part === "..")) {
    throw new Error(`the tap repository ${JSON.stringify(repository)} is not an owner/name pair`)
  }
  return repository
}

/**
 * Refuses a path that could leave the folder it is supposed to sit in.
 * @param path the path from the manifest
 * @param expected the folder it must sit under and the suffix it must carry
 * @returns the path, once it checks out
 */
export function checkRelativePath(path: string, expected: { folder: string; suffix: string }): string {
  if (path === "" || path.startsWith("/") || path.startsWith("~")) {
    throw new Error(`the path ${JSON.stringify(path)} has to be relative to the tap root`)
  }
  if (FORBIDDEN.test(path)) {
    throw new Error(`the path ${JSON.stringify(path)} carries a character the action will not follow`)
  }

  const segments = path.split("/")
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw new Error(`the path ${JSON.stringify(path)} carries an empty or dot segment`)
  }
  if (segments.length !== 2 || segments[0] !== expected.folder) {
    throw new Error(`the path ${JSON.stringify(path)} has to sit directly under ${expected.folder}/`)
  }
  if (!path.endsWith(expected.suffix)) {
    throw new Error(`the path ${JSON.stringify(path)} has to end with ${expected.suffix}`)
  }
  return path
}

/**
 * Checks a manifest target against its kind, so a cask can never render into Formula/.
 * @param path the path the manifest wants to write
 * @param kind the kind the manifest declares
 * @returns the path, once it checks out
 */
export function checkTargetPath(path: string, kind: string): string {
  const folder = OUTPUT_FOLDERS[kind]
  if (!folder) throw new Error(`the tap holds formula or cask, not ${JSON.stringify(kind)}`)
  return checkRelativePath(path, { folder, suffix: ".rb" })
}

/**
 * Checks the template a manifest names, which has to live with the package it describes.
 * @param path the template path from the manifest
 * @returns the path, once it checks out
 */
export function checkTemplatePath(path: string): string {
  return checkRelativePath(path, { folder: "packages", suffix: ".template" })
}
