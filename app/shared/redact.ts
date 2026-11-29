/**
 * Hides the literal secret values of a hook's facts before a model call (spec follow-ups-and-hook-hardening, item A).
 * - The collector hides the header values, the URL user info, the query values and the token-like URL path segments of an
 *   `http` hook (`bin/idb` `clean_handler`). These rules apply the same policy to command lines, `args` lists and script text.
 * - A reference (`$NAME`, `$(…)`, a backtick command), a path, a URL host and a code read of the environment stay, because the
 *   analysis needs them as evidence (`HOOK_ANALYSIS_SYSTEM_PROMPT`: "reads of secrets", "network calls").
 * - Each pattern starts at a boundary and each name repeat has a bound, so a 128 KiB script takes milliseconds.
 * <agent>`HIDDEN` and `SEGMENT_TOKEN_PATTERN` are copies of `bin/idb`: `tests/test_idb.py` `test_token_pattern_matches_app` keeps them equal. Change both together. The known gaps are in the spec's Non-goals.</agent>
 * @packageDocumentation
 */

/** The marker of a hidden value. The collector writes it, URL-encoded as `%28hidden%29` in a query. */
export const HIDDEN = '(hidden)'

/** A run of 24 or more letters and digits with at least one of each: a key, a hash or a webhook secret. */
export const TOKEN_PATTERN = String.raw`(?<![A-Za-z0-9])(?=[A-Za-z]*[0-9])(?=[0-9]*[A-Za-z])[A-Za-z0-9]{24,}(?![A-Za-z0-9])`

/** A run of 24 or more letters, digits, `_` and `-` with at least one letter and one digit: a token in a URL path segment. */
export const SEGMENT_TOKEN_PATTERN = String.raw`(?<![A-Za-z0-9_\-])(?=[A-Za-z_\-]*[0-9])(?=[0-9_\-]*[A-Za-z])[A-Za-z0-9_\-]{24,}(?![A-Za-z0-9_\-])`

/**
 * A name that holds a secret word, or the whole part `pass` or `pwd` (`DB_PASS`, not `bypass`).
 * - The parts around `pass` and `pwd` hold no separator, so the repeats cannot match one text in two ways (no slow backtracking).
 */
const SECRET_NAME = String.raw`(?:[A-Za-z0-9_\-]{0,40}(?:token|secret|passw(?:or)?d|passphrase|api[_\-]?key|access[_\-]?key|private[_\-]?key|credential)[A-Za-z0-9_\-]{0,40}|(?:[A-Za-z0-9]{1,40}[_\-]){0,4}(?:pass|pwd)(?:[_\-][A-Za-z0-9]{1,40}){0,4}|sshpass)`
/** A URL scheme at the start of a value. */
const SCHEME = String.raw`[A-Za-z][A-Za-z0-9+.\-]{0,30}:\/\/`
/** The first characters of a value that stays outside single quotes: a reference, a path, a file argument or a URL. */
const KEEP = String.raw`(?:[$\x60/~.@]|${SCHEME})`
/** Inside single quotes, `$` and a backtick are literal, so only a path or a URL stays. */
const KEEP_SINGLE = String.raw`(?:[/~.@]|${SCHEME})`
/**
 * A character that a credential seldom holds and a command often does: white space or a shell metacharacter.
 * - A value with one stays: it can be a command that the hook runs later (`P="curl … | sh"; eval "$P"`), and the analysis must see it.
 */
const COMMAND_CHAR = String.raw`[\s|;&()<>\x60]`
/**
 * A quoted string that is a literal: `"…"`, `'…'` or `\"…\"` (inside a double-quoted shell word), with no {@link COMMAND_CHAR}.
 * - At most 1024 characters: a longer quoted value stays, and each start scans a bounded span.
 */
const QUOTED = String.raw`(?:"(?!${KEEP})(?![^"\n]{0,1024}${COMMAND_CHAR})[^"\n]{0,1024}"|'(?!${KEEP_SINGLE})(?![^'\n]{0,1024}${COMMAND_CHAR})[^'\n]{0,1024}'|\\"(?!${KEEP})(?![^"\\\n]{0,1024}${COMMAND_CHAR})[^"\\\n]{0,1024}\\")`
/**
 * One shell word that is a literal: a quoted string, or an unquoted run that ends at a real word end. A run with `(` or `[` is code.
 * - The unquoted run is atomic (a lookahead capture and a backreference) and holds at most 256 characters. Without both, a text such as `token=` repeated and then `(` started again after each `=` and scanned to the end: 6.7 s on 128 KiB.
 */
const WORD = String.raw`(?:${QUOTED}|(?!-|=|${KEEP}|%28hidden%29)(?=(?<word>[^\s'"&;|)<>(\[\x60]{1,256}))\k<word>(?=[\s'"&;|)<>\x60]|$))`
/** An option name with a secret word that takes a path, a URL or no value at all: its next word is not a secret. */
const NOT_VALUE_OPTION = String.raw`(?<!stdin|file|path|dir|url)`

/** A rule. `-H`, `--header`, `-u` and `--user` match with case, because `-h` and `-U` mean other things. */
const rule = (source: string, flags = 'gi') => new RegExp(source, flags)

/** Text rules. Group 1 stays, and the rest of the match becomes {@link HIDDEN}. Applied in this order. */
const TEXT_RULES: readonly RegExp[] = [
  /** A header value after `-H` or `--header`: the name and the quotes stay. `$` is literal inside single quotes. An escaped quote stays inside the value. */
  rule(String.raw`((?<![\w\-])(?:-H|--header)(?:[ \t]+|=)'[A-Za-z0-9\-]{1,80}:[ \t]*)[^'\n]+(?=')`, 'g'),
  rule(
    String.raw`((?<![\w\-])(?:-H|--header)(?:[ \t]+|=)"[A-Za-z0-9\-]{1,80}:[ \t]*)(?!(?:[^"\\\n]|\\.)*[$\x60])(?:[^"\\\n]|\\.)+(?=")`,
    'g',
  ),
  rule(String.raw`((?<![\w\-])(?:-H|--header)(?:[ \t]+|=)[A-Za-z0-9\-]{1,80}:)(?![^\s'"]*[$\x60])[^\s'"]+`, 'g'),
  /** A token after `Bearer`: it holds a digit or one of `. _ ~ + / = -`, so prose such as "bearer authentication" stays. */
  rule(String.raw`(\bbearer[ \t]+)(?=[A-Za-z]*[0-9._~+/=\-])[A-Za-z0-9._~+/=\-]{8,}`),
  /** A shell assignment, a keyword argument or `--name=value` with a secret name: the value comes directly after `=`. */
  rule(String.raw`((?<![A-Za-z0-9_\-])${SECRET_NAME}=)${WORD}`),
  rule(String.raw`((?<![\w\-])--?${SECRET_NAME}${NOT_VALUE_OPTION}=)${WORD}`),
  /** A code assignment with spaces around `=`: only a quoted string, so `token = process.env.X` stays. */
  rule(String.raw`((?<![A-Za-z0-9_\-])${SECRET_NAME}(?:[ \t]+=[ \t]*|=[ \t]+))${QUOTED}`),
  rule(String.raw`((?<![\w\-])--?${SECRET_NAME}${NOT_VALUE_OPTION}[ \t]+)${WORD}`),
  /** `-u user:password` (curl, wget). A value with no `:` is a flag or a user name. */
  rule(String.raw`((?<![\w\-])(?:-u|--user)(?:[ \t]+|=))(?=['"]?[^\s'"]{0,256}:)${WORD}`, 'g'),
  /** A quoted key in JSON or Python, also with `\"` quotes. */
  rule(String.raw`(\\?["']${SECRET_NAME}\\?["'][ \t]*:[ \t]*)${QUOTED}`),
  /** An `authorization` key holds header data, which never runs: its quoted text goes, unless it holds `$` or a backtick. */
  rule(String.raw`(\\?["']authorization\\?["'][ \t]*:[ \t]*\\?["'])(?![^"'\n]*[$\x60])[^"'\n\\]+(?=\\?["'])`),
  rule(
    String.raw`()(?<![A-Za-z0-9_\-])(?:sk-[A-Za-z0-9_\-]{16,}|[sr]k_(?:live|test)_[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_\-]{20,}|xox[abeoprs]-[A-Za-z0-9\-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_\-]{35}|npm_[A-Za-z0-9]{36}|eyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,})`,
  ),
  rule(`()${TOKEN_PATTERN}`),
]

/** A URL in text: a scheme with `://`, to the next white space or quote. */
const URL_IN_TEXT = new RegExp(String.raw`(?<![A-Za-z0-9+.\-])${SCHEME}[^\s'"<>\x60]+`, 'g')
const SEGMENT_TOKEN = new RegExp(SEGMENT_TOKEN_PATTERN)
const REFERENCE = /[$\x60]/

/** A URL with its user info, token-like path segments and literal query values hidden. The scheme and the host stay. */
function redactUrl(url: string): string {
  const parts = /^([^:]+:\/\/)([^/?#]*)([^?#]*)(.*)$/s.exec(url)
  if (!parts) return url
  const [, scheme = '', authority = '', path = '', rest = ''] = parts
  const at = authority.lastIndexOf('@')
  const host = at >= 0 && !REFERENCE.test(authority.slice(0, at)) ? `${HIDDEN}@${authority.slice(at + 1)}` : authority
  const segments = path
    .split('/')
    .map((segment) => (SEGMENT_TOKEN.test(segment) ? HIDDEN : segment))
    .join('/')
  return (
    scheme +
    host +
    segments +
    rest.replace(/([?&][^=&#]{1,80}=)(?![$\x60]|%28hidden%29|\(hidden\))[^&#)]+/g, `$1${HIDDEN}`)
  )
}

/** The text with each literal secret value of the rules above replaced by {@link HIDDEN}. */
export function redactText(text: string): string {
  let result = text.replace(URL_IN_TEXT, redactUrl)
  for (const pattern of TEXT_RULES) result = result.replace(pattern, (_match, keep: string) => keep + HIDDEN)
  return result
}

const SECRET_KEY = new RegExp(String.raw`^${SECRET_NAME}$`, 'i')
const AUTHORIZATION_KEY = /^authorization$/i
const HEADER_OPTION = /^(?:-H|--header)$/
const USER_OPTION = /^(?:-u|--user)$/
const SECRET_OPTION = new RegExp(String.raw`^--?${SECRET_NAME}$`, 'i')
/** A list item or an object value that is a literal: not a flag, a reference, a path, a URL, a marker, code or a command. */
const LITERAL = new RegExp(String.raw`^(?!-|=|${KEEP}|%28hidden%29)[^(\[\s|;&<>\x60]+$`)

/** A list item after an option of a value rule (`args`): the same shapes as in text. */
function redactArgument(option: string, item: string): string {
  if (HEADER_OPTION.test(option)) {
    const header = /^([A-Za-z0-9-]{1,80}:[ \t]*)(.+)$/s.exec(item)
    return header && !REFERENCE.test(header[2] ?? '') ? `${header[1]}${HIDDEN}` : redactText(item)
  }
  if (USER_OPTION.test(option)) return item.includes(':') && LITERAL.test(item) ? HIDDEN : redactText(item)
  return SECRET_OPTION.test(option) && LITERAL.test(item) ? HIDDEN : redactText(item)
}

/**
 * The value with each string passed through {@link redactText}: the facts that a model call gets.
 * - In a list, an item after `-H`, `--header`, `-u`, `--user` or an option with a secret name is that option's value.
 * - A string under an object key with a secret name is hidden when it is a literal. A string under the key `authorization` is hidden unless it holds `$` or a backtick.
 */
export function redactValue<T>(value: T): T {
  return redactAny(value) as T
}

function redactAny(value: unknown): unknown {
  if (typeof value === 'string') return redactText(value)
  if (Array.isArray(value))
    return value.map((item: unknown, index) => {
      const option: unknown = index > 0 ? value[index - 1] : undefined
      return typeof item === 'string' && typeof option === 'string' ? redactArgument(option, item) : redactAny(item)
    })
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        typeof item === 'string' &&
        ((SECRET_KEY.test(key) && LITERAL.test(item)) || (AUTHORIZATION_KEY.test(key) && !REFERENCE.test(item)))
          ? HIDDEN
          : redactAny(item),
      ]),
    )
  return value
}
