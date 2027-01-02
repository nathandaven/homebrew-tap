import { checkBaseUrl } from "./urls.ts"
import { AUTO_MERGE_CHECKS } from "./release.ts"
import type { AutoMergeOptions, AutoMergeState, PullRequest, TapFile, WritableTap } from "./release.ts"

/** One page of a file in the contents api */
interface FileDocument {
  type?: string
  encoding?: string
  content?: string
  sha?: string
}

/** One entry of a directory listing in the contents api */
interface DirectoryEntry {
  type?: string
  name?: string
}

/** The ref lookup the branch api answers with */
interface RefDocument {
  object?: { sha?: string }
}

/** The repository document, read for its default branch */
interface RepositoryDocument {
  default_branch?: string
  allow_auto_merge?: boolean
}

/** The branch protection document, read for the checks it requires */
interface ProtectionDocument {
  required_status_checks?: {
    contexts?: string[]
    checks?: { context?: string }[]
  } | null
}

/** A pull request as the rest api hands it back */
interface PullDocument {
  html_url?: string
  number?: number
}

/** What a graphql call answers, whether it worked or not */
interface GraphQLAnswer<T> {
  data?: T
  errors?: { message?: string }[]
}

/** The state of native auto-merge, which the tap reads before it asks for it */
interface AutoMergeDocument {
  repository?: {
    pullRequest?: { id?: string; autoMergeRequest?: { enabledAt?: string } | null } | null
  } | null
}

/** What the auto-merge mutation answers */
interface EnableAutoMergeDocument {
  enablePullRequestAutoMerge?: { pullRequest?: { autoMergeRequest?: { enabledAt?: string } | null } | null } | null
}

/** The state query, which tells a repeated run from a first one */
const AUTO_MERGE_STATE = `query ($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      id
      autoMergeRequest { enabledAt }
    }
  }
}`

/** The mutation that asks github to squash the pull request once its checks pass */
const ENABLE_AUTO_MERGE = `mutation ($pullRequestId: ID!, $headline: String!, $body: String!) {
  enablePullRequestAutoMerge(input: {
    pullRequestId: $pullRequestId
    mergeMethod: SQUASH
    commitHeadline: $headline
    commitBody: $body
  }) {
    pullRequest { autoMergeRequest { enabledAt } }
  }
}`

/** The statuses the api answers with when something else got there first */
const CONFLICTS = new Set([409, 422])

/**
 * The graphql messages that mean the pull request is mergeable now, not later.
 * GitHub repeats the prefix on the mutation, so the form it really sends comes in whole.
 */
const CLEAN_STATUS = new Set([
  "Pull request is in clean status",
  "Pull request Pull request is in clean status",
])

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

/** An answer graphql refused, kept with each message so a caller can tell one refusal from another */
export class GraphQLError extends Error {
  readonly messages: string[]

  /**
   * @param repository the repository the call went to
   * @param messages the messages github answered with
   */
  constructor(repository: string, messages: string[]) {
    super(`graphql on ${repository} answered ${messages.join(", ")}`)
    this.name = "GraphQLError"
    this.messages = messages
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
 * Reads the pull request number off the address the api answered with.
 * @param url the pull request url
 * @returns the number, or null when the url carries none
 */
function pullNumber(url: string): number | null {
  const match = /\/(\d+)\/?$/.exec(url)
  const number = match?.[1]
  return number === undefined ? null : Number(number)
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
   * Calls the graphql api, which is the only way to ask for native auto-merge.
   * @param query the document to run
   * @param variables the values the document names
   * @returns the data the answer carries
   */
  private async graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const response = await this.fetchImpl(`${this.apiUrl}/graphql`, {
      method: "POST",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query, variables }),
      redirect: "follow",
    })

    const text = await response.text()
    if (!response.ok) {
      throw new ApiError(
        `POST /graphql on ${this.repository} answered ${response.status} ${response.statusText}`,
        response.status,
        text,
      )
    }

    const answer = JSON.parse(text) as GraphQLAnswer<T>
    if (answer.errors && answer.errors.length > 0) {
      const messages = answer.errors.map((error) => error.message ?? "an error with no message")
      throw new GraphQLError(this.repository, messages)
    }
    if (answer.data === undefined) throw new Error(`graphql on ${this.repository} answered no data`)
    return answer.data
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
   * Lists one directory of the repository at its default branch.
   * @param directory the directory inside the repository
   * @returns the file names, or an empty list when the directory is missing
   */
  async listFiles(directory: string): Promise<string[]> {
    const listing = await this.call<DirectoryEntry[] | DirectoryEntry>("GET", `/contents/${encodePath(directory)}`)
    if (!listing) return []
    const entries = Array.isArray(listing) ? listing : []
    return entries
      .filter((entry) => entry.type === "file" && entry.name !== undefined)
      .map((entry) => entry.name as string)
      .sort()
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
    const found = await this.call<PullDocument[]>(
      "GET",
      `/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`,
    )
    const first = Array.isArray(found) ? found[0] : undefined
    if (!first?.html_url) return null
    const number = first.number ?? pullNumber(first.html_url)
    return { url: first.html_url, ...(number === null ? {} : { number }) }
  }

  /**
   * Opens a pull request, and answers with the one already open when another run got there first.
   * This never merges, because merging waits for the checks branch protection names.
   * @param input the title, body, head branch and base branch of the pull request
   * @returns the pull request that now exists
   */
  async openPullRequest(input: { title: string; body: string; head: string; base: string }): Promise<PullRequest> {
    try {
      const document = await this.call<PullDocument>("POST", "/pulls", input)
      if (!document?.html_url) throw new Error(`the pull request for ${input.head} came back without a url`)
      const number = document.number ?? pullNumber(document.html_url)
      return { url: document.html_url, ...(number === null ? {} : { number }) }
    } catch (error) {
      if (!(error instanceof ApiError) || !error.raced) throw error
      const found = await this.findPullRequest(input.head)
      if (!found) throw error
      return found
    }
  }

  /**
   * Reads the status checks branch protection requires on a branch, once the repository itself
   * allows auto-merge. Both are errors when missing, because a pull request opened first would
   * only fail at the mutation, after the branch and the pull request already exist.
   * @param branch the branch to read
   * @returns the required check contexts
   */
  async requiredChecks(branch: string): Promise<string[]> {
    const repository = await this.call<RepositoryDocument>("GET", "")
    if (repository?.allow_auto_merge !== true) {
      throw new Error(
        `${this.repository} does not allow auto-merge, and GitHub would refuse to settle a pull request there. Turn it on under Settings, General, Pull requests, or run with auto-merge: false`,
      )
    }

    const document = await this.call<ProtectionDocument>("GET", `/branches/${encodeRef(branch)}/protection`)
    if (!document) {
      throw new Error(
        `${this.repository} protects no ${branch} branch, and native auto-merge waits on the ${AUTO_MERGE_CHECKS.join(" and ")} checks there`,
      )
    }

    const status = document.required_status_checks
    if (!status) return []
    const contexts = [
      ...(status.contexts ?? []),
      ...(status.checks ?? []).map((check) => check.context ?? ""),
    ]
    return [...new Set(contexts.filter((context) => context !== ""))]
  }

  /**
   * Asks github to squash-merge a pull request once its required checks pass, never before.
   * The state comes first, so a repeated run leaves an enabled pull request as it found it.
   * A pull request github already calls clean is the one case that takes the merge endpoint
   * instead, and only when github answers with that exact refusal. Every other refusal stays
   * fatal, so a missing permission or an unmergeable branch never turns into a merge attempt.
   * @param pullRequest the pull request to settle
   * @param options the commit headline and body
   * @returns how the pull request came to be settled
   */
  async enableAutoMerge(pullRequest: PullRequest, options: AutoMergeOptions): Promise<AutoMergeState> {
    const { headline, body } = options
    const number = pullRequest.number ?? pullNumber(pullRequest.url)
    if (number === null) throw new Error(`the pull request at ${pullRequest.url} carries no number to settle`)

    const [owner = "", name = ""] = this.repository.split("/")
    const state = await this.graphql<AutoMergeDocument>(AUTO_MERGE_STATE, { owner, name, number })
    const found = state.repository?.pullRequest
    if (!found?.id) throw new Error(`${this.repository} has no pull request ${number} to settle`)
    if (found.autoMergeRequest) return "already"

    try {
      await this.graphql<EnableAutoMergeDocument>(ENABLE_AUTO_MERGE, {
        pullRequestId: found.id,
        headline,
        body,
      })
      return "enabled"
    } catch (error) {
      const messages = error instanceof GraphQLError ? error.messages : []
      const clean = messages.length === 1 && messages[0] !== undefined && CLEAN_STATUS.has(messages[0])
      if (!clean) throw error
    }

    await this.squashMerge(number, options)
    return "merged"
  }

  /**
   * Merges a pull request on the spot, which branch protection still enforces.
   * This runs only for a pull request github already called clean, so nothing here waits on a check.
   * @param number the pull request number
   * @param options the commit headline and body
   * @returns resolves once the merge landed
   */
  private async squashMerge(number: number, { headline, body }: AutoMergeOptions): Promise<void> {
    const document = await this.call<{ merged?: boolean; message?: string }>("PUT", `/pulls/${number}/merge`, {
      merge_method: "squash",
      commit_title: headline,
      commit_message: body,
    })
    if (document?.merged !== true) {
      throw new Error(
        `${this.repository} did not merge pull request ${number}: ${document?.message ?? "the api gave no reason"}`,
      )
    }
  }
}
