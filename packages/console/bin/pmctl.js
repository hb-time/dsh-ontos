#!/usr/bin/env node
/**
 * pmctl — ProgramMatter Console DSL command line.
 *
 * Usage:
 *   pmctl [options] '<script>'
 *   pmctl [options] -i                 # interactive REPL
 *   pmctl [options] --commands         # print the host command list
 *
 * Options:
 *   -u, --url <url>          console endpoint (default http://127.0.0.1:3080/pm-console)
 *   -t, --token <token>      bearer token (default: read $DSH_HOME/programmatter/console.token)
 *       --token-file <path>  explicit token file
 *   -a, --actor <actor>      human (default) | ai | system | automation | local-operator
 *   -s, --session <id>       session id forwarded as exec.session
 *       --dry                run writes with dryRun=true
 *   -j, --json               print raw JSON instead of rendered text
 *   -i, --interactive        interactive mode
 *       --commands           print the host command list and exit
 *   -h, --help               show this help
 *   -v, --version            print the version
 */

import { createInterface } from 'node:readline'
import { parseArgs } from 'node:util'

import { DEFAULT_URL, fetchCommands, runScript } from '../src/client.js'

const HELP = `pmctl — ProgramMatter Console DSL

Usage:
  pmctl [options] '<script>'      run one script (separate statements with ; or newlines)
  pmctl [options] -i              interactive REPL
  pmctl [options] --commands      print the host command list

Script example:
  pmctl 'status; ls kind:dsh/ui; get pm://dsh/ui/theme view=full'

Options:
  -u, --url <url>         console endpoint (default ${DEFAULT_URL})
  -t, --token <token>     bearer token (default: $DSH_HOME/programmatter/console.token)
      --token-file <path> token file to read
  -a, --actor <actor>     human | ai | system | automation | local-operator (default human)
  -s, --session <id>      session id forwarded as exec.session
      --dry               queue no writes (dryRun)
  -j, --json              print raw JSON
  -i, --interactive       interactive REPL
      --commands          print available commands and exit
  -h, --help              show this help
  -v, --version           print the version
`

function parse(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      url: { type: 'string', short: 'u' },
      token: { type: 'string', short: 't' },
      'token-file': { type: 'string' },
      actor: { type: 'string', short: 'a' },
      session: { type: 'string', short: 's' },
      dry: { type: 'boolean' },
      json: { type: 'boolean', short: 'j' },
      interactive: { type: 'boolean', short: 'i' },
      commands: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  })
  const options = { url: values.url ?? DEFAULT_URL, actor: values.actor ?? 'human' }
  if (values.token !== undefined) options.token = values.token
  if (values['token-file'] !== undefined) options.tokenFile = values['token-file']
  if (values.session !== undefined) options.sessionId = values.session
  if (values.dry === true) options.dryRun = true
  return { options, json: values.json === true, interactive: values.interactive === true, commands: values.commands === true, help: values.help === true, version: values.version === true, positionals }
}

function print(outcome, asJson) {
  if (asJson) {
    console.log(JSON.stringify(outcome, null, 2))
    return
  }
  if (typeof outcome.text === 'string' && outcome.text.length > 0) console.log(outcome.text)
  else if (outcome.ok === false) console.log(`ERR  ${outcome.code ?? 'ERROR'}  ${outcome.message ?? ''}`)
}

async function repl(options, asJson) {
  const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: 'pm> ' })
  console.log('ProgramMatter console — type a script, "help", or "exit".')
  rl.prompt()
  for await (const line of rl) {
    const script = line.trim()
    if (script === 'exit' || script === 'quit' || script === ':q') break
    if (script.length > 0) {
      try {
        print(await runScript(script, options), asJson)
      } catch (error) {
        console.log(`ERR  ${error.message}`)
      }
    }
    rl.prompt()
  }
  rl.close()
}

const parsed = parse(process.argv.slice(2))
if (parsed.help) { console.log(HELP); process.exit(0) }
if (parsed.version) { console.log('pmctl 0.2.0'); process.exit(0) }
if (parsed.commands) {
  try {
    const listing = await fetchCommands(parsed.options)
    if (parsed.json) {
      console.log(JSON.stringify(listing, null, 2))
    } else if (Array.isArray(listing?.commands)) {
      console.log(`endpoint: ${listing.endpoint ?? parsed.options.url}`)
      console.log(`actor:    ${listing.actor ?? 'human'}\n`)
      for (const command of listing.commands) console.log(`  ${command}`)
    } else {
      console.log(JSON.stringify(listing, null, 2))
    }
  } catch (error) { console.log(`ERR  ${error.message}`); process.exitCode = 1 }
  process.exit()
}
if (parsed.interactive) {
  await repl(parsed.options, parsed.json)
} else if (parsed.positionals.length > 0) {
  const script = parsed.positionals.join(' ')
  try {
    const outcome = await runScript(script, parsed.options)
    print(outcome, parsed.json)
    if (outcome.ok === false) process.exitCode = 1
  } catch (error) {
    console.log(`ERR  ${error.message}`)
    process.exitCode = 1
  }
} else {
  console.log(HELP)
  process.exitCode = 1
}
