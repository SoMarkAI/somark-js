import { Command } from 'commander'
import chalk from 'chalk'
import * as fs from 'fs'
import ora from 'ora'
import { tr } from '../../auth/locale.js'
import { InvalidParamError } from '../../errors.js'
import {
  normalizeSaveFormats,
  planOutput,
  type ElementFormats,
  type OutputPlan,
  type ParseResponse,
} from '../../models.js'
import { examples } from '../help.js'
import { resolveCliFileInputs } from '../../resources/parse-core.js'
import { somarkContext, type CommandContext } from '../context.js'

export function registerParseCommand(program: Command, ctx: CommandContext = somarkContext): void {
  const name = ctx.command
  program
    .command('parse [files...]')
    .description('Parse a document')
    .option('--formats <formats>', 'Output formats (comma-separated): md,markdown,json,zip', 'md')
    .option('--out <path>', 'Output file path')
    .option('--file-list <path>', 'Text file with one document path per line')
    .option('--image-fmt <mode>', 'Image return mode: url|base64|file|none', 'url')
    .option('--formula-fmt <fmt>', 'Formula format: latex|mathml|ascii')
    .option('--table-fmt <fmt>', 'Table format: markdown|html|image')
    .option('--cs-fmt <fmt>', 'Chemical structure format: image')
    .option('--title-levels', 'Enable title level recognition')
    .option('--cross-page-text', 'Enable text cross-page merge')
    .option('--cross-page-table', 'Enable table cross-page merge')
    .option('--no-inline-image', 'Disable inline images')
    .option('--no-table-image', 'Disable table images')
    .option('--no-image-understanding', 'Disable image understanding')
    .option('--keep-header-footer', 'Keep headers and footers')
    .option('--page-rotate', 'Turn sideways or upside-down pages upright before parsing')
    .option('--word-tracing', 'Return character-level coordinates (chars) in the JSON output')
    .option('--async', 'Submit async task only')
    .option('--task-id <id>', 'Query/wait for existing task')
    .option('--wait', 'Wait for async task (use with --task-id)')
    .option('--verbose', 'Verbose output')
    .addHelpText('after', examples(
      `${name} parse document.pdf --formats md,json --out parsed/`,
      `${name} parse a.pdf b.pdf --out parsed/`,
      `${name} parse --file-list files.txt --out parsed/`,
      `${name} parse document.pdf --word-tracing`,
      `${name} parse document.pdf --async`,
      `${name} parse --task-id TASK_ID --wait`,
    ))
    .action(async (filesArg: string[] | undefined, opts: Record<string, unknown>, cmd: Command) => {
      let formats = normalizeSaveFormats(opts.formats as string)
      if (opts.wordTracing && !formats.includes('json')) {
        // `chars` only exists in JSON. With the default format and a single output, JSON replaces Markdown.
        const out = opts.out as string | undefined
        const jsonOnly = cmd.getOptionValueSource('formats') === 'default' && (!out || out.toLowerCase().endsWith('.json'))
        formats = jsonOnly ? ['json'] : [...formats, 'json']
      }
      const extractConfig = {
        enableTitleLevelRecognition: !!opts.titleLevels,
        enableTextCrossPage: !!opts.crossPageText,
        enableTableCrossPage: !!opts.crossPageTable,
        enableInlineImage: opts.inlineImage !== false,
        enableTableImage: opts.tableImage !== false,
        enableImageUnderstanding: opts.imageUnderstanding !== false,
        keepHeaderFooter: !!opts.keepHeaderFooter,
        enableWordTracing: !!opts.wordTracing,
        enablePageRotate: opts.pageRotate ? true : undefined,
      }
      const elementFormats = {
        image: opts.imageFmt as string | undefined,
        formula: opts.formulaFmt as string | undefined,
        table: opts.tableFmt as string | undefined,
        cs: opts.csFmt as 'image' | undefined,
      } as ElementFormats
      const files = collectInputFiles(filesArg ?? [], opts.fileList as string | undefined)
      const isBatch = files.length > 1 || opts.fileList !== undefined

      try {
        const client = await ctx.makeClient(cmd, 'parse')
        if (files.length) {
          const missing = files.filter(file => !fs.existsSync(file))
          if (missing.length) throw new InvalidParamError(`File not found: ${missing.join(', ')}`)
          await ctx.checkFiles?.(files, cmd)
        }
        if (opts.taskId) {
          const task = client.parser.task(opts.taskId as string)
          if (opts.wait) {
            const stdoutMode = opts.out === undefined && formats.length === 1
            let response: ParseResponse
            if (stdoutMode) {
              response = await task.wait()
            } else {
              const spinner = ora(`Waiting for task ${opts.taskId}...`).start()
              response = await task.wait()
              spinner.succeed('Done')
            }
            requireFormats(response, formats)
            response.sourceFileName = response.sourceFileName ?? task.fileName
            const outputPlan = planOutput(response.sourceFileName ?? 'output', opts.out as string | undefined, formats, { allowStdout: true })
            if (outputPlan.stdout) {
              process.stdout.write(response.contentForFormat(formats[0]))
              return
            }
            await saveOutputPlan(response, outputPlan)
            for (const output of planPaths(outputPlan)) console.log(`Output saved: ${output}`)
            console.log(`Task ID: ${response.taskId}, Pages: ${response.pages}`)
          } else {
            await task.refresh()
            console.log(`Task ${opts.taskId}: status=${task.status}`)
          }
          return
        }

        if (opts.async) {
          if (!files.length) { console.error(chalk.red('File argument required for async mode')); process.exit(3) }
          if (isBatch) {
            const spinner = ora('Submitting tasks...').start()
            const tasks = await client.parser.create({ file: files, formats, elementFormats, extractConfig })
            spinner.succeed('Done')
            renderBatchResults(files, tasks, { asyncMode: true, formats, out: opts.out as string | undefined, verbose: !!opts.verbose })
            return
          }
          const file = files[0]
          const task = await client.parser.create({ file, formats, elementFormats, extractConfig })
          console.log(`Task submitted: ${task.id}`)
          console.log(`Status: ${task.status}`)
          console.log(`\nTo retrieve results later:`)
          console.log(`  ${retrieveCommand(name, task.id, formats, opts.out as string | undefined)}`)
          return
        }

        if (!files.length) { console.error(chalk.red('File argument required')); process.exit(3) }
        if (isBatch) {
          validateBatchOutput(opts.out as string | undefined, formats)
          const spinner = ora('Parsing files...').start()
          const responses = await client.parser.parse({ file: files, formats, elementFormats, extractConfig })
          spinner.succeed('Done')
          await saveBatchOutputs(files, responses, opts.out as string | undefined, formats)
          renderBatchResults(files, responses, { asyncMode: false, formats, out: opts.out as string | undefined, verbose: !!opts.verbose })
          return
        }

        const file = files[0]
        const outputPlan = planOutput(file, opts.out as string | undefined, formats, { allowStdout: true })
        if (outputPlan.stdout) {
          const response = await client.parser.parse({ file, formats, elementFormats, extractConfig })
          process.stdout.write(response.contentForFormat(formats[0]))
          return
        }
        const spinner = ora(`Parsing ${file}...`).start()
        const response = await client.parser.parse({ file, formats, elementFormats, extractConfig })
        spinner.succeed(chalk.green(`Done in ${response.pages} pages`))
        await saveOutputPlan(response, outputPlan)
        for (const output of planPaths(outputPlan)) console.log(`Output saved: ${output}`)
        if (opts.verbose) console.log(`Task ID: ${response.taskId}`)
      } catch (err) {
        const e = err as Error
        console.error(chalk.red(`✗ ${e.message}`))
        const hint = ctx.hintFor?.(err)
        if (hint) console.error(hint)
        process.exit(ctx.parseExitCode(err))
      }
    })
}

/** The command that gets the result of a submitted task. It asks for the formats the task was submitted with: a task has no others. */
function retrieveCommand(name: string, taskId: string, formats: string[], out: string | undefined): string {
  const parts = [name, 'parse', '--task-id', taskId, '--wait']
  if (formats.join() !== 'md') parts.push('--formats', formats.join(','))
  if (out) parts.push('--out', /\s/.test(out) ? `"${out}"` : out)
  else if (formats.length > 1) parts.push('--out', '<existing-folder>')
  return parts.join(' ')
}

/** A format the task was not submitted with is missing from its result. An empty page is an empty string, so it passes. */
function requireFormats(response: ParseResponse, formats: string[]): void {
  const outputs: Record<string, unknown> = { md: response.md, json: response.jsonOutput, zip: response.zipUrl }
  const has = (format: string): boolean => outputs[format] !== undefined && outputs[format] !== null
  const missing = formats.filter(format => !has(format))
  if (!missing.length) return
  const available = Object.keys(outputs).filter(has).join(',')
  throw new InvalidParamError(available
    ? tr(
      `这个任务没有 ${missing.join(',')} 格式的结果，提交时要的是 ${available}。请加上 --formats ${available}`,
      `This task has no ${missing.join(',')} output. It was submitted for ${available}. Add --formats ${available}`,
    )
    : tr('这个任务没有返回任何结果', 'This task returned no output'))
}

function collectInputFiles(files: string[], fileList?: string): string[] {
  try {
    return resolveCliFileInputs(files, fileList).files
  } catch (err) {
    console.error(chalk.red(`✗ ${(err as Error).message}`))
    process.exit(3)
  }
}

export function resolveOutputPaths(source: string, out: string | undefined, formats: string[], allowStdout: boolean): string[] {
  return planPaths(planOutput(source, out, formats, { allowStdout }))
}

export function validateBatchOutput(out?: string, formats: string[] = ['md']): void {
  planOutput('output', out, formats, { batch: true })
}

function planPaths(plan: OutputPlan): string[] {
  return plan.targets.flatMap(target => target.path ? [target.path] : [])
}

async function saveOutputPlan(response: ParseResponse, plan: OutputPlan): Promise<void> {
  for (const target of plan.targets) {
    if (!target.stdout && target.path) await response.save(target.path, target.format)
  }
}

async function saveBatchOutputs(files: string[], responses: ParseResponse[], out: string | undefined, formats: string[]): Promise<void> {
  await Promise.all(responses.map((response, index) => saveOutputPlan(response, planOutput(files[index], out, formats, { batch: true }))))
}

function renderBatchResults(
  files: string[],
  items: Array<ParseResponse | { id: string }>,
  opts: { asyncMode: boolean; formats: string[]; out?: string; verbose: boolean },
): void {
  console.log(`Files: ${files.length}`)
  console.table(items.map((item, index) => {
    const file = files[index]
    const outputOrTask = opts.asyncMode
      ? (item as { id: string }).id
      : outputLabel(file, item as ParseResponse, opts)
    return {
      '#': index + 1,
      file,
      exists: 'yes',
      status: opts.asyncMode ? 'submitted' : 'success',
      outputOrTask,
      error: '',
    }
  }))
  console.log(`Summary: total=${items.length} success=${items.length} failed=0`)
}

function outputLabel(
  file: string,
  response: ParseResponse,
  opts: { formats: string[]; out?: string; verbose: boolean },
): string {
  const output = planPaths(planOutput(file, opts.out, opts.formats, { batch: true })).join(', ')
  return opts.verbose && response.taskId ? `${output} task=${response.taskId}` : output
}
