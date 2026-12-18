// Types for spec-drift.mjs, so the TypeScript tests type-check against it.

export type Category = 'breaking' | 'new_endpoint' | 'new_field' | 'enum_format' | 'other'

/** One entry of `oasdiff changelog -f json`. */
export interface OasdiffChange {
  id: string
  level?: number
  text?: string
  operation?: string
  operationId?: string
  path?: string
}

export interface DriftChange {
  env: 'prod' | 'sandbox' | 'both'
  category: Category
  id: string
  level: number
  method: string
  path: string
  operationId: string
  text: string
}

export interface ChangelogEntry {
  version: string
  body: string
}

export interface DriftSummary {
  drift: boolean
  breaking: boolean
  docsOnly: boolean
  changedFiles: string[]
  counts: Record<Category, number>
  changes: DriftChange[]
  endpoints: { added: string[]; changed: string[] }
  changelog: ChangelogEntry[]
}

export interface SummarizeInput {
  changedFiles: string[]
  oasdiff: { prod: OasdiffChange[]; sandbox: OasdiffChange[] }
  pinnedChangelog: string
  liveChangelog: string
}

export interface DriftIo {
  readFile(path: string): string
  /** The raw bytes, for hashing exactly what was downloaded. */
  readBytes(path: string): Uint8Array
  exists(path: string): boolean
  writeFile(path: string, text: string): void
  stdout(line: string): void
  stderr(line: string): void
}

export const SPEC_FILES: readonly string[]
export function categorize(change: Pick<OasdiffChange, 'id' | 'level'>): Category
export function changedFiles(sha256sums: string, liveHashes: Record<string, string>): string[]
export function newChangelogEntries(pinned: string, live: string): ChangelogEntry[]
export function summarize(input: SummarizeInput): DriftSummary
export function renderMarkdown(summary: DriftSummary): string
export function main(argv: string[], io: DriftIo): 0
