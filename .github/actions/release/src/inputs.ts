import { checkRepository } from "./paths.ts"

/** The prefix the runner puts in front of every input it exports */
const PREFIX = "INPUT_"

/**
 * Reads an action input the way the runner exports it.
 * The runner uppercases the name and turns spaces into underscores, so a hyphen
 * survives as a hyphen: the `tap-token` input arrives as `INPUT_TAP-TOKEN`.
 * @param name the input name as action.yml spells it
 * @param env the environment to read, which a test can replace
 * @returns the trimmed value, or undefined when it is empty
 */
export function readInput(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const value = env[`${PREFIX}${name.replaceAll(" ", "_").toUpperCase()}`]
  return value && value.trim() !== "" ? value.trim() : undefined
}

/**
 * Reads and validates an owner/name repository input.
 * @param name the input name as action.yml spells it
 * @param env the environment to read, which a test can replace
 * @returns the repository, or undefined when the input is empty
 */
export function readRepository(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const value = readInput(name, env)
  return value === undefined ? undefined : checkRepository(value)
}

/**
 * Reads a boolean action input.
 * @param name the input name as action.yml spells it
 * @param env the environment to read, which a test can replace
 * @param fallback the value to use when the input is empty
 * @returns the parsed boolean
 */
export function readBoolean(name: string, env: NodeJS.ProcessEnv = process.env, fallback = false): boolean {
  const value = readInput(name, env)
  if (value === undefined) return fallback
  if (value.toLowerCase() === "true") return true
  if (value.toLowerCase() === "false") return false
  throw new Error(`the ${name} input must be true or false`)
}
