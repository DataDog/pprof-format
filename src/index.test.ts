/**
 * Unless explicitly stated otherwise all files in this repository are licensed under the MIT License.
 *
 * This product includes software developed at Datadog (https://www.datadoghq.com/  Copyright 2022 Datadog, Inc.
 */

import { test } from 'node:test'
import type { TestContext } from 'node:test'
import assert from 'node:assert'
import { Buffer as NodeBuffer } from 'node:buffer'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'zlib'
import * as fs from 'fs'

import proto from '../testing/proto/profile.js'
import { ProfilesDictionary } from './otel.js'

const {decode, toObject} = proto.perftools.profiles.Profile

import {
  Function,
  Label,
  Line,
  Location,
  Mapping,
  Profile,
  Sample,
  ValueType,
  StringTable,
  emptyTableToken
} from './index.js'
import type { LocationInput, SampleInput } from './index.js'

type Data = {
  [key: string]: any
}

type Encoding = {
  field: string
  value: string
}

// Recursive loose subset match, mirroring tap's `t.has`: every property in
// `wanted` must be present in `found` and compare loosely (==), recursing into
// objects and arrays. Extra properties on `found` are ignored.
function hasMatch(found: any, wanted: any): boolean {
  if (wanted !== null && typeof wanted === 'object') {
    if (found === null || typeof found !== 'object') return false
    for (const key of Object.keys(wanted)) {
      if (!hasMatch(found[key], wanted[key])) return false
    }
    return true
  }
  return found == wanted
}

function assertHas(found: any, wanted: any, message: string) {
  assert.ok(hasMatch(found, wanted), message)
}

async function constructs(t: TestContext, Type: any, data: Data, encodings: Encoding[], message = 'construction') {
  await t.test(message, async () => {
    const value = new Type(data)
    for (const { field } of encodings) {
      if (typeof data[field] === 'object') {
        assertHas(value[field], data[field], `has given ${field}`)
      } else {
        assert.strictEqual(value[field], data[field], `has given ${field}`)
      }
    }
  })
}

async function encodes(t: TestContext, Type: any, data: Data, encodings: Encoding[], message = 'encoding') {
  await t.test(message, async (t: TestContext) => {
    await t.test('per-field validation', async () => {
      for (const { field, value } of encodings) {
        const fun = new Type({
          // Hack to exclude stringTable data from any checks except for the string table itself
          stringTable: new StringTable(emptyTableToken),
          [field]: data[field]
        })
        assert.strictEqual(bufToHex(fun.encode()), value, `has expected encoding of ${field} field`)
      }
    })

    await t.test('full object validation', async () => {
      const fun = new Type(data)
      assert.strictEqual(
        bufToHex(fun.encode()),
        fullEncoding(encodings),
        'has expected encoding of full object'
      )
    })
  })
}

async function decodes(t: TestContext, Type: any, data: Data, encodings: Encoding[], message = 'decoding') {
  await t.test(message, async (t: TestContext) => {
    await t.test('per-field validation', async () => {
      for (const { field, value } of encodings) {
        if (!value) continue
        const fun = Type.decode(hexToBuf(value))
        assertHas(fun, { [field]: data[field] }, `has expected decoding of ${field} field`)
      }
    })

    await t.test('full object validation', async () => {
      const fun = Type.decode(hexToBuf(fullEncoding(encodings)))
      assertHas(fun, data, 'has expected encoding of full object')
    })
  })
}

const stringTable = new StringTable()

const functionData = {
  id: 123,
  name: stringTable.dedup('fn name'),
  systemName: stringTable.dedup('fn systemName'),
  filename: stringTable.dedup('fn filename'),
  startLine: 789
}

const functionEncodings = [
  { field: 'id', value: '087b' },
  { field: 'name', value: '1001' },
  { field: 'systemName', value: '1802' },
  { field: 'filename', value: '2003' },
  { field: 'startLine', value: '289506' }
]

test('Function', async (t) => {
  await constructs(t, Function, functionData, functionEncodings)
  await encodes(t, Function, functionData, functionEncodings)
  await decodes(t, Function, functionData, functionEncodings)
})

const labelData = {
  key: stringTable.dedup('label key'),
  str: stringTable.dedup('label str'),
  num: 123,
  numUnit: stringTable.dedup('label numUnit')
}

const labelEncodings = [
  { field: 'key', value: '0804' },
  { field: 'str', value: '1005' },
  { field: 'num', value: '187b' },
  { field: 'numUnit', value: '2006' }
]

test('Label', async (t) => {
  await constructs(t, Label, labelData, labelEncodings)
  await encodes(t, Label, labelData, labelEncodings)
  await decodes(t, Label, labelData, labelEncodings)
})

const lineData = {
  functionId: 1234,
  line: 5678,
  column: 90
}

const lineEncodings = [
  { field: 'functionId', value: '08d209' },
  { field: 'line', value: '10ae2c' },
  { field: 'column', value: '185a' },
]

test('Line', async (t) => {
  await constructs(t, Line, lineData, lineEncodings)
  await encodes(t, Line, lineData, lineEncodings)
  await decodes(t, Line, lineData, lineEncodings)
})

const locationData = {
  id: 12,
  mappingId: 34,
  address: 56,
  line: [lineData],
  isFolded: true
}

const locationEncodings = [
  { field: 'id', value: '080c' },
  { field: 'mappingId', value: '1022' },
  { field: 'address', value: '1838' },
  { field: 'line', value: embeddedField('22', lineEncodings) },
  { field: 'isFolded', value: '2801' },
]

test('Location', async (t) => {
  await constructs(t, Location, locationData, locationEncodings)
  await encodes(t, Location, locationData, locationEncodings)
  await decodes(t, Location, locationData, locationEncodings)
})

const mappingData = {
  id: 1,
  memoryStart: 2,
  memoryLimit: 3,
  fileOffset: 4,
  filename: stringTable.dedup('mapping filename'),
  buildId: stringTable.dedup('mapping build id'),
  hasFunctions: true,
  hasFilenames: true,
  hasLineNumbers: true,
  hasInlineFrames: true,
}

const mappingEncodings = [
  { field: 'id', value: '0801' },
  { field: 'memoryStart', value: '1002' },
  { field: 'memoryLimit', value: '1803' },
  { field: 'fileOffset', value: '2004' },
  { field: 'filename', value: '2807' },
  { field: 'buildId', value: '3008' },
  { field: 'hasFunctions', value: '3801' },
  { field: 'hasFilenames', value: '4001' },
  { field: 'hasLineNumbers', value: '4801' },
  { field: 'hasInlineFrames', value: '5001' },
]

test('Mapping', async (t) => {
  await constructs(t, Mapping, mappingData, mappingEncodings)
  await encodes(t, Mapping, mappingData, mappingEncodings)
  await decodes(t, Mapping, mappingData, mappingEncodings)
})

const sampleData = {
  locationId: [1, 2, 3],
  value: [...Array(180).keys()],
  label: [labelData]
}

const sampleEncodings = [
  { field: 'locationId', value: '0a03010203' },
  { field: 'value', value: embeddedField('12', sampleData.value.map(x => ({field: '', value: hexVarInt(x)}))) },
  { field: 'label', value: embeddedField('1a', labelEncodings) },
]

test('Sample', async (t) => {
  await constructs(t, Sample, sampleData, sampleEncodings)
  await encodes(t, Sample, sampleData, sampleEncodings)
  await decodes(t, Sample, sampleData, sampleEncodings)
})

const valueTypeData = {
  type: stringTable.dedup('value type type'),
  unit: stringTable.dedup('value type unit')
}

const valueTypeEncodings = [
  { field: 'type', value: '0809' },
  { field: 'unit', value: '100a' },
]

test('ValueType', async (t) => {
  await constructs(t, ValueType, valueTypeData, valueTypeEncodings)
  await encodes(t, ValueType, valueTypeData, valueTypeEncodings)
  await decodes(t, ValueType, valueTypeData, valueTypeEncodings)
})

const profileData = {
  sampleType: [valueTypeData],
  sample: [sampleData],
  mapping: [mappingData],
  location: [locationData],
  function: [functionData],
  stringTable,
  timeNanos: 1_000_000n,
  durationNanos: 1234,
  periodType: valueTypeData,
  period: 1234 / 2,
  comment: [
    stringTable.dedup('some very very very very very very very very very very very very very very very very very very very very very very very very comment'),
    stringTable.dedup('another comment')
  ]
}

const profileEncodings = [
  { field: 'sampleType', value: embeddedField('0a', valueTypeEncodings) },
  { field: 'sample', value: embeddedField('12', sampleEncodings) },
  { field: 'mapping', value: embeddedField('1a', mappingEncodings) },
  { field: 'location', value: embeddedField('22', locationEncodings) },
  { field: 'function', value: embeddedField('2a', functionEncodings) },
  { field: 'stringTable', value: encodeStringTable(stringTable) },
  { field: 'timeNanos', value: '48c0843d' },
  { field: 'durationNanos', value: '50d209' },
  { field: 'periodType', value: embeddedField('5a', valueTypeEncodings) },
  { field: 'period', value: '60e904' },
  { field: 'comment', value: '6a020b0c' },
]

test('Profile', async (t) => {
  await constructs(t, Profile, profileData, profileEncodings)
  await encodes(t, Profile, profileData, profileEncodings)
  await decodes(t, Profile, profileData, profileEncodings)

  // Profiles additionally can be encoded asynchronously to break up
  // encoding into smaller chunks to have less latency impact.
  await t.test('async encoding', async (t: TestContext) => {
    await t.test('per-field validation', async () => {
      for (const { field, value } of profileEncodings) {
        const fun = new Profile({
          // Hack to exclude stringTable data from any checks except for the string table itself
          stringTable: new StringTable(emptyTableToken),
          [field]: (profileData as Data)[field]
        })
        assert.strictEqual(bufToHex(await fun.encodeAsync()), value, `has expected encoding of ${field} field`)
      }
    })

    await t.test('full object validation', async () => {
      const fun = new Profile(profileData)
      assert.strictEqual(
        bufToHex(await fun.encodeAsync()),
        fullEncoding(profileEncodings),
        'has expected encoding of full object'
      )
    })

    await t.test('without setImmediate (browsers)', async () => {
      const { setImmediate } = globalThis
      // @ts-expect-error simulating an environment without setImmediate
      delete globalThis.setImmediate
      try {
        const fun = new Profile(profileData)
        assert.strictEqual(
          bufToHex(await fun.encodeAsync()),
          fullEncoding(profileEncodings),
          'has expected encoding of full object'
        )
      } finally {
        globalThis.setImmediate = setImmediate
      }
    })
  })
})

test('Profile docUrl', async (t) => {
  // doc_url is field 15, an int64 index into the string table: tag byte
  // (15 << 3) | kTypeVarInt = 0x78, followed by the varint value.
  await t.test('encodes docUrl', () => {
    // emptyTableToken excludes the string table so only docUrl is encoded.
    const profile = new Profile({
      stringTable: new StringTable(emptyTableToken),
      docUrl: 5,
    })
    assert.strictEqual(bufToHex(profile.encode()), '7805')
  })

  await t.test('decodes docUrl', () => {
    assert.strictEqual(Number(Profile.decode(hexToBuf('7805')).docUrl), 5)
  })

  await t.test('defaults docUrl to 0 when absent', () => {
    assert.strictEqual(Number(new Profile().docUrl), 0)
  })
})

test('decoding merges occurrences of a singular message field', () => {
  // Concatenating encoded messages merges them, so each period_type becomes a
  // separate occurrence of the field
  const encodeWithProtobufjs = (data: object) => proto.perftools.profiles.Profile.encode(data).finish()
  const profile = Profile.decode(Buffer.concat([
    encodeWithProtobufjs({ periodType: { type: 1 } }),
    encodeWithProtobufjs({ periodType: { unit: 2 } })
  ]))
  assert.deepStrictEqual({ ...profile.periodType }, { ...new ValueType({ type: 1, unit: 2 }) })

  // A later occurrence overrides the fields it sets
  const overridden = Profile.decode(Buffer.concat([
    encodeWithProtobufjs({ periodType: { type: 1, unit: 2 } }),
    encodeWithProtobufjs({ periodType: { type: 3 } })
  ]))
  assert.deepStrictEqual({ ...overridden.periodType }, { ...new ValueType({ type: 3, unit: 2 }) })
})

test('decoding preserves a leading U+FEFF in strings', () => {
  const stringTable = new StringTable()
  stringTable.dedup('\uFEFFhello')
  const decoded = Profile.decode(new Profile({ stringTable }).encode())
  assert.deepStrictEqual(decoded.stringTable.strings, ['', '\uFEFFhello'])
})

test('decoding a byte range', async (t) => {
  await t.test('ignores bytes outside the range', () => {
    const label = '08041005187b2006'
    const buffer = hexToBuf(`ffff${label}ffff`)

    const decoded = Label.decode(buffer, 2, 10)

    assert.deepStrictEqual({ ...decoded }, { ...new Label(labelData) })
  })

  await t.test('truncates a nested message that extends past the range', () => {
    const lineDeclaring4Bytes = '2204'
    const functionId123 = '087b'
    const line5 = '1005'
    const buffer = hexToBuf(`${lineDeclaring4Bytes}${functionId123}${line5}`)

    const decoded = Location.decode(buffer, 0, 4)

    assert.deepStrictEqual({ ...decoded.line[0] }, { ...new Line({ functionId: 123 }) })
  })
})

test('decoding calls each subclass field decoder', () => {
  class CustomLabel extends Label {
    static override decodeValue: typeof Label.decodeValue = (data, ...args) => {
      super.decodeValue(data, ...args)
      data.key = 2
    }
  }

  class CustomSample extends Sample {
    static override decodeValue: typeof Sample.decodeValue = (data, ...args) => {
      super.decodeValue(data, ...args)
      data.locationId = [2]
    }
  }

  class CustomLine extends Line {
    static override decodeValue: typeof Line.decodeValue = (data, ...args) => {
      super.decodeValue(data, ...args)
      data.functionId = 2
    }
  }

  class CustomLocation extends Location {
    static override decodeValue: typeof Location.decodeValue = (data, ...args) => {
      super.decodeValue(data, ...args)
      data.id = 2
    }
  }

  class CustomFunction extends Function {
    static override decodeValue: typeof Function.decodeValue = (data, ...args) => {
      super.decodeValue(data, ...args)
      data.id = 2
    }
  }

  const buffer = hexToBuf('0801')
  assert.strictEqual(CustomLabel.decode(buffer).key, 2)
  assert.deepStrictEqual(CustomSample.decode(buffer).locationId, [2])
  assert.strictEqual(CustomLine.decode(buffer).functionId, 2)
  assert.strictEqual(CustomLocation.decode(buffer).id, 2)
  assert.strictEqual(CustomFunction.decode(buffer).id, 2)
})

test('subclass constructors receive decoded labels and lines', () => {
  class FrozenSample extends Sample {
    constructor(data: SampleInput) {
      super(data)
      Object.freeze(this)
    }
  }

  class FrozenLocation extends Location {
    constructor(data: LocationInput) {
      super(data)
      Object.freeze(this)
    }
  }

  const sample = FrozenSample.decode(hexToBuf('1a020801'))
  const location = FrozenLocation.decode(hexToBuf('22020801'))
  assert.deepStrictEqual(sample.label, [new Label({ key: 1 })])
  assert.deepStrictEqual(location.line, [new Line({ functionId: 1 })])
})

test('normalizes plain message inputs from a profile subclass decoder', () => {
  class CustomProfile extends Profile {
    static override decodeValue: typeof Profile.decodeValue = (data, field, ...args) => {
      super.decodeValue(data, field, ...args)
      if (field === 2) {
        data.sample = [{ locationId: [2] }]
      }
    }
  }

  const buffer = new Profile({ sample: [{ locationId: [1] }] }).encode()
  const decoded = CustomProfile.decode(buffer)
  assert.ok(decoded instanceof CustomProfile)
  assert.deepStrictEqual(Profile.decode(decoded.encode()).sample, [new Sample({ locationId: [2] })])
})

test('decoding a sample of a profile', async (t) => {
  const unknownField = '3801'
  const cases: Array<[string, string]> = [
    ['packed fields', '0a020102' + '12020304' + '1a020805'],
    ['unpacked fields', '0801' + '0802' + '1003' + '1004' + '1a020805'],
    ['an unknown field', unknownField + '0a020102' + '12020304' + '1a020805'],
    ['a label with an unknown field', '0a020102' + '12020304' + `1a04${unknownField}0805`],
    ['a repeated packed field', '0a0101' + '0a0102' + '12020304' + '1a020805']
  ]
  for (const [name, encoded] of cases) {
    await t.test(name, () => {
      const buffer = hexToBuf(`12${hexVarInt(encoded.length / 2)}${encoded}`)

      const [sample] = Profile.decode(buffer).sample

      assert.deepStrictEqual(sample, new Sample({ locationId: [1, 2], value: [3, 4], label: [{ key: 5 }] }))
    })
  }
})

test('decodes mixed packed and unpacked sample numbers in order', () => {
  const locations = '0801' + '0a020203' + '088080808001'
  const values = '1000' + '120104' + '108080808001'
  const sample = Sample.decode(hexToBuf(locations + values))

  assert.deepStrictEqual(sample.locationId, [1, 2, 3, 2n ** 28n])
  assert.deepStrictEqual(sample.value, [0, 4, 2n ** 28n])
})

test('ignores incomplete unpacked sample numbers at the end of a range', () => {
  const preceding = '0805' + '1007'
  for (const tag of ['08', '10']) {
    for (const tail of [tag, tag + '80']) {
      const buffer = hexToBuf(preceding + tail + '01')
      const sample = Sample.decode(buffer, 0, buffer.length - 1)

      assert.deepStrictEqual(sample.locationId, [5])
      assert.deepStrictEqual(sample.value, [7])
    }
  }
})

test('decodes an unpacked field whose range extends past the input', () => {
  const buffer = hexToBuf('080510')
  const sample = Sample.decode(buffer, 0, buffer.length + 1)

  assert.deepStrictEqual(sample.locationId, [5])
  assert.deepStrictEqual(sample.value, [0])
  assert.deepStrictEqual(Sample.decode(hexToBuf('08'), 0, 2).locationId, [0])
})

test('decodes large sample values after reusing a cache entry', () => {
  const first = 2n ** 32n + 2n
  const second = 2n ** 33n + 1n
  const values = [first, first, second, first]
  const sample = new Sample({ value: values })

  assert.deepStrictEqual(Sample.decode(sample.encode()).value, values)
})

test('ignores a packed location ID cut off by the end of the range', () => {
  const buffer = hexToBuf('0a03018001')

  assert.deepStrictEqual(Sample.decode(buffer, 0, 4).locationId, [1])
  assert.deepStrictEqual(Sample.decode(buffer).locationId, [1, 128])
})

test('decoding locations and functions of a profile', async (t) => {
  const unknownField = '7801'
  const location = new Location({ id: 1, mappingId: 2, address: 3, line: [{ functionId: 4, line: 5 }], isFolded: true })
  const locationFields = '0801' + '1002' + '1803' + '2801'
  const locationCases: Array<[string, string]> = [
    ['a location', locationFields + '2204' + '08041005'],
    ['a location with an unknown field', unknownField + locationFields + '2204' + '08041005'],
    ['a line with an unknown field', locationFields + '2206' + unknownField + '08041005'],
    ['a line of 128 bytes', locationFields + '228001' + '08041005'.repeat(32)]
  ]
  for (const [name, encoded] of locationCases) {
    await t.test(name, () => {
      const buffer = hexToBuf(`22${hexVarInt(encoded.length / 2)}${encoded}`)

      const decoded = Profile.decode(buffer)

      assert.deepStrictEqual(decoded.location, [location])
    })
  }

  const func = new Function({ id: 1, name: 2, systemName: 3, filename: 4, startLine: 300 })
  const functionFields = '0801' + '1002' + '1803' + '2004' + '28ac02'
  const functionCases: Array<[string, string]> = [
    ['a function', functionFields],
    ['a function with an unknown field', unknownField + functionFields]
  ]
  for (const [name, encoded] of functionCases) {
    await t.test(name, () => {
      const buffer = hexToBuf(`2a${hexVarInt(encoded.length / 2)}${encoded}`)

      const decoded = Profile.decode(buffer)

      assert.deepStrictEqual(decoded.function, [func])
    })
  }
})

test('decoding samples whose stacks end with the same bytes', async (t) => {
  const cases: Array<[string, Array<number | bigint>[]]> = [
    ['shared callers', [[1, 2, 3, 4, 5, 6, 7, 8], [9, 4, 5, 6, 7, 8], [10, 11, 9, 4, 5, 6, 7, 8]]],
    ['identical stacks', [[300, 2, 3], [300, 2, 3]]],
    // 133 and 134 are encoded as 8501 and 8601
    ['IDs that differ in their first byte', [[133, 2], [134, 2], [1, 2], [133, 2]]],
    ['shared big IDs', [[1, 2n ** 63n, 2n ** 40n], [2n ** 63n, 2n ** 40n], [3, 2n ** 40n]]],
    ['an empty stack', [[1, 2], [], [1, 2]]],
    ['a long stack', [[1, 2], Array.from({ length: 20_000 }, (_, i) => i + 1), [1, 2]]]
  ]
  for (const [name, stacks] of cases) {
    await t.test(name, () => {
      const buffer = new Profile({ sample: stacks.map(locationId => ({ locationId })) }).encode()

      const decoded = Profile.decode(buffer)

      assert.deepStrictEqual(decoded.sample.map(sample => sample.locationId), stacks)
    })
  }

  await t.test('decoded after a range that extends past the buffer', () => {
    const declaring4Ids = hexToBuf('1206' + '0a0401')
    const outOfRange = Profile.decode(declaring4Ids, 0, 8)

    const decoded = Profile.decode(hexToBuf('1205' + '0a03010000'))

    assert.deepStrictEqual(outOfRange.sample[0].locationId, [1, 0, 0, 0])
    assert.deepStrictEqual(decoded.sample[0].locationId, [1, 0, 0])
  })

  await t.test('decoded again after mutations', () => {
    const buffer = hexToBuf('1205' + '0a03010203')
    Profile.decode(buffer).sample[0].locationId.fill(9)
    buffer[5] = 7

    const decoded = Profile.decode(buffer)

    assert.deepStrictEqual(decoded.sample[0].locationId, [1, 7, 3])
  })
})

function encodeStringTable(strings: StringTable) {
  return strings.strings.map(s => {
    const buf = new TextEncoder().encode(s)
    return `32${hexVarInt(buf.length)}${bufToHex(buf)}`
  }).join('')
}

function hexNum(d: number) {
  let hex = Number(d).toString(16);

  if (hex.length == 1) {
    hex = "0" + hex;
  }

  return hex;
}

function hexVarInt(num: number) {
  let n = BigInt(num)
  if (n < 0) {
    // take two's complement to encode negative number
    n = 2n ** 64n - n
  }
  let str = ''
  const maxbits = 7n
  const max = (1n << maxbits) - 1n
  while (n > max) {
    str += hexNum(Number((n & max) | (1n << maxbits)))
    n >>= maxbits
  }
  str += hexNum(Number(n))
  return str
}

function embeddedField(fieldBit: string, data: Encoding[]) {
  const encoded = fullEncoding(data)
  const size = hexVarInt(encoded.length / 2)
  return [fieldBit, size, encoded].join('')
}

function fullEncoding(encodings: Encoding[]) {
  return encodings.map(e => e.value).join('')
}

function hexToBuf(hex: string) {
  return Uint8Array.from((hex.match(/.{2}/g) || []).map(v => parseInt(v, 16)))
}

function bufToHex(buf: Uint8Array) {
  return Array.from(buf).map(hexNum).join('')
}

test('StringTable', async (t) => {
  await t.test('encodes correctly', async () => {
    const encodings = {
      '': '3200',
      'hello': '320568656c6c6f'
    }
    const table = new StringTable()
    assert.strictEqual(bufToHex(table.encode()), encodings[''])
    table.dedup('hello')
    assert.strictEqual(bufToHex(table.encode()), encodings[''] + encodings['hello'])
  })

  await t.test('encodes non-ASCII strings as TextEncoder does', async () => {
    const strings = ['é', '日本語', '😀 emoji', 'lone \uD800 high', 'lone \uDC00 low', 'x'.repeat(200) + 'ü']
    const table = new StringTable()
    for (const value of strings) {
      table.dedup(value)
    }
    const encoded = table.encode()
    assert.strictEqual(encoded.length, table.encodedLength)
    assert.strictEqual(bufToHex(encoded), encodeStringTable(table))
  })

  await t.test('re-encodes decoded strings byte for byte', async () => {
    // 0xff is not valid UTF-8, so the decoded string alone can't reproduce it
    const raw = hexToBuf('3200' + '3203' + '61ff62')
    const decoded = Profile.decode(raw).stringTable
    assert.strictEqual(bufToHex(decoded.encode()), bufToHex(raw))
  })

  await t.test('dedup finds decoded strings', () => {
    const { stringTable } = Profile.decode(hexToBuf('3200' + '320161' + '320162'))

    const positions = ['b', 'c', 'a', 'c'].map(value => stringTable.dedup(value))

    assert.deepStrictEqual(positions, [2, 3, 1, 3])
    assert.deepStrictEqual(stringTable.strings, ['', 'a', 'b', 'c'])
  })

  await t.test('owns decoded string bytes after the input changes', () => {
    for (const ArrayType of [Uint8Array, NodeBuffer]) {
      for (const length of [0, 1, 64, 65]) {
        const bytes = new Uint8Array(length).fill(0xff)
        const expected = Uint8Array.of(0x32, 0, 0x32, length, ...bytes)
        for (const [MessageType, field] of [[Profile, 0x32], [ProfilesDictionary, 0x2a]] as const) {
          const input = ArrayType.from([0xaa, field, 0, field, length, ...bytes, 0xaa])
          const decoded = MessageType.decode(input.subarray(1, -1))
          input.fill(0)
          assert.deepStrictEqual(decoded.stringTable.encode(), expected, `${ArrayType.name}, ${length} bytes`)
        }
      }
    }
  })

  await t.test('checks the capacity of supplied buffers', () => {
    for (const value of ['', 'hello', 'é日本😀\uD800', 'x'.repeat(127), 'x'.repeat(128)]) {
      const table = new StringTable()
      table.dedup(value)
      const expected = encodeStringTable(table)
      for (const ArrayType of [Uint8Array, NodeBuffer]) {
        for (const length of [0, table.encodedLength - 1]) {
          assert.throws(() => table.encode(new ArrayType(length)), { name: 'RangeError' })
        }
        for (const extra of [0, 1]) {
          const backing = new ArrayType(table.encodedLength + extra + 2).fill(0xaa)
          const target = backing.subarray(1, -1)
          assert.strictEqual(table.encode(target), target)
          assert.strictEqual(bufToHex(target.subarray(0, table.encodedLength)), expected)
          assert.strictEqual(backing[0], 0xaa)
          assert.strictEqual(backing[backing.length - 1], 0xaa)
          if (extra) {
            assert.strictEqual(target[table.encodedLength], 0xaa)
          }
        }
      }
    }
  })

  await t.test('works without the Buffer global', { skip: typeof globalThis.Buffer === 'undefined' }, () => {
    const result = spawnSync(process.execPath, [
      '--import', 'data:text/javascript,globalThis.Buffer=undefined',
      '--test', '--test-name-pattern=StringTable', fileURLToPath(import.meta.url),
    ], { encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: undefined } })
    assert.strictEqual(result.status, 0, result.stderr || result.stdout)
  })
})

function profileToObject(profile: any): object {
  profile.stringTable = profile.stringTable.strings
  return profile
}

test('StringTable.dedup rejects non-strings without changing the table', () => {
  const table = new StringTable()
  for (const value of [0, 42, 42n, undefined, null, {}, new Uint8Array([97])]) {
    assert.throws(() => Reflect.apply(table.dedup, table, [value]), {
      name: 'TypeError',
      message: 'StringTable.dedup expects a string',
    })
  }
  assert.deepStrictEqual(table.strings, [''])
  assert.strictEqual(table.dedup('42'), 1)
  assert.strictEqual(table.dedup('42'), 1)
})

test('Protobufjs compat', async (t) => {
  await t.test('encodes correctly', async () => {
    const profile = new Profile(profileData)
    const encodedProfile = profile.encode()
    const decodedProfile = decode(encodedProfile)
    assert.deepEqual(profileToObject(profile), toObject(decodedProfile, {longs: String, defaults: true}))
  })

  await t.test('decodes correctly', async () => {
    const buf = gunzipSync(fs.readFileSync('./testing/test.pprof'))
    assert.deepEqual(profileToObject(Profile.decode(buf)), toObject(decode(buf), {longs: String, defaults: true}))
  })
})

test('non-packed repeated fields', async (t: TestContext) => {
  // Go's runtime/pprof encodes Sample.value as non-packed repeated int64 (one
  // field occurrence per value). The decoder must append rather than overwrite
  // on each occurrence.

  await t.test(
    'decodes Sample value from non-packed repeated int64',
    async () => {
      // testing/non-packed-repeated.pprof has sampleType [samples/count, cpu/nanoseconds]
      // and one sample whose two values are stored as separate non-packed
      // varint fields.
      const buf = fs.readFileSync('./testing/non-packed-repeated.pprof')

      const profile = Profile.decode(buf)

      assert.deepEqual(profile.sample[0].value, [1, 10000000])
    },
  )

  await t.test(
    'decodes Sample locationId from non-packed repeated int64',
    async () => {
      // field 1 (locationId), wire 0: tag = (1 << 3) | 0 = 0x08
      // Two occurrences: value 5 → 08 05, value 7 → 08 07
      const sample = Sample.decode(hexToBuf('08050807'))

      assert.deepEqual(sample.locationId, [5, 7])
    },
  )

  await t.test(
    'decodes Profile comment from non-packed repeated int64',
    async () => {
      // field 13 (comment), wire 0: tag = (13 << 3) | 0 = 0x68
      // Two occurrences: value 3 → 68 03, value 9 → 68 09
      const profile = Profile.decode(hexToBuf('68036809'))

      assert.deepEqual(profile.comment, [3, 9])
    },
  )
})
