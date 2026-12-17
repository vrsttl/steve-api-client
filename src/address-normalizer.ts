/**
 * Fit a free-text street line into Steve's structured street fields.
 *
 * Steve's live order schema (`orderCustomerAddress` +
 * `orderCustomerDeliveryAddress`, checked 2026-11-10) caps:
 *   street        35 chars
 *   streetNumber  15 chars, at most 5 letters
 *   city          30 chars
 *   nameLine1/2  150 chars
 *   firstname/lastname 40 chars
 * The schema has no "address addition" field, so building / mall / shop-unit
 * text that does not fit in `street` is returned as overflow for the caller to
 * move to `nameLine2` (printed on the label under the recipient name).
 *
 * Only a line that does NOT fit is rewritten. Short lines keep the whole text
 * in `street` with an empty `streetNumber`.
 */

import { SteveValidationError } from "./errors.js"

export const STEVE_ADDRESS_LIMITS = {
  street: 35,
  streetNumber: 15,
  streetNumberLetters: 5,
  city: 30,
  nameLine: 150,
  personName: 40,
} as const

export interface FittedStreet {
  street: string
  streetNumber: string
  /** Text cut from the street line, in label order; caller moves it to nameLine2. */
  overflow: string[]
}

/** "1", "12.", "12a", "178/B", "120/3/14", "832/19", "12-14", "3105-ü". */
const HOUSE_NUMBER_RE = /^\d+\p{L}?(?:[/-]\d*\p{L}?)*\.?$/u
const LETTER_RE = /\p{L}/gu

/**
 * Street-type words that come BEFORE the house number (HU, DE/AT, CZ/SK, SI).
 * Only trusted when they are not the first word: "Ulica 1. maja" (SI) and
 * "ul. 3 Maja" (PL) put the type word first and the number belongs to the
 * street name.
 */
const STREET_SUFFIX_WORDS = new Set([
  // HU
  "utca", "u.", "út", "útja", "tér", "tere", "krt.", "körút", "köz", "sor",
  "sétány", "fasor", "rakpart", "lakótelep", "ltp.", "liget", "park", "dűlő",
  "sugárút", "major",
  // DE / AT
  "straße", "strasse", "str.", "gasse", "weg", "platz", "allee", "ring",
  "gürtel", "damm", "ufer", "zeile", "kai", "markt", "steig", "lände",
  "promenade",
  // CZ / SK
  "ulice", "třída", "trieda", "náměstí", "nám.", "námestie", "nábřeží",
  "nábrežie", "sady",
  // SI
  "ulica", "cesta", "trg", "nabrežje", "pot", "drevored",
])

/**
 * Words that introduce a unit inside a building (shop, staircase, door,
 * floor). The number after them is never the house number.
 */
const UNIT_MARKER_WORDS = new Set([
  "lokal", "top", "stiege", "tür", "ajtó", "emelet", "üzlet", "prevádzka",
  "patro", "byt", "stan",
])

/** Street-type abbreviations that lead the street name (PL): "ul. 3 Maja". */
const LEADING_TYPE_WORDS = new Set(["ul.", "ul", "al.", "pl.", "os."])

/** German compounds written as one word: "Hauptstraße", "Lerchengasse". */
const STREET_COMPOUND_SUFFIXES = [
  "straße", "strasse", "str.", "gasse", "weg", "platz", "allee", "ring",
  "gürtel", "damm", "ufer", "zeile", "kai", "steig", "lände",
]

export function isHouseNumberToken(token: string): boolean {
  if (token.length > STEVE_ADDRESS_LIMITS.streetNumber) return false
  if (!HOUSE_NUMBER_RE.test(token)) return false
  const letters = token.match(LETTER_RE)?.length ?? 0
  return letters <= STEVE_ADDRESS_LIMITS.streetNumberLetters
}

function isStreetSuffix(word: string, index: number): boolean {
  const w = word.toLowerCase()
  if (STREET_SUFFIX_WORDS.has(w)) return index > 0
  return STREET_COMPOUND_SUFFIXES.some(
    (suffix) => w.endsWith(suffix) && w.length > suffix.length
  )
}

/**
 * Throw a permanent, clearly-labelled validation error when a value is over
 * Steve's limit. Used for fields that must never be silently truncated
 * (city, label name lines).
 */
export function assertMaxLength(
  field: string,
  value: string,
  max: number
): void {
  if (value.length > max) {
    throw new SteveValidationError(
      `Address field ${field} is ${value.length} chars; Steve allows at most ${max}`,
      {
        reason: "address_unmappable",
        details: { field, length: value.length, max },
      }
    )
  }
}

interface NumberSplit {
  street: string
  streetNumber: string
  trailing: string
}

function splitAt(tokens: string[], i: number): NumberSplit {
  return {
    street: tokens.slice(0, i).join(" "),
    streetNumber: tokens[i],
    trailing: tokens.slice(i + 1).join(" "),
  }
}

/** First house number right after a street-type word, street prefix fitting. */
function keywordSplit(segment: string): NumberSplit | undefined {
  const tokens = segment.split(/\s+/)
  for (let i = 1; i < tokens.length; i++) {
    if (
      isHouseNumberToken(tokens[i]) &&
      isStreetSuffix(tokens[i - 1], i - 1) &&
      tokens.slice(0, i).join(" ").length <= STEVE_ADDRESS_LIMITS.street
    ) {
      return splitAt(tokens, i)
    }
  }
  return undefined
}

/**
 * True for the number right after a leading street-type word ("ul. 3 Maja",
 * "Ulica 1. maja"): it is part of the street name, not the house number.
 */
function isStreetNameNumber(tokens: string[], i: number): boolean {
  if (i !== 1) return false
  const first = tokens[0].toLowerCase()
  return LEADING_TYPE_WORDS.has(first) || STREET_SUFFIX_WORDS.has(first)
}

/**
 * Last house-number token (not a unit number, not a street-name number) whose
 * street prefix still fits.
 */
function lastFittingSplit(segment: string): NumberSplit | undefined {
  const tokens = segment.split(/\s+/)
  for (let i = tokens.length - 1; i >= 1; i--) {
    if (
      isHouseNumberToken(tokens[i]) &&
      !UNIT_MARKER_WORDS.has(tokens[i - 1].toLowerCase()) &&
      !isStreetNameNumber(tokens, i) &&
      tokens.slice(0, i).join(" ").length <= STEVE_ADDRESS_LIMITS.street
    ) {
      return splitAt(tokens, i)
    }
  }
  return undefined
}

/** Longest whole-word prefix that fits; the rest becomes overflow. */
function wrapSegment(segment: string): { street: string; rest: string } {
  const tokens = segment.split(/\s+/)
  let end = 0
  while (
    end < tokens.length &&
    tokens.slice(0, end + 1).join(" ").length <= STEVE_ADDRESS_LIMITS.street
  ) {
    end++
  }
  if (end === 0) {
    assertMaxLength("street", tokens[0], STEVE_ADDRESS_LIMITS.street)
  }
  return {
    street: tokens.slice(0, end).join(" "),
    rest: tokens.slice(end).join(" "),
  }
}

function splitSegments(address1: string): string[] {
  const segments = address1
    .split(/[,;]/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  if (segments.length === 0) {
    // Only reached for an overlong line: nothing to fit, and nothing to keep.
    throw new SteveValidationError(
      `Address field street is ${address1.length} chars of separators and blanks; nothing fits Steve's street`,
      {
        reason: "address_unmappable",
        details: { field: "street", length: address1.length, max: STEVE_ADDRESS_LIMITS.street },
      }
    )
  }
  return segments
}

function compact(parts: string[]): string[] {
  return parts.filter((p) => p.length > 0)
}

/**
 * Split an overlong street line into street / house number / overflow.
 *
 * Order of preference:
 *  1. a segment with "<street-type word> <house number>" (HU "u. 1",
 *     AT "Gasse 7", DE "Hauptstraße 12a", SI "cesta 15a");
 *  2. the first comma segment when it fits on its own (number stays inside
 *     `street`, the prod-proven shape);
 *  3. the last house-number token in the first segment whose prefix fits;
 *  4. a word wrap of the first segment at 35 chars.
 * Nothing is dropped: street + number + overflow carry every word.
 */
export function normalizeStreetLine(address1: string): FittedStreet {
  const segments = splitSegments(address1)

  for (let i = 0; i < segments.length; i++) {
    const split = keywordSplit(segments[i])
    if (split) {
      return {
        street: split.street,
        streetNumber: split.streetNumber,
        overflow: compact([
          ...segments.slice(0, i),
          split.trailing,
          ...segments.slice(i + 1),
        ]),
      }
    }
  }

  const [first, ...rest] = segments
  if (first.length <= STEVE_ADDRESS_LIMITS.street) {
    return { street: first, streetNumber: "", overflow: rest }
  }

  const split = lastFittingSplit(first)
  if (split) {
    return {
      street: split.street,
      streetNumber: split.streetNumber,
      overflow: compact([split.trailing, ...rest]),
    }
  }

  const wrapped = wrapSegment(first)
  return {
    street: wrapped.street,
    streetNumber: "",
    overflow: compact([wrapped.rest, ...rest]),
  }
}

/**
 * Fit a street line (plus an optional explicit house number) into Steve's
 * street fields. A street that already fits is returned unchanged. A blank
 * house number counts as missing; one longer than Steve allows (15 chars or
 * more than 5 letters) throws.
 */
export function fitStreetLine(
  address1: string,
  houseNumber?: string
): FittedStreet {
  const number = houseNumber?.trim() || undefined
  if (number !== undefined) {
    assertMaxLength("streetNumber", number, STEVE_ADDRESS_LIMITS.streetNumber)
    const letters = number.match(LETTER_RE)?.length ?? 0
    if (letters > STEVE_ADDRESS_LIMITS.streetNumberLetters) {
      throw new SteveValidationError(
        `Address field streetNumber has ${letters} letters, max ${STEVE_ADDRESS_LIMITS.streetNumberLetters}`,
        {
          reason: "address_unmappable",
          details: { field: "streetNumber", letters, max: STEVE_ADDRESS_LIMITS.streetNumberLetters },
        }
      )
    }
  }
  if (address1.length <= STEVE_ADDRESS_LIMITS.street) {
    return { street: address1, streetNumber: number ?? "", overflow: [] }
  }
  if (number === undefined) {
    return normalizeStreetLine(address1)
  }
  const [first, ...rest] = splitSegments(address1)
  if (first.length <= STEVE_ADDRESS_LIMITS.street) {
    return { street: first, streetNumber: number, overflow: rest }
  }
  const wrapped = wrapSegment(first)
  return {
    street: wrapped.street,
    streetNumber: number,
    overflow: compact([wrapped.rest, ...rest]),
  }
}
