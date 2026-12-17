/**
 * Address-shape fixtures for the Steve street normalizer
 * (src/modules/steve-fulfillment/address-normalizer.ts).
 *
 * Steve's live order schema (GET /v2/docs, orderCustomerAddress, checked
 * 2026-11-10) caps `street` at 35 chars, `streetNumber` at 15 chars with at
 * most 5 letters, and `city` at 30 chars. `nameLine2` takes up to 150 chars.
 *
 * HU_MALL_SHOP_UNIT_ADDRESS is a made-up HU shape: a 58-char address_1 with a
 * mall name and a shop unit after the house number, well over the 35-char
 * street limit, so Steve would reject it without normalization.
 */

export interface StreetCase {
  /** Short label used as the test name. */
  name: string
  /** Raw Medusa shipping_address.address_1 (always longer than 35 chars). */
  address1: string
  street: string
  streetNumber: string
  /** Overflow segments, in label order, that move to nameLine2. */
  overflow: string[]
}

export const HU_MALL_SHOP_UNIT_ADDRESS = {
  first_name: "Test",
  last_name: "Kunde",
  company: "",
  address_1: "Rozmaring u. 1, Napsugár Pláza center, 3105-ü, NB Divatház",
  address_2: "",
  postal_code: "9999",
  city: "Példaváros",
  province: "",
  country_code: "hu",
  phone: "+36300000000",
}

export const LONG_STREET_CASES: StreetCase[] = [
  {
    name: "HU mall name and shop unit after the house number",
    address1: HU_MALL_SHOP_UNIT_ADDRESS.address_1,
    street: "Rozmaring u.",
    streetNumber: "1",
    overflow: ["Napsugár Pláza center", "3105-ü", "NB Divatház"],
  },
  {
    name: "HU utca with floor and door after the number",
    address1: "Petőfi Sándor utca 12. 3. emelet 5. ajtó, Kossuth Ház",
    street: "Petőfi Sándor utca",
    streetNumber: "12.",
    overflow: ["3. emelet 5. ajtó", "Kossuth Ház"],
  },
  {
    name: "HU út with slash number and building",
    address1: "Váci út 178/B, Duna Tower irodaház, 4. emelet",
    street: "Váci út",
    streetNumber: "178/B",
    overflow: ["Duna Tower irodaház", "4. emelet"],
  },
  {
    name: "HU tér",
    address1: "Kossuth Lajos tér 4, Parlament látogatóközpont",
    street: "Kossuth Lajos tér",
    streetNumber: "4",
    overflow: ["Parlament látogatóközpont"],
  },
  {
    name: "HU krt. with letter suffix",
    address1: "Teréz krt. 55a, Westend City Center üzlet 112",
    street: "Teréz krt.",
    streetNumber: "55a",
    overflow: ["Westend City Center üzlet 112"],
  },
  {
    name: "HU mall name first, street second",
    address1: "Napsugár Pláza center, Rozmaring u. 1, NB Divatház",
    street: "Rozmaring u.",
    streetNumber: "1",
    overflow: ["Napsugár Pláza center", "NB Divatház"],
  },
  {
    name: "AT compound Straße with stair and door",
    address1: "Mariahilfer Straße 120/3/14, Einkaufszentrum Gerngross",
    street: "Mariahilfer Straße",
    streetNumber: "120/3/14",
    overflow: ["Einkaufszentrum Gerngross"],
  },
  {
    name: "AT Gasse with Top info",
    address1: "Lerchenfelder Gasse 7, Stiege 2, Top 15, Hinterhof",
    street: "Lerchenfelder Gasse",
    streetNumber: "7",
    overflow: ["Stiege 2", "Top 15", "Hinterhof"],
  },
  {
    name: "DE single-word Straße compound",
    address1: "Hauptstraße 12a, Hinterhaus, 3. OG links, c/o Müller",
    street: "Hauptstraße",
    streetNumber: "12a",
    overflow: ["Hinterhaus", "3. OG links", "c/o Müller"],
  },
  {
    name: "CZ náměstí with conscription/orientation number",
    address1: "Václavské náměstí 832/19, Palác Lucerna, 2. patro",
    street: "Václavské náměstí",
    streetNumber: "832/19",
    overflow: ["Palác Lucerna", "2. patro"],
  },
  {
    name: "SK prefix-type Námestie: whole first segment kept as street",
    address1: "Námestie SNP 14, OC Eurovea, prevádzka 12",
    street: "Námestie SNP 14",
    streetNumber: "",
    overflow: ["OC Eurovea", "prevádzka 12"],
  },
  {
    name: "PL ul. prefix with date-named street: first segment kept whole",
    address1: "ul. 3 Maja 5 m. 7, Galeria Krakowska, lokal 12",
    street: "ul. 3 Maja 5 m. 7",
    streetNumber: "",
    overflow: ["Galeria Krakowska", "lokal 12"],
  },
  {
    name: "SI cesta with letter suffix",
    address1: "Slovenska cesta 15a, Poslovni center Nebotičnik",
    street: "Slovenska cesta",
    streetNumber: "15a",
    overflow: ["Poslovni center Nebotičnik"],
  },
  {
    name: "SI date-named Ulica (prefix keyword is not a street suffix)",
    address1: "Ulica 1. maja 12, Trgovski center Planet Tuš, lokal 3",
    street: "Ulica 1. maja 12",
    streetNumber: "",
    overflow: ["Trgovski center Planet Tuš", "lokal 3"],
  },
  {
    name: "first segment fits but has no house number",
    address1: "Hauptplatz, Gebäude B, Eingang Nord, Rezeption",
    street: "Hauptplatz",
    streetNumber: "",
    overflow: ["Gebäude B", "Eingang Nord", "Rezeption"],
  },
  {
    name: "no comma, overlong: last fitting house-number token wins",
    address1: "Ulica 1. maja 12 Trgovski center Planet Tuš lokal 3",
    street: "Ulica 1. maja",
    streetNumber: "12",
    overflow: ["Trgovski center Planet Tuš lokal 3"],
  },
  {
    name: "no comma, overlong: a unit number after a unit marker stays in overflow",
    address1: "Ulica 1. maja 12 lokal 3 Trgovski center Planet Tuš",
    street: "Ulica 1. maja",
    streetNumber: "12",
    overflow: ["lokal 3 Trgovski center Planet Tuš"],
  },
  {
    name: "no comma, PL ul. prefix: the street-name number is never the house number",
    address1: "ul. 3 Maja Powstańców Wielkopolskich 14",
    street: "ul. 3 Maja Powstańców",
    streetNumber: "",
    overflow: ["Wielkopolskich 14"],
  },
  {
    name: "no comma, SI Ulica prefix: the street-name number is never the house number",
    address1: "Ulica 1. maja Trgovski center Planet Tuš",
    street: "Ulica 1. maja Trgovski center",
    streetNumber: "",
    overflow: ["Planet Tuš"],
  },
  {
    name: "no comma, overlong HU: keyword-backed number splits mall name off",
    address1: "Rozmaring utca 1 Napsugár Pláza Center 3105-ü NB Divatház",
    street: "Rozmaring utca",
    streetNumber: "1",
    overflow: ["Napsugár Pláza Center 3105-ü NB Divatház"],
  },
  {
    name: "no comma, no number: word-wrapped at 35",
    address1: "Szent István király és Petőfi Sándor sarok épület",
    street: "Szent István király és Petőfi",
    streetNumber: "",
    overflow: ["Sándor sarok épület"],
  },
  {
    name: "no-comma segment where only a non-keyword number fits",
    address1: "Am Alten Rathaus Marktplatz Ecke 7 Kaufhaus Tyrol EG",
    street: "Am Alten Rathaus Marktplatz Ecke",
    streetNumber: "7",
    overflow: ["Kaufhaus Tyrol EG"],
  },
  {
    name: "semicolon separators are treated like commas",
    address1: "Fő utca 3; Allee bevásárlóközpont; 2. emelet",
    street: "Fő utca",
    streetNumber: "3",
    overflow: ["Allee bevásárlóközpont", "2. emelet"],
  },
]

/** Single 40-char token: no whitespace to wrap at, cannot be mapped. */
export const UNMAPPABLE_STREET = "Donaudampfschifffahrtsgesellschaftsweg12"

/** 31 chars: one over Steve's live 30-char city cap. */
export const OVERLONG_CITY = "Sankt Georgen am Ybbsfelde Nord"

/** 41 chars: one over Steve's 40-char firstname/lastname cap. */
export const OVERLONG_PERSON_NAME = "Maximiliane-Theodora-Wilhelmine-Augustina"
