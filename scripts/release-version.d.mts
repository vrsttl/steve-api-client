// Types for release-version.mjs, so the TypeScript tests type-check against it.

export interface ReleaseIo {
  root: string
  readFile(absolutePath: string): string
  stdout(line: string): void
  stderr(line: string): void
}

export const PACKAGE_NAME: string
export function tagToVersion(tag: string): string | null
export function findVersionErrors(version: string, packageVersion: string | null | undefined): string[]
export function publishedVersions(json: string): string[]
export function main(argv: string[], io: ReleaseIo): 0 | 1
