/**
 * Tests for the Steve street normalizer. Steve's live order schema caps
 * `street` at 35 chars; a longer address_1 is rejected unless it is
 * normalized first.
 */

import { describe, expect, it } from "vitest"

import {
  STEVE_ADDRESS_LIMITS,
  assertMaxLength,
  fitStreetLine,
  isHouseNumberToken,
  normalizeStreetLine,
} from "../src/address-normalizer.js"
import { SteveValidationError } from "../src/errors.js"
import {
  LONG_STREET_CASES,
  UNMAPPABLE_STREET,
} from "./fixtures/address-normalization.fixture.js"

describe("normalizeStreetLine: overlong address_1", () => {
  it.each(LONG_STREET_CASES)("$name", (c) => {
    expect(c.address1.length).toBeGreaterThan(STEVE_ADDRESS_LIMITS.street)
    const out = normalizeStreetLine(c.address1)
    expect(out).toEqual({
      street: c.street,
      streetNumber: c.streetNumber,
      overflow: c.overflow,
    })
    expect(out.street.length).toBeLessThanOrEqual(STEVE_ADDRESS_LIMITS.street)
    expect(out.streetNumber.length).toBeLessThanOrEqual(
      STEVE_ADDRESS_LIMITS.streetNumber
    )
  })

  it("keeps every word of the original on the label (street + number + overflow)", () => {
    for (const c of LONG_STREET_CASES) {
      const out = normalizeStreetLine(c.address1)
      const rebuilt = [out.street, out.streetNumber, ...out.overflow]
        .join(" ")
        .split(/[\s,;]+/)
        .filter(Boolean)
        .sort()
      const original = c.address1.split(/[\s,;]+/).filter(Boolean).sort()
      expect(rebuilt).toEqual(original)
    }
  })

  it("throws address_unmappable for a single token longer than the street cap", () => {
    expect(() => normalizeStreetLine(UNMAPPABLE_STREET)).toThrow(
      SteveValidationError
    )
    try {
      normalizeStreetLine(UNMAPPABLE_STREET)
    } catch (err) {
      expect((err as SteveValidationError).reason).toBe("address_unmappable")
      expect((err as SteveValidationError).details).toEqual({
        field: "street",
        length: UNMAPPABLE_STREET.length,
        max: STEVE_ADDRESS_LIMITS.street,
      })
    }
  })

  it("skips a keyword-backed number whose street prefix is still too long", () => {
    // "utca 1" is keyword-backed, but the prefix before it is 37 chars, so
    // the keyword rule cannot use it and the word-wrap fallback applies.
    const out = normalizeStreetLine(
      "Szentendrei Kossuth Lajos Petőfi Sándor utca 1"
    )
    expect(out).toEqual({
      street: "Szentendrei Kossuth Lajos Petőfi",
      streetNumber: "",
      overflow: ["Sándor utca 1"],
    })
  })
})

describe("fitStreetLine", () => {
  it("leaves a street that fits untouched (prod-proven shape: empty number)", () => {
    expect(fitStreetLine("Fő utca 12, B épület")).toEqual({
      street: "Fő utca 12, B épület",
      streetNumber: "",
      overflow: [],
    })
  })

  it("passes an explicit house_number through when the street fits", () => {
    expect(fitStreetLine("Hauptstraße", "12")).toEqual({
      street: "Hauptstraße",
      streetNumber: "12",
      overflow: [],
    })
  })

  it("normalizes an overlong street", () => {
    expect(
      fitStreetLine("Rozmaring u. 1, Napsugár Pláza center, 3105-ü, NB Divatház")
    ).toEqual({
      street: "Rozmaring u.",
      streetNumber: "1",
      overflow: ["Napsugár Pláza center", "3105-ü", "NB Divatház"],
    })
  })

  it("keeps an explicit house_number and moves the overflow when the street is overlong", () => {
    expect(
      fitStreetLine("Mariahilfer Straße, Einkaufszentrum Gerngross EG", "120")
    ).toEqual({
      street: "Mariahilfer Straße",
      streetNumber: "120",
      overflow: ["Einkaufszentrum Gerngross EG"],
    })
  })

  it("word-wraps an overlong street with an explicit house_number", () => {
    expect(
      fitStreetLine("Szent István király és Petőfi Sándor sarok épület", "3")
    ).toEqual({
      street: "Szent István király és Petőfi",
      streetNumber: "3",
      overflow: ["Sándor sarok épület"],
    })
  })
})

describe("isHouseNumberToken", () => {
  it.each(["1", "12.", "12a", "178/B", "120/3/14", "832/19", "12-14", "3105-ü"])(
    "accepts %s",
    (token) => {
      expect(isHouseNumberToken(token)).toBe(true)
    }
  )

  it.each(["Top", "u.", "II/5", "", "1234567890123456", "12abcdef", "1a-b-c-d-e-f"])(
    "rejects %s",
    (token) => {
      expect(isHouseNumberToken(token)).toBe(false)
    }
  )
})

describe("assertMaxLength", () => {
  it("accepts a value at the limit", () => {
    expect(() => assertMaxLength("city", "x".repeat(30), STEVE_ADDRESS_LIMITS.city)).not.toThrow()
  })

  it("throws address_unmappable with field, length and max for a longer value", () => {
    const err = (() => {
      try {
        assertMaxLength("city", "x".repeat(31), STEVE_ADDRESS_LIMITS.city)
      } catch (e) {
        return e
      }
    })() as SteveValidationError
    expect(err).toBeInstanceOf(SteveValidationError)
    expect(err.reason).toBe("address_unmappable")
    expect(err.details).toEqual({ field: "city", length: 31, max: 30 })
  })
})

describe("blank and oversized input", () => {
  it.each([" ".repeat(36), ",".repeat(40), " , ; ".repeat(10)])(
    "an overlong line without any text is address_unmappable, not a TypeError (%j)",
    (line) => {
      for (const run of [() => normalizeStreetLine(line), () => fitStreetLine(line), () => fitStreetLine(line, "1")]) {
        let caught: unknown
        try {
          run()
        } catch (e) {
          caught = e
        }
        expect(caught).toBeInstanceOf(SteveValidationError)
        expect((caught as SteveValidationError).reason).toBe("address_unmappable")
        expect((caught as SteveValidationError).details).toMatchObject({ field: "street" })
      }
    }
  )

  it("treats a blank house number like a missing one", () => {
    const line = "Rozmaring u. 1, Napsugár Pláza center, 3105-ü, NB Divatház"
    expect(fitStreetLine(line, "")).toEqual(fitStreetLine(line))
    expect(fitStreetLine(line, "  ")).toEqual(fitStreetLine(line))
    expect(fitStreetLine("Hauptstraße 1", " ")).toEqual({ street: "Hauptstraße 1", streetNumber: "", overflow: [] })
  })

  it("trims an explicit house number", () => {
    expect(fitStreetLine("Hauptstraße", " 12 ")).toEqual({ street: "Hauptstraße", streetNumber: "12", overflow: [] })
  })

  it("rejects an explicit house number with more than 5 letters", () => {
    let caught: unknown
    try {
      fitStreetLine("Hauptstraße", "12abcdefg")
    } catch (e) {
      caught = e
    }
    expect((caught as SteveValidationError).reason).toBe("address_unmappable")
    expect((caught as SteveValidationError).details).toEqual({ field: "streetNumber", letters: 7, max: 5 })
  })

  it("accepts an explicit house number with up to 5 letters", () => {
    expect(fitStreetLine("Hauptstraße", "12abcde").streetNumber).toBe("12abcde")
  })

  it("rejects an explicit house number longer than Steve allows", () => {
    let caught: unknown
    try {
      fitStreetLine("Hauptstraße", "1234567890123456")
    } catch (e) {
      caught = e
    }
    expect((caught as SteveValidationError).reason).toBe("address_unmappable")
    expect((caught as SteveValidationError).details).toEqual({ field: "streetNumber", length: 16, max: 15 })
  })
})
