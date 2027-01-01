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

/**
 * Builds the ref path for a branch, keeping the slashes that a ref name carries.
 * @param branch the branch name
 * @returns the api path below the repository
 */
function refPath(branch: string): string {
  const encoded = branch.split("/").map((segment) => encodeURIComponent(segment)).join("/")
  return `/git/ref/heads/${encoded}`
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
    this.apiUrl = apiUrl.replace(/\/$/, "")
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
      throw new Error(`${method} ${path} on ${this.repository} answered ${response.status} ${response.statusText}`)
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
    const document = await this.call<FileDocument>("GET", `/contents/${path}${query}`)
    if (!document || document.type !== "file" || document.content === undefined) return null
    return {
      content: Buffer.from(document.content, document.encoding === "base64" ? "base64" : "utf8").toString("utf8"),
      sha: document.sha ?? "",
    }
  }

  /**
   * Writes a file to a branch, committing with the given message.
   * @param path the path inside the repository
   * @param content the utf8 content to write
   * @param options the branch to commit onto and the commit message
   * @returns resolves once the commit exists
   */
  async writeFile(path: string, content: string, { branch, message }: { branch: string; message: string }): Promise<void> {
    const existing = await this.readFile(path, branch)
    await this.call("PUT", `/contents/${path}`, {
      message,
      content: Buffer.from(content, "utf8").toString("base64"),
      branch,
      ...(existing ? { sha: existing.sha } : {}),
    })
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
   * Creates the branch at the head of the default branch, and leaves an existing one alone.
   * @param branch the branch to create
   * @returns resolves once the branch exists
   */
  async ensureBranch(branch: string): Promise<void> {
    const base = await this.defaultBranch()
    const head = await this.call<RefDocument>("GET", `${refPath(base)}`)
    const baseSha = head?.object?.sha
    if (!baseSha) throw new Error(`${this.repository} has no ${base} branch to cut ${branch} from`)

    const existing = await this.call<RefDocument>("GET", `${refPath(branch)}`)
    if (existing) {
      // a branch left over from an earlier run, or from a merged release, must start over
      // at the base head, or the new commit lands on top of whatever it was holding
      await this.call("PATCH", `${refPath(branch)}`, { sha: baseSha, force: true })
      return
    }
    await this.call("POST", "/git/refs", { ref: `refs/heads/${branch}`, sha: baseSha })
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
   * Opens a pull request. This never merges, because a person reviews the formula.
   * @param input the title, body, head branch and base branch of the pull request
   * @returns the pull request that now exists
   */
  async openPullRequest(input: { title: string; body: string; head: string; base: string }): Promise<PullRequest> {
    const document = await this.call<{ html_url?: string }>("POST", "/pulls", input)
    if (!document?.html_url) throw new Error(`the pull request for ${input.head} came back without a url`)
    return { url: document.html_url }
  }
}
