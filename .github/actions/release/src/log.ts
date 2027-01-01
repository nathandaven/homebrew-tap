/** The shortest secret worth hiding, below this a blank would hide ordinary words */
const MIN_SECRET_LENGTH = 6

/** What a logger needs to know */
export interface LoggerOptions {
  secrets?: (string | undefined)[]
  write?: (line: string) => void
}

/**
 * Blanks every secret in a line, so a token never reaches a log.
 * @param line the line to clean
 * @param secrets the tokens to blank out
 * @returns the line with each secret replaced
 */
export function redact(line: string, secrets: (string | undefined)[]): string {
  return secrets
    .filter((secret): secret is string => typeof secret === "string" && secret.length >= MIN_SECRET_LENGTH)
    .reduce((clean, secret) => clean.split(secret).join("***"), line)
}

/**
 * Builds a logger that hides secrets and writes one line at a time.
 * @param options the secrets to hide and the sink to write to
 * @returns the logger
 */
export function createLogger({
  secrets = [],
  write = (line: string) => process.stderr.write(`${line}\n`),
}: LoggerOptions = {}): (line: string) => void {
  return (line: string) => write(redact(line, secrets))
}
