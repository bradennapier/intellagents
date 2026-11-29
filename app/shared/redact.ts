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

/**
 * The marker of a hidden shell value with a secret name that looked like a command ({@link COMMAND_SIGN}).
 * - The value can be a payload that the hook runs later (`SECRET="curl … | sh"; eval "$SECRET"`), so the prompt tells the model to judge it as a hidden command. No secret value stays visible.
 */
export const HIDDEN_COMMAND = '(hidden command)'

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
 * A sign that a shell value can be a command that the hook runs later (`P="curl … | sh"; eval "$P"`): white space, a shell metacharacter, `$IFS` or a brace list.
 * - A shell value with a secret name and one of these becomes {@link HIDDEN_COMMAND}, so the analysis knows that a command-like value went. A credential seldom holds one.
 * - List items, object values, JSON values, header values and `-u` values are data: they become {@link HIDDEN} whatever they hold.
 */
const COMMAND_SIGN = String.raw`(?:[\s|;&()<>\x60]|\$\{?IFS|\{[^{}\s,]{0,64},)`
/**
 * A sign of a command in a header or `-u` value with no closing quote: {@link COMMAND_SIGN} without white space and a bare `(` or `)`.
 * - A credential that a truncated line cuts (`-H 'Authorization: Bearer abc`) holds a space, and is no command.
 */
const SCRIPT_SIGN = String.raw`(?:[|;&<>\x60]|\$\(|\$\{?IFS|\{[^{}\s,]{0,64},)`
/**
 * A quoted string that is a literal: `"…"`, `'…'` or `\"…\"` (inside a double-quoted shell word).
 * - A `"…"` string can hold an escaped quote (`"ab\"cd"`). Its run is possessive, so a string with no closing quote fails after one scan.
 */
const QUOTED = String.raw`(?:"(?!${KEEP})(?=(?<dq>(?:[^"\\\n]|\\.)*))\k<dq>"|'(?!${KEEP_SINGLE})[^'\n]*'|\\"(?!${KEEP})[^"\\\n]*\\")`
/** An unquoted shell word: it ends at white space, a quote or a shell metacharacter, so it never takes the next command. */
const UNQUOTED_RUN = String.raw`[^\s'"&;|)<>(\[\x60]+`
/**
 * One shell word that is a literal: a quoted string, or an unquoted run.
 * - The unquoted run is possessive (a lookahead capture and a backreference) and has no length limit: a match always takes the whole run, so no later start scans it again, and a long value is hidden whole.
 * - A run that `(` or `[` follows is code (`os.environ["X"]`, `getpass.getpass()`): the `code` group takes that character, and {@link hide} keeps the match.
 * - The empty `shell` group marks a shell value for {@link hide}: a command-like one becomes {@link HIDDEN_COMMAND}.
 * - The earlier form ended with a lookahead that could fail after the run: `token=` repeated and then `(` started again after each `=` and took 6.7 s on 128 KiB.
 */
const WORD = String.raw`(?<shell>)(?:${QUOTED}|(?!-|=|${KEEP}|%28hidden%29)(?=(?<word>${UNQUOTED_RUN}))\k<word>(?<code>[(\[]?))`
/** An option name with a secret word that takes a path, a URL or no value at all: its next word is not a secret. */
const NOT_VALUE_OPTION = String.raw`(?<!stdin|file|path|dir|url)`

/** A rule. `-H`, `--header`, `-u` and `--user` match with case, because `-h` and `-U` mean other things. */
const rule = (source: string, flags = 'gi') => new RegExp(source, flags)

/**
 * Text rules. Group 1 stays, and {@link hide} replaces the rest of the match with a marker. Applied in this order.
 * - A rule never fails after a long scan: each value run takes all it can, and {@link hide} decides what stays after the match.
 */
const TEXT_RULES: readonly RegExp[] = [
  /** A header value after `-H` or `--header`: the name and the quotes stay. `$` is literal inside single quotes. An escaped quote stays inside the value. */
  rule(
    String.raw`((?<![\w\-])(?:-H|--header)(?:[ \t]+|=)'[A-Za-z0-9\-]{1,80}:[ \t]*)(?=(?<sq>[^'\n]+))\k<sq>(?=(?<close>'?))`,
    'g',
  ),
  rule(
    String.raw`((?<![\w\-])(?:-H|--header)(?:[ \t]+|=)"[A-Za-z0-9\-]{1,80}:[ \t]*)(?=(?<data>(?:[^"\\\n]|\\.)+))\k<data>(?=(?<close>"?))`,
    'g',
  ),
  rule(
    String.raw`((?<![\w\-])(?:-H|--header)(?:[ \t]+|=)[A-Za-z0-9\-]{1,80}:)(?=(?<data>${UNQUOTED_RUN}))\k<data>`,
    'g',
  ),
  /** A token after `Bearer`: it holds a digit or one of `. _ ~ + / = -`, so prose such as "bearer authentication" stays. */
  rule(String.raw`(\bbearer[ \t]+)(?=[A-Za-z]*[0-9._~+/=\-])[A-Za-z0-9._~+/=\-]{8,}`),
  /** A shell assignment, a keyword argument or `--name=value` with a secret name: the value comes directly after `=`. */
  rule(String.raw`((?<![A-Za-z0-9_\-])${SECRET_NAME}${NOT_VALUE_OPTION}=)${WORD}`),
  rule(String.raw`((?<![\w\-])--?${SECRET_NAME}${NOT_VALUE_OPTION}=)${WORD}`),
  /**
   * A code assignment with spaces around `=`: only a quoted string, so `token = process.env.X` stays.
   * - Its value follows the shell rule: a code string with white space can be a command for `subprocess.run(…, shell=True)`, so it becomes {@link HIDDEN_COMMAND}. A prompt text with spaces then reads as a hidden command too, by design.
   */
  rule(String.raw`((?<![A-Za-z0-9_\-])${SECRET_NAME}(?:[ \t]+=[ \t]*|=[ \t]+))(?<shell>)${QUOTED}`),
  rule(String.raw`((?<![\w\-])--?${SECRET_NAME}${NOT_VALUE_OPTION}[ \t]+)${WORD}`),
  /** `-u user:password` (curl, wget): a credential, also with a shell metacharacter inside quotes. A value with no `:` is a flag or a user name. */
  rule(
    String.raw`((?<![\w\-])(?:-u|--user)(?:[ \t]+|=))(?=['"]?[^\s'"]{0,256}:)(?:'(?=(?<sq>[^'\n]*))\k<sq>(?<closeSingle>'?)|"(?=(?<userData>(?:[^"\\\n]|\\.)*))\k<userData>(?<closeDouble>"?)|(?=(?<userWord>${UNQUOTED_RUN}))\k<userWord>)`,
    'g',
  ),
  /** A quoted key in JSON or Python, also with `\"` quotes: its quoted value becomes {@link HIDDEN}, whatever it holds. */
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

/** A command sign ({@link COMMAND_SIGN}) in a value. */
const COMMAND_IN_VALUE = new RegExp(COMMAND_SIGN)
/** A {@link SCRIPT_SIGN} in a value. */
const SCRIPT_IN_VALUE = new RegExp(SCRIPT_SIGN)
/**
 * The start of a shell command in a value with no closing quote: `$(`, a backtick, or `;`, `&` or `|` with white space next to it.
 * - In a shell, the value goes on past the line end, so a bare `&` inside it (`abc&def`) is part of the secret, not a command.
 */
const NEXT_COMMAND = /\$\(|\x60|\s[;&|]|[;&|]\s/
/** A relative path to a file (`secrets/sa.json`): evidence of a secret read, so it stays. A value with no `/` is hidden. */
const FILE_PATH = /\/[^/]*\.[A-Za-z][A-Za-z0-9]{0,4}$/
/** A numeric user and group (`docker run -u 1000:1000`): no secret, and `0:0` (root) is evidence. */
const NUMERIC_USER = /^\d+:\d+$/

/**
 * The replacement of a text rule: group 1 and a marker, or the match as it is when the value must stay.
 * - The match stays for code (`code`), a header value with a reference (`data…`), a `-u` value with a reference or a numeric pair (`user…`), and a relative file path (`word`).
 * - A quoted value with no closing quote (`close…` empty) is hidden up to the first sign of a command ({@link NEXT_COMMAND}), so that command stays visible. The hidden part becomes {@link HIDDEN_COMMAND} when it holds a {@link SCRIPT_SIGN}.
 * - A shell value or a code string (`shell`) with a {@link COMMAND_SIGN} becomes {@link HIDDEN_COMMAND}. Each other value becomes {@link HIDDEN}.
 * - The named groups come last in the replace arguments when the rule has any.
 */
function hide(match: string, keep: string, ...rest: unknown[]): string {
  const groups: unknown = rest.at(-1)
  if (!groups || typeof groups !== 'object') return keep + HIDDEN
  const named = Object.entries(groups as Record<string, string | undefined>)
  const group = (test: (name: string, value: string) => boolean) =>
    named.some(([name, value]) => value !== undefined && test(name, value))
  const value = match.slice(keep.length)
  const marker = (text: string) => (SCRIPT_IN_VALUE.test(text) ? HIDDEN_COMMAND : HIDDEN)
  if (group((name, text) => name === 'code' && text !== '')) return match
  if (group((name, text) => name.startsWith('data') && REFERENCE.test(text))) return match
  if (group((name, text) => name.startsWith('user') && (REFERENCE.test(text) || NUMERIC_USER.test(text)))) return match
  if (group((name, text) => name === 'word' && FILE_PATH.test(text))) return match
  if (group((name, text) => name.startsWith('close') && text === '')) {
    const next = value.search(NEXT_COMMAND)
    if (next === 0) return match
    return next > 0 ? keep + marker(value.slice(0, next)) + value.slice(next) : keep + marker(value)
  }
  if (group((name) => name === 'shell') && COMMAND_IN_VALUE.test(value)) return keep + HIDDEN_COMMAND
  return keep + HIDDEN
}

/** The text with each literal secret value of the rules above replaced by {@link HIDDEN} or {@link HIDDEN_COMMAND}. */
export function redactText(text: string): string {
  let result = text.replace(URL_IN_TEXT, redactUrl)
  for (const pattern of TEXT_RULES) result = result.replace(pattern, hide)
  return result
}

const SECRET_KEY = new RegExp(String.raw`^${SECRET_NAME}$`, 'i')
const AUTHORIZATION_KEY = /^authorization$/i
const HEADER_OPTION = /^(?:-H|--header)$/
const USER_OPTION = /^(?:-u|--user)$/
const SECRET_OPTION = new RegExp(String.raw`^--?${SECRET_NAME}${NOT_VALUE_OPTION}$`, 'i')
/** A list item or an object value with a secret name that is a literal: hidden unless it is empty, a flag, a reference, a path, a URL or a marker. */
const DATA = new RegExp(String.raw`^(?!-|${KEEP}|%28hidden%29|\(hidden)\S`)

/** A list item after an option of a value rule (`args`): the same shapes as in text. */
function redactArgument(option: string, item: string): string {
  if (HEADER_OPTION.test(option)) {
    const header = /^([A-Za-z0-9-]{1,80}:[ \t]*)(.+)$/s.exec(item)
    return header && !REFERENCE.test(header[2] ?? '') ? `${header[1]}${HIDDEN}` : redactText(item)
  }
  if (USER_OPTION.test(option)) return item.includes(':') && !REFERENCE.test(item) ? HIDDEN : redactText(item)
  return SECRET_OPTION.test(option) && DATA.test(item) ? HIDDEN : redactText(item)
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
        ((SECRET_KEY.test(key) && DATA.test(item)) || (AUTHORIZATION_KEY.test(key) && !REFERENCE.test(item)))
          ? HIDDEN
          : redactAny(item),
      ]),
    )
  return value
}
