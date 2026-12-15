/**
 * Unless explicitly stated otherwise all files in this repository are licensed under the MIT License.
 *
 * This product includes software developed at Datadog (https://www.datadoghq.com/  Copyright 2026 Datadog, Inc.
 */

/* Internal protobuf wire-format helpers shared by the codecs. */

const lowMax = 2 ** 32 - 1
const lowMaxPlus1 = lowMax + 1
// Largest high 32 bits of a 64-bit integer that still fits in a safe integer.
const safeHighMax = 2 ** 21 - 1

export type Numeric = number | bigint

export const kTypeVarInt = 0
export const kTypeFixed64 = 1
export const kTypeLengthDelim = 2
export const kTypeFixed32 = 5

// Prefer Buffer.from for speed; use TextEncoder in browsers.
export const toUtf8 = typeof Buffer === 'undefined'
  ? (value: string) => new TextEncoder().encode(value)
  : (value: string) => Buffer.from(value, 'utf8')

/* Private helpers. */

// Returns the index after the varint at `start`, or `end` if it is cut off
export function varintEnd(buffer: Uint8Array, start: number, end: number): number {
  while (start < end && buffer[start++] >= 0b10000000);
  return start
}

/** Decodes a varint of 5 or more bytes, or of any length in malformed input. */
function decodeBigNumber(buffer: Uint8Array, start = 0): bigint {
  // Bitwise operators support only 32 bits, so decode each half separately
  let low32 = 0
  let high32 = 0
  let length = 0
  let byte: number
  do {
    byte = buffer[start + length]
    const bits = byte & 0b01111111
    const shift = 7 * length
    if (shift < 28) {
      low32 |= bits << shift
    } else if (shift === 28) {
      // The fifth byte's low 4 bits are in one half and its high 3 in the other
      low32 |= bits << 28
      high32 = bits >>> 4
    } else {
      high32 |= bits << (shift - 32)
    }
    length++
  } while (byte >= 0b10000000 && length < 10)

  // The first 9 bytes hold 63 bits, so the tenth can hold only one
  const exceeds64Bits = length === 10 && byte > 1
  if (exceeds64Bits) return decodeOversizedNumber(buffer, start)

  return toCachedBigUint64(low32, high32)
}

const bigintView = new DataView(new ArrayBuffer(8))

function toBigUint64(low32: number, high32: number): bigint {
  // Compiles to one inline allocation, unlike BigInt()
  bigintView.setInt32(0, low32, true)
  bigintView.setInt32(4, high32, true)
  return bigintView.getBigUint64(0, true)
}

const bigintCacheBits = 12

// Profiles repeat the same few 64-bit IDs, so reusing their bigints avoids most
// allocations. Each slot holds the last bigint whose hash is the slot's index, and
// its halves, which are faster to compare than bigints.
class BigintCache {
  bigints = new Array<bigint>(2 ** bigintCacheBits).fill(0n)
  low32s = new Int32Array(this.bigints.length)
  high32s = new Int32Array(this.bigints.length)
}
// Allocated on first use, so a program that only encodes never allocates it
let bigintCache: BigintCache | undefined

function bigintCacheSlot(low32: number, high32: number): number {
  // https://en.wikipedia.org/wiki/Hash_function#Fibonacci_hashing
  return Math.imul(low32 ^ high32, 0x9e3779b1) >>> (32 - bigintCacheBits)
}

function toCachedBigUint64(low32: number, high32: number): bigint {
  const { bigints, low32s, high32s } = bigintCache ??= new BigintCache()
  const slot = bigintCacheSlot(low32, high32)
  if (low32s[slot] !== low32 || high32s[slot] !== high32) {
    low32s[slot] = low32
    high32s[slot] = high32
    bigints[slot] = toBigUint64(low32, high32)
  }
  return bigints[slot]
}

// Decodes a malformed varint whose value exceeds 64 bits
function decodeOversizedNumber(buffer: Uint8Array, start: number): bigint {
  // The low 4 bytes hold 28 bits and the rest at most 42, so both fit in a
  // Number exactly
  let lo = 0
  let hi = 0
  let fac = 1
  let i = 0
  let byte
  do {
    byte = buffer[start + i]
    if (i < 4) {
      lo |= (byte & 0b01111111) << (7 * i)
    } else {
      hi += (byte & 0b01111111) * fac
      fac *= 128
    }
    i++
  } while (byte >= 0b10000000)
  return (BigInt(hi) << 28n) | BigInt(lo)
}

// Decodes a varint of at most 4 bytes spanning buffer[start..end)
function decodeSmallNumber(buffer: Uint8Array, start: number, end: number): number {
  let value = 0
  for (let i = start; i < end; i++) {
    value |= (buffer[i] & 0b01111111) << (7 * (i - start))
  }
  return value
}

function long(number: Numeric): Array<number> {
  if (typeof number === 'bigint') {
    return [Number(BigInt.asUintN(32, number >> 32n)), Number(BigInt.asUintN(32, number))]
  }

  const sign = number < 0
  if (sign) {
    number = -number
  }

  let lo = (number >>> 0) % lowMaxPlus1
  let hi = (number / lowMaxPlus1) >>> 0

  if (sign) {
    hi = ~hi >>> 0
    lo = ~lo >>> 0
    if (++lo > lowMax) {
      lo = 0
      if (++hi > lowMax) {
        hi = 0
      }
    }
  }

  return [hi, lo]
}

/** The tag of a field: its number and wire type, as encoded before its value. */
function fieldTag(field: number, wireType: number): number {
  return field * 8 + wireType
}

export function measureTag(field: number): number {
  // Tags of fields 1 to 15 fit in one byte
  return field < 16 ? 1 : measureNumber(fieldTag(field, 0))
}

export function encodeTag(buffer: Uint8Array, offset: number, field: number, wireType: number): number {
  if (field < 16) {
    buffer[offset++] = fieldTag(field, wireType)
    return offset
  }
  return encodeNumber(buffer, offset, fieldTag(field, wireType))
}

/* Message helpers. */

// Decodes the varint spanning buffer[start..end)
export function decodeNumber(buffer: Uint8Array, start = 0, end = buffer.length): Numeric {
  if (end - start > 4) return decodeBigNumber(buffer, start)
  return decodeSmallNumber(buffer, start, end)
}

// Slicing this allocates each result once at its final size, unlike growing one
const decodedNumbers: Array<Numeric> = []

export function decodeNumbers(buffer: Uint8Array, from = 0, to = buffer.length): Array<Numeric> {
  // Ignore a varint cut off by the end of the range
  while (to > from && buffer[to - 1] >= 0b10000000) to--

  let count = 0
  let index = from
  while (index < to) {
    const start = index
    let value = 0
    let shift = 0
    for (; shift < 28; shift += 7) {
      const byte = buffer[index++]
      value |= (byte & 0b01111111) << shift
      const isLastByte = (byte & 0b10000000) === 0
      if (isLastByte) break
    }

    const isBig = shift === 28
    if (isBig) index = varintEnd(buffer, index, to)
    decodedNumbers[count++] = isBig ? decodeBigNumber(buffer, start) : value
  }

  const numbers = decodedNumbers.slice(0, count)
  // Keeping a rare long field would retain its memory forever
  if (count > 2 ** 14) decodedNumbers.length = 0
  return numbers
}

const twoTo63 = 2n ** 63n
const twoTo64 = 2n ** 64n

/**
 * Interprets an unsigned varint as int64 or int32. Negative values use 10 bytes
 * and decode as bigints >= 2^63.
 */
export function toSigned(number: Numeric): Numeric {
  return typeof number === 'bigint' && number >= twoTo63 ? number - twoTo64 : number
}

/** Decodes a little-endian uint64 as a number if safe, or a bigint otherwise. */
export function decodeFixed64(buffer: Uint8Array, start = 0): Numeric {
  const lo = (buffer[start] | buffer[start + 1] << 8 | buffer[start + 2] << 16 | buffer[start + 3] << 24) >>> 0
  const hi = (buffer[start + 4] | buffer[start + 5] << 8 | buffer[start + 6] << 16 | buffer[start + 7] << 24) >>> 0
  return hi <= safeHighMax
    ? hi * lowMaxPlus1 + lo
    : BigInt(hi) << 32n | BigInt(lo)
}

export function decodeFixed64s(buffer: Uint8Array, from = 0, to = buffer.length): Array<Numeric> {
  const values = []
  for (let i = from; i + 8 <= to; i += 8) {
    values.push(decodeFixed64(buffer, i))
  }
  return values
}

export function decodeDouble(buffer: Uint8Array, start = 0): number {
  return new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength).getFloat64(start, true)
}

export function push<T>(value: T, list?: Array<T>): Array<T> {
  if (list == null) {
    return [value]
  }
  list.push(value)
  return list
}

export function pushAll<T>(values: Array<T>, list?: Array<T>): Array<T> {
  if (list == null) {
    return values
  }
  for (const value of values) {
    list.push(value)
  }
  return list
}

export function measureNumber(number: Numeric): number {
  let lo: number
  if (typeof number === 'number' && number >= 0 && number <= lowMax) {
    if (number === 0) {
      return 0
    }
    lo = number
  } else {
    if (number === 0n) {
      return 0
    }
    const words = long(number)
    const hi = words[0]
    lo = words[1]
    if (hi !== 0) {
      const c = hi >>> 24
      if (c !== 0) {
        return c < 128 ? 9 : 10
      }
      const b = (lo >>> 28 | hi << 4) >>> 0
      if (b < 16384) {
        return b < 128 ? 5 : 6
      }
      return b < 2097152 ? 7 : 8
    }
  }

  if (lo < 16384) {
    return lo < 128 ? 1 : 2
  }
  if (lo < 268435456) {
    return lo < 2097152 ? 3 : 4
  }
  return 5
}

/**
 * The number of bytes the varint encoding of a number takes. measureNumber()
 * returns 0 for 0, so that fields with a default value can be omitted. A 0
 * that is encoded anyway, such as an empty string's length or a packed array
 * element, takes one byte, which this counts.
 */
export function varintLength(number: Numeric): number {
  return measureNumber(number) || 1
}

export function encodeNumber(buffer: Uint8Array, i: number, number: Numeric): number {
  let lo = number as number
  if (typeof number !== 'number' || number < 0 || number > lowMax) {
    const words = long(number)
    let hi = words[0]
    lo = words[1]
    while (hi) {
      buffer[i++] = lo & 127 | 128
      lo = (lo >>> 7 | hi << 25) >>> 0
      hi >>>= 7
    }
  }

  lo >>>= 0
  while (lo > 127) {
    buffer[i++] = lo & 127 | 128
    lo = lo >>> 7
  }
  buffer[i++] = lo

  return i
}

export function encodeFixed64(buffer: Uint8Array, i: number, number: Numeric): number {
  const [hi, lo] = long(number)
  buffer[i++] = lo & 255
  buffer[i++] = lo >>> 8 & 255
  buffer[i++] = lo >>> 16 & 255
  buffer[i++] = lo >>> 24
  buffer[i++] = hi & 255
  buffer[i++] = hi >>> 8 & 255
  buffer[i++] = hi >>> 16 & 255
  buffer[i++] = hi >>> 24
  return i
}

/**
 * Payload lengths for one encode, recorded in length-prefix order and read
 * back sequentially to avoid remeasuring. No state is stored on the messages;
 * the context is passed through measuring and encoding instead.
 */
export type EncodeContext = {
  lengths: number[]
  cursor: number
}

/**
 * Yields to the event loop. Uses setImmediate where available (Node.js), and
 * falls back to setTimeout in browsers, which lack setImmediate.
 */
export function yieldToEventLoop(): Promise<void> {
  return typeof setImmediate === 'function'
    ? new Promise(resolve => setImmediate(resolve))
    : new Promise(resolve => setTimeout(resolve, 0))
}

export function newEncodeContext(): EncodeContext {
  return { lengths: [], cursor: 0 }
}

/**
 * Measures before encoding and records submessage lengths in an EncodeContext.
 * Do not mutate the message until encoding completes.
 */
export abstract class Message {
  /** The encoded length of the message in bytes. */
  get length(): number {
    return this._measure(newEncodeContext())
  }

  /** Measures the message, recording its submessages' lengths in `context`. */
  abstract _measure(context: EncodeContext): number

  /** Encodes the message, reading its submessages' lengths from `context`. */
  abstract _encodeToBuffer(buffer: Uint8Array, offset: number, context: EncodeContext): number

  /** Encodes into the given buffer or a new one. Throws RangeError if too small. */
  encode(buffer?: Uint8Array): Uint8Array {
    const context = newEncodeContext()
    const length = this._measure(context)
    const target = prepareBuffer(buffer, length)
    verifyEncodedLength(this._encodeToBuffer(target, 0, context), length)
    return target
  }
}

/** Allocates a buffer if needed; throws RangeError if the given one is too small. */
export function prepareBuffer(buffer: Uint8Array | undefined, length: number): Uint8Array {
  if (buffer === undefined) return new Uint8Array(length)
  if (buffer.length < length) {
    throw new RangeError(`Buffer of ${buffer.length} bytes is too small for a message of ${length} bytes`)
  }
  return buffer
}

/**
 * Rejects length mismatches caused by a codec bug or mutation during encoding.
 */
export function verifyEncodedLength(end: number, length: number) {
  if (end !== length) {
    throw new Error(`Encoded ${end} bytes but measured ${length}`)
  }
}

/*
 * Field helpers take a field number. Singular fields omit default values, and
 * message fields are omitted only if undefined. Repeated fields encode every
 * element, defaults included, so indices are preserved; only an empty array
 * is omitted. `always` preserves scalar defaults for oneof members and
 * repeated string elements.
 */

export function measureNumberField(field: number, number: Numeric, always = false): number {
  const length = measureNumber(number)
  if (length) return measureTag(field) + length
  return always ? measureTag(field) + 1 : 0
}

export function encodeNumberField(buffer: Uint8Array, offset: number, field: number, number: Numeric, always = false): number {
  if (!number && !always) return offset
  offset = encodeTag(buffer, offset, field, kTypeVarInt)
  return encodeNumber(buffer, offset, number)
}

export function measureBoolField(field: number, value: boolean, always = false): number {
  return value || always ? measureTag(field) + 1 : 0
}

export function encodeBoolField(buffer: Uint8Array, offset: number, field: number, value: boolean, always = false): number {
  if (!value && !always) return offset
  offset = encodeTag(buffer, offset, field, kTypeVarInt)
  buffer[offset++] = value ? 1 : 0
  return offset
}

function measurePackedNumbers(values: Numeric[]): number {
  let total = 0
  for (const value of values) {
    // Arrays should always include zeros to keep positions consistent
    total += varintLength(value)
  }
  return total
}

export function measurePackedNumbersField(field: number, values: Numeric[], context: EncodeContext): number {
  // Packed arrays are encoded as Tag,Len,ConcatenatedElements
  const total = measurePackedNumbers(values)
  if (!total) {
    return 0
  }
  context.lengths.push(total)
  return measureTag(field) + measureNumber(total) + total
}

export function encodePackedNumbersField(buffer: Uint8Array, offset: number, field: number, values: Numeric[], context: EncodeContext): number {
  if (!values.length) {
    return offset
  }
  offset = encodeTag(buffer, offset, field, kTypeLengthDelim)
  offset = encodeNumber(buffer, offset, context.lengths[context.cursor++])
  for (const value of values) {
    offset = encodeNumber(buffer, offset, value)
  }
  return offset
}

export function measureFixed64Field(field: number, number: Numeric): number {
  return number ? measureTag(field) + 8 : 0
}

export function encodeFixed64Field(buffer: Uint8Array, offset: number, field: number, number: Numeric): number {
  if (!number) return offset
  offset = encodeTag(buffer, offset, field, kTypeFixed64)
  return encodeFixed64(buffer, offset, number)
}

export function measurePackedFixed64Field(field: number, values: Numeric[]): number {
  const total = values.length * 8
  return total ? measureTag(field) + measureNumber(total) + total : 0
}

export function encodePackedFixed64Field(buffer: Uint8Array, offset: number, field: number, values: Numeric[]): number {
  if (!values.length) return offset
  offset = encodeTag(buffer, offset, field, kTypeLengthDelim)
  offset = encodeNumber(buffer, offset, values.length * 8)
  for (const value of values) {
    offset = encodeFixed64(buffer, offset, value)
  }
  return offset
}

// Only +0 is the default value of a double field; -0 and NaN are encoded.
export function measureDoubleField(field: number, value: number, always = false): number {
  return Object.is(value, 0) && !always ? 0 : measureTag(field) + 8
}

export function encodeDoubleField(buffer: Uint8Array, offset: number, field: number, value: number, always = false): number {
  if (Object.is(value, 0) && !always) return offset
  offset = encodeTag(buffer, offset, field, kTypeFixed64)
  new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength).setFloat64(offset, value, true)
  return offset + 8
}

function measureLengthDelim(field: number, length: number, always: boolean): number {
  if (!length && !always) return 0
  return measureTag(field) + varintLength(length) + length
}

export function measureBytesField(field: number, bytes: Uint8Array, always = false): number {
  return measureLengthDelim(field, bytes.length, always)
}

export function encodeBytesField(buffer: Uint8Array, offset: number, field: number, bytes: Uint8Array, always = false): number {
  if (!bytes.length && !always) return offset
  offset = encodeTag(buffer, offset, field, kTypeLengthDelim)
  offset = encodeNumber(buffer, offset, bytes.length)
  buffer.set(bytes, offset)
  return offset + bytes.length
}

/** UTF-8 byte length; lone surrogates become U+FFFD (3 bytes), as in TextEncoder. */
export function utf8Length(string: string): number {
  let length = string.length
  for (let i = 0; i < string.length; i++) {
    const code = string.charCodeAt(i)
    if (code < 0x80) {
      continue
    }
    if (code < 0x800) {
      length += 1
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < string.length &&
      (string.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      length += 2
      i++
    } else {
      length += 2
    }
  }
  return length
}

const textEncoder = new TextEncoder()
// Decode strings exactly as encoded. TextDecoder would otherwise strip a
// leading U+FEFF as a byte order mark, which other protobuf implementations
// keep: https://encoding.spec.whatwg.org/#dom-textdecoderoptions-ignorebom
const textDecoder = new TextDecoder('utf-8', { ignoreBOM: true })

export function measureStringField(field: number, string: string, always = false): number {
  return measureLengthDelim(field, utf8Length(string), always)
}

export function encodeStringField(buffer: Uint8Array, offset: number, field: number, string: string, always = false): number {
  if (!string && !always) return offset
  const length = utf8Length(string)
  offset = encodeTag(buffer, offset, field, kTypeLengthDelim)
  offset = encodeNumber(buffer, offset, length)
  textEncoder.encodeInto(string, buffer.subarray(offset, offset + length))
  return offset + length
}

export function measureStringArrayField(field: number, strings: string[]): number {
  let total = 0
  for (const string of strings) {
    total += measureStringField(field, string, true)
  }
  return total
}

export function encodeStringArrayField(buffer: Uint8Array, offset: number, field: number, strings: string[]): number {
  for (const string of strings) {
    offset = encodeStringField(buffer, offset, field, string, true)
  }
  return offset
}

export function decodeString(buffer: Uint8Array, start = 0, end = buffer.length): string {
  const isWhole = start === 0 && end === buffer.length
  return textDecoder.decode(isWhole ? buffer : buffer.subarray(start, end))
}

export function measureMessageField(field: number, message: Message | undefined, context: EncodeContext): number {
  if (message === undefined) return 0
  // Reserve the parent's slot first to match length-prefix order.
  const slot = context.lengths.push(0) - 1
  const length = message._measure(context)
  context.lengths[slot] = length
  return measureTag(field) + varintLength(length) + length
}

export function encodeMessageField(buffer: Uint8Array, offset: number, field: number, message: Message | undefined, context: EncodeContext): number {
  if (message === undefined) return offset
  offset = encodeMessageFieldHeader(buffer, offset, field, context)
  return message._encodeToBuffer(buffer, offset, context)
}

/** Encodes a message field's tag and recorded length, for encoding its fields separately. */
export function encodeMessageFieldHeader(buffer: Uint8Array, offset: number, field: number, context: EncodeContext): number {
  offset = encodeTag(buffer, offset, field, kTypeLengthDelim)
  return encodeNumber(buffer, offset, context.lengths[context.cursor++])
}

export function measureMessageArrayField(field: number, messages: Message[], context: EncodeContext): number {
  let total = 0
  for (const message of messages) {
    total += measureMessageField(field, message, context)
  }
  return total
}

export function encodeMessageArrayField(buffer: Uint8Array, offset: number, field: number, messages: Message[], context: EncodeContext): number {
  for (const message of messages) {
    offset = encodeMessageField(buffer, offset, field, message, context)
  }
  return offset
}

/*
 * Skip mismatched wire types like unknown fields. An undefined wire type means
 * the caller omitted it when calling decodeValue directly, and is accepted.
 */

export function isVarInt(wireType: number | undefined): boolean {
  return wireType === undefined || wireType === kTypeVarInt
}

export function isLengthDelim(wireType: number | undefined): boolean {
  return wireType === undefined || wireType === kTypeLengthDelim
}

export function isFixed64(wireType: number | undefined): boolean {
  return wireType === undefined || wireType === kTypeFixed64
}

/** Accepts both packed and unpacked varints for repeated fields. */
export function isPackedOrVarInt(wireType: number | undefined): boolean {
  return isVarInt(wireType) || wireType === kTypeLengthDelim
}

/**
 * Decodes buffer[from..to), passing each field's number, value range and wire
 * type to the decoder. Ranges exclude length prefixes and are capped at `to`.
 * Decodes into `into` if given, allowing the field decoder to merge occurrences.
 */
export function decodeFields<T>(
  buffer: Uint8Array,
  decoder: (data: T, field: number, buffer: Uint8Array, start: number, end: number, wireType: number) => void,
  from = 0,
  to = buffer.length,
  into?: T
): T {
  const data = into ?? {} as T
  let index = from

  while (index < to) {
    let tagValue = buffer[index++]
    if (tagValue >= 0b10000000) {
      // Tags of fields 16 and above span multiple bytes
      tagValue &= 0b01111111
      let byte
      let fac = 128
      do {
        byte = buffer[index++]
        tagValue += (byte & 0b01111111) * fac
        fac *= 128
      } while (byte >= 0b10000000 && index < to)
    }
    const field = tagValue < 0x80000000 ? tagValue >>> 3 : Math.floor(tagValue / 8)
    const mode = tagValue & 0b111

    let start = index
    let end = index
    switch (mode) {
      case kTypeVarInt:
        while (end < to && buffer[end++] >= 0b10000000);
        break
      case kTypeFixed64:
        end = Math.min(index + 8, to)
        break
      case kTypeLengthDelim: {
        while (start < to && buffer[start++] >= 0b10000000);
        const size = start - index > 4
          ? Number(decodeBigNumber(buffer, index))
          : decodeSmallNumber(buffer, index, start)
        end = Math.min(start + size, to)
        break
      }
      case kTypeFixed32:
        end = Math.min(index + 4, to)
        break
      default:
        throw new Error(`Unrecognized value type: ${mode}`)
    }

    decoder(data, field, buffer, start, end, mode)
    index = end
  }

  return data
}
