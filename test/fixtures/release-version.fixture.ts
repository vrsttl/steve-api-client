/** Release guard inputs: the tag, package.json and npm's published versions. */

export const ROOT = '/repo'

const PACKAGE_NAME = '@vrsttl/steve-api-client'

/** package.json at 1.2.3, keyed by the absolute path main() reads. */
export const matchingFiles: Record<string, string> = {
  '/repo/package.json': JSON.stringify({ name: PACKAGE_NAME, version: '1.2.3' }),
}

/** The tag was pushed without bumping package.json. */
export const driftedFiles: Record<string, string> = {
  '/repo/package.json': JSON.stringify({ name: PACKAGE_NAME, version: '1.2.2' }),
}

/** package.json without a version field. */
export const versionlessFiles: Record<string, string> = {
  '/repo/package.json': JSON.stringify({ name: PACKAGE_NAME }),
}

/** `npm view @vrsttl/steve-api-client versions --json` before and after 1.2.3 went out. */
export const npmVersionsWithout = JSON.stringify(['0.0.0-stage', '0.1.0', '1.2.2'])
export const npmVersionsWith = JSON.stringify(['0.1.0', '1.2.2', '1.2.3'])
