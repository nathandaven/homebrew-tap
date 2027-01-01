import { checkBaseUrl } from "./urls.ts"
import type { PullRequest, TapFile, WritableTap } from "./release.ts"

/** One page of a file in the contents api */
interface FileDocument {
  type?: string
  encoding?: string
  content?: string
  sha?: string
}

/** The ref lookup the branch api answers with */
interface RefDocument {
  object?: { sha?: string }
}

/** The repository document, read for its default branch */
interface RepositoryDocument {
  default_branch?: string
}

/** The statuses the api answers with when something else got there first */
const CONFLICTS = new Set([409, 422])

/** An api answer the action could not use, kept whole so a caller can tell a race from a failure */
export class ApiError extends Error {
  readonly status: number
  readonly body: string

  /**
   * @param message what went wrong
   * @param status the http status the api answered with
   * @param body the body the api answered with
   */
  constructor(message: string, status: number, body: string) {
    super(message)
    this.name = "ApiError"
    this.status = status
    this.body = body
  }

  /** Says whether another run, or a person, changed the same thing first */
  get raced(): boolean {
    return CONFLICTS.has(this.status) || /already exists/i.test(this.body)
  }
}

/**
 * Encodes a ref name a segment at a time, keeping the slashes that separate the segments.
 * @param branch the branch name
 * @returns the encoded ref name
 */
function encodeRef(branch: string): string {
  return branch.split("/").map((segment) => encodeURIComponent(segment)).join("/")
}

/**
 * Encodes a path a segment at a time, so only the separators reach the api raw.
 * @param path a relative path inside the repository
 * @returns the encoded path
 */
function encodePath(path: string): string {
  return path.split("/").map((segment) => encodeURIComponent(segment)).join("/")
}

/**
 * Builds the ref path for reading a branch, which the api spells in the singular.
 * @param branch the branch name
 * @returns the api path below the repository
 */
export function readRefPath(branch: string): string {
  return `/git/ref/heads/${encodeRef(branch)}`
}

/**
 * Builds the ref path for moving a branch, which the api spells in the plural.
 * @param branch the branch name
 * @returns the api path below the repository
 */
export function updateRefPath(branch: string): string {
  return `/git/refs/heads/${encodeRef(branch)}`
}

/** What a tap client needs to reach a repository */
export interface GitHubTapOptions {
  repository: string
  token: string
  apiUrl?: string
  fetchImpl?: typeof fetch
}

/**
 * A tap that lives in a GitHub repository the action reads and writes over the rest api.
 * Nothing is checked out, so the action runs the same from a GitHub or a Forgejo runner.
 */
export class GitHubTap implements WritableTap {
  readonly repository: string
  readonly token: string
  readonly apiUrl: string
  readonly fetchImpl: typeof fetch

  /**
   * @param options the repository, a token that can write to it, and an api base
   */
  constructor({ repository, token, apiUrl = "https://api.github.com", fetchImpl = fetch }: GitHubTapOptions) {
    this.repository = repository
    this.token = token
    this.apiUrl = checkBaseUrl(apiUrl)
    this.fetchImpl = fetchImpl
  }

  /**
   * Calls the rest api and answers with the parsed body, or null on a 404.
   * @param method the http method
   * @param path the api path, starting at the repository
   * @param body the json body to send
   * @returns the parsed body, or null when the api has no such resource
   */
  private async call<T>(method: string, path: string, body?: unknown): Promise<T | null> {
    const response = await this.fetchImpl(`${this.apiUrl}/repos/${this.repository}${path}`, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${this.token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "follow",
    })

    if (response.status === 404) return null
    if (response.status === 204) return null
    if (!response.ok) {
      throw new ApiError(
        `${method} ${path} on ${this.repository} answered ${response.status} ${response.statusText}`,
        response.status,
        await response.text().catch(() => ""),
      )
    }
    return (await response.json()) as T
  }

  /**
   * Reads a file at the head of a branch.
   * @param path the path inside the repository
   * @param ref the branch or tag to read, the default branch by default
   * @returns the utf8 content and blob sha, or null when the file is missing
   */
  async readFile(path: string, ref?: string): Promise<TapFile | null> {
    const query = ref ? `?ref=${encodeURIComponent(ref)}` : ""
    const document = await this.call<FileDocument>("GET", `/contents/${encodePath(path)}${query}`)
    if (!document || document.type !== "file" || document.content === undefined) return null
    return {
      content: Buffer.from(document.content, document.encoding === "base64" ? "base64" : "utf8").toString("utf8"),
      sha: document.sha ?? "",
    }
  }

  /**
   * Writes a file to a branch, committing with the given message.
   * A run that lost the race reads the file back and stops when the content already matches.
   * @param path the path inside the repository
   * @param content the utf8 content to write
   * @param options the branch to commit onto and the commit message
   * @returns resolves once the commit exists
   */
  async writeFile(path: string, content: string, { branch, message }: { branch: string; message: string }): Promise<void> {
    let existing = await this.readFile(path, branch)
    if (existing?.content === content) return

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await this.call("PUT", `/contents/${encodePath(path)}`, {
          message,
          content: Buffer.from(content, "utf8").toString("base64"),
          branch,
          ...(existing ? { sha: existing.sha } : {}),
        })
        return
      } catch (error) {
        if (!(error instanceof ApiError) || !error.raced || attempt > 0) throw error
        existing = await this.readFile(path, branch)
        if (existing?.content === content) return
      }
    }
  }

  /**
   * Answers with the name of the branch pull requests land on.
   * @returns the default branch name
   */
  async defaultBranch(): Promise<string> {
    const document = await this.call<RepositoryDocument>("GET", "")
    return document?.default_branch ?? "main"
  }

  /**
   * Makes the branch sit at the head of the default branch, whether it exists or not.
   * A branch left over from an earlier run moves back to the base, so the new commit never
   * stacks on what it was holding. A branch another run just created is confirmed and reset,
   * rather than reported as a failure.
   * @param branch the branch to prepare
   * @returns resolves once the branch sits at the base head
   */
  async ensureBranch(branch: string): Promise<void> {
    const base = await this.defaultBranch()
    const head = await this.call<RefDocument>("GET", readRefPath(base))
    const baseSha = head?.object?.sha
    if (!baseSha) throw new Error(`${this.repository} has no ${base} branch to cut ${branch} from`)

    if (await this.call<RefDocument>("GET", readRefPath(branch))) {
      await this.resetBranch(branch, baseSha)
      return
    }

    try {
      await this.call("POST", "/git/refs", { ref: `refs/heads/${branch}`, sha: baseSha })
    } catch (error) {
      if (!(error instanceof ApiError) || !error.raced) throw error
      if (!(await this.call<RefDocument>("GET", readRefPath(branch)))) throw error
      await this.resetBranch(branch, baseSha)
    }
  }

  /**
   * Points an existing branch at a commit, whatever it was pointing at before.
   * @param branch the branch to move
   * @param sha the commit it has to sit at
   * @returns resolves once the branch moved
   */
  private async resetBranch(branch: string, sha: string): Promise<void> {
    await this.call("PATCH", updateRefPath(branch), { sha, force: true })
  }

  /**
   * Looks for the open pull request whose head is a given branch.
   * @param branch the head branch to match
   * @returns the pull request, or null when there is none open
   */
  async findPullRequest(branch: string): Promise<PullRequest | null> {
    const owner = this.repository.split("/")[0] ?? ""
    const found = await this.call<{ html_url?: string }[]>(
      "GET",
      `/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`,
    )
    const first = Array.isArray(found) ? found[0] : undefined
    return first?.html_url ? { url: first.html_url } : null
  }

  /**
   * Opens a pull request, and answers with the one already open when another run got there first.
   * This never merges, because a person reviews the tap file.
   * @param input the title, body, head branch and base branch of the pull request
   * @returns the pull request that now exists
   */
  async openPullRequest(input: { title: string; body: string; head: string; base: string }): Promise<PullRequest> {
    try {
      const document = await this.call<{ html_url?: string }>("POST", "/pulls", input)
      if (!document?.html_url) throw new Error(`the pull request for ${input.head} came back without a url`)
      return { url: document.html_url }
    } catch (error) {
      if (!(error instanceof ApiError) || !error.raced) throw error
      const found = await this.findPullRequest(input.head)
      if (!found) throw error
      return found
    }
  }
}
