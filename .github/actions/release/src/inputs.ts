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
