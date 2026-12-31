import { CLAUDE_CODE_SYSTEM_PROMPT, createAnthropicClient } from './anthropic.js'
import { estimateTokens, shareChars, type Config } from './config.js'
import { buildLedgerPrompt, trimLedger } from './ledger-format.js'
import { maskMessage, renderMessage, safeSlicePrefix } from './mask.js'
import type { ArchivedMessage } from './types.js'

export { buildLedgerPrompt, trimLedger } from './ledger-format.js'

export const LEDGER_SYSTEM_PROMPT = `You maintain the state ledger of a long Claude Code session whose older turns are being moved out of the live context into an archive.

The ledger is a STATE document, not a history. Rewrite it so it reflects the session as of the newest history you are given. Use exactly these sections:

## Goal
## Constraints and preferences   (initial and later user constraints, preferences, corrections, and vetoes)
## Decisions                     (what was chosen and WHY; mark replaced ones "SUPERSEDED by #seq")
## Dead ends                     (failed approaches, rejected actions, permission or hook denials, user interruptions, and review blocks)
## Current state                 (what exists now: files, branches, services, test status)
## Open items

Rules:
- Every bullet cites the archive seq numbers it rests on, like (#412) or (#400-415).
- Keep facts exact: names, paths, commands, error strings, numbers. Never round or paraphrase them.
- Do not invent anything the history does not show. If something is unclear, say so.
- Under Constraints and preferences, label user constraints [USER] and preserve them verbatim or in the user's own terms, including mid-session corrections and vetoes. Label agent inferences [AGENT] and keep them distinct from user instructions. Never drop a user constraint unless the user explicitly withdraws or supersedes it. Mark the old constraint "SUPERSEDED by #seq" using the user's withdrawal or replacement seq.
- Under Dead ends, record what failed, was rejected, or was blocked, why, and at which #seq, so the next assistant can avoid repeating it. Carry these entries forward.
- Order Constraints and preferences and Dead ends oldest first so the latest entries survive budget trimming.
- Drop stale state and resolved open items. Keep decisions and dead ends.
- Output only the ledger markdown, nothing else.`

const STANDALONE_MODEL_ALIASES: Record<string, string> = {
  sonnet: 'claude-sonnet-4-6',
  haiku: 'claude-haiku-4-5',
  opus: 'claude-opus-4-6'
}

/** Resolve short model aliases (`sonnet`, `haiku`, `opus`) for direct SDK calls. */
export function resolveStandaloneModel(model: string): string {
  return STANDALONE_MODEL_ALIASES[model.trim().toLowerCase()] ?? model
}

/**
 * Richer masking caps used when rendering evicted history for the ledger LLM:
 * `ledgerChunkChars` is 400k, so the ledger model should see full commands,
 * error strings, and failure signals rather than tiny middle-layer stubs.
 */
export function ledgerMaskConfig(config: Config): Config {
  return {
    ...config,
    inputCapChars: Math.max(config.inputCapChars, 1_500),
    smallResultChars: Math.max(config.smallResultChars, 2_000),
    errorResultChars: Math.max(config.errorResultChars, 6_000),
    userTextCapChars: Math.max(config.userTextCapChars, 12_000),
    assistantTextCapChars: Math.max(config.assistantTextCapChars, 8_000)
  }
}

export function renderSpan(messages: ArchivedMessage[], config: Config): string[] {
  const maskCfg = ledgerMaskConfig(config)
  const maxChunk = Math.max(1, config.ledgerChunkChars)
  const chunks: string[] = []
  let current = ''
  const pushPiece = (piece: string) => {
    if (!piece) return
    const bounded =
      piece.length + 1 <= maxChunk
        ? piece
        : maxChunk > 18
          ? `${safeSlicePrefix(piece, maxChunk - 17)}…[chunk capped]`
          : safeSlicePrefix(piece, Math.max(1, maxChunk - 1))
    if (current && current.length + bounded.length + 1 > maxChunk) {
      chunks.push(current)
      current = ''
    }
    current += `${bounded}\n`
  }
  for (const m of messages) {
    const rendered = renderMessage(maskMessage(m, m.seq, maskCfg), m.seq)
    if (!rendered) continue
    if (rendered.length + 1 <= maxChunk) {
      pushPiece(rendered)
    } else {
      // Split multi-block messages across chunks so no single chunk exceeds ledgerChunkChars.
      for (const line of rendered.split('\n')) pushPiece(line)
    }
  }
  if (current) chunks.push(current)
  return chunks
}

/**
 * Maximum output tokens permitted by Claude Code's `$.model.complete`
 * (`ModelCompleteRequest.maxTokens`, capped at 64,000 for non-streaming calls).
 */
export const MAX_LEDGER_TOKENS = 64_000

export function ledgerMaxTokens(maxChars: number): number {
  if (!Number.isFinite(maxChars)) return maxChars === Infinity ? MAX_LEDGER_TOKENS : 2_000
  return Math.min(MAX_LEDGER_TOKENS, Math.max(2_000, estimateTokens(maxChars) * 2))
}

export type LedgerUpdate = { ledger: string; requests: number }

/** How many model requests folding `span` into a ledger would take. */
export function ledgerRequests(span: ArchivedMessage[], config: Config): number {
  return renderSpan(span, config).length
}

/**
 * Fold newly evicted history into the ledger, chunk by chunk, via the
 * standalone Anthropic client (used for offline CLI / replay). Live Claude Code
 * sessions call `$.model.complete` in the plugin instead.
 */
export async function updateLedger(
  previous: string,
  span: ArchivedMessage[],
  config: Config,
  focus?: string
): Promise<LedgerUpdate> {
  const chunks = renderSpan(span, config)
  if (chunks.length === 0) return { ledger: previous, requests: 0 }
  const client = await createAnthropicClient()
  if (!client) throw new Error('No authentication available for the ledger model')

  const maxChars = shareChars(config, 'ledger')
  let ledger = previous
  for (const chunk of chunks) {
    const response = await client.messages
      .stream({
        model: resolveStandaloneModel(config.ledgerModel),
        max_tokens: ledgerMaxTokens(maxChars),
        system: [
          { type: 'text', text: CLAUDE_CODE_SYSTEM_PROMPT },
          { type: 'text', text: LEDGER_SYSTEM_PROMPT }
        ],
        messages: [
          {
            role: 'user',
            content: buildLedgerPrompt(ledger, chunk, maxChars, focus)
          }
        ]
      })
      .finalMessage()
    const text = response.content
      .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
      .map(b => b.text)
      .join('')
      .trim()
    if (!text) throw new Error(`ledger model returned no text (stop_reason ${response.stop_reason})`)
    ledger = trimLedger(text, maxChars)
  }
  return { ledger, requests: chunks.length }
}
