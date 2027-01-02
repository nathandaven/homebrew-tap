import { existsSync } from "node:fs"
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"

import { AUTO_MERGE_CHECKS } from "./release.ts"
import type { AutoMergeState, PullRequest, TapFile, WritableTap } from "./release.ts"

/**
 * A tap read straight off disk, which is what the local cli works against.
 * Writes only happen when the caller asks for them, so a dry run leaves the checkout alone.
 */
export class LocalTap implements WritableTap {
  readonly root: string
  readonly write: boolean

  /**
   * @param root the tap checkout
   * @param options whether a write reaches the disk
   */
  constructor(root: string, { write = false }: { write?: boolean } = {}) {
    this.root = root
    this.write = write
  }

  /**
   * Reads a file from the checkout.
   * @param path the path inside the tap
   * @returns the content, or null when the file is missing
   */
  async readFile(path: string): Promise<TapFile | null> {
    const full = join(this.root, path)
    if (!existsSync(full)) return null
    return { content: await readFile(full, "utf8"), sha: "" }
  }

  /**
   * Lists the files in one directory of the checkout.
   * @param directory the directory inside the tap
   * @returns the file names, or an empty list when the directory is missing
   */
  async listFiles(directory: string): Promise<string[]> {
    try {
      const entries = await readdir(join(this.root, directory), { withFileTypes: true })
      return entries.filter((entry) => entry.isFile()).map((entry) => entry.name).sort()
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return []
      throw error
    }
  }

  /**
   * Writes a file into the checkout when the tap was opened for writing.
   * The branch and commit message the action needs go unused, because a local write commits nothing.
   * @param path the path inside the tap
   * @param content the utf8 content to write
   * @returns resolves once the file is written
   */
  async writeFile(path: string, content: string, _options?: { branch: string; message: string }): Promise<void> {
    if (!this.write) throw new Error(`writing ${path} needs --write, and this run asked for a dry run`)
    const full = join(this.root, path)
    await mkdir(dirname(full), { recursive: true })
    await writeFile(full, content, "utf8")
  }

  /**
   * Answers with the branch a pull request would land on.
   * @returns the branch name
   */
  async defaultBranch(): Promise<string> {
    return "main"
  }

  /**
   * Does nothing, because a local run has no branches to move.
   * @returns always resolves
   */
  async ensureBranch(): Promise<void> {}

  /**
   * Answers with no pull request, because a local run never opens one.
   * @returns always null
   */
  async findPullRequest(): Promise<PullRequest | null> {
    return null
  }

  /**
   * Refuses to open a pull request, so nothing a local run does can reach a forge.
   * @returns always throws
   */
  async openPullRequest(): Promise<PullRequest> {
    throw new Error("opening a pull request needs the github action, and the local cli never opens one")
  }

  /**
   * Answers with the checks this tap asks for on main.
   * A local run never opens a pull request, so nothing here reads a forge to find them.
   * @returns the checks the action requires
   */
  async requiredChecks(): Promise<string[]> {
    return [...AUTO_MERGE_CHECKS]
  }

  /**
   * Refuses to turn on auto-merge, because a local run has no pull request to settle.
   * @returns always throws
   */
  async enableAutoMerge(): Promise<AutoMergeState> {
    throw new Error("auto-merge needs the github action, and the local cli never turns it on")
  }
}
