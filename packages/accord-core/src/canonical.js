// Canonical JSON for signing: the RFC 8785 (JCS) rules, restricted to the values Accord
// records use. Object keys are sorted by UTF-16 code units, there's no whitespace, and
// strings use JSON escaping. Numbers must be safe integers: money is in minor units and
// times are strings, so a float in a record is a bug and is rejected rather than guessed at.

/**
 * Serialise a value canonically.
 *
 * :param value: A JSON-compatible value with integer numbers only.
 * :return: The canonical JSON string.
 */
export function canonicalize(value) {
  if (value === null || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      throw new TypeError(`Accord records allow only safe integers, got ${value}`);
    }
    return String(value);
  }
  if (typeof value === "string") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalize).join(",")}]`;
  }
  if (typeof value === "object") {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(value[k])}`).join(",")}}`;
  }
  throw new TypeError(`Unsupported value in Accord record: ${typeof value}`);
}

/**
 * Return a record without its signature, which is what gets signed and verified.
 *
 * :param record: A record object.
 * :return: A shallow copy without the `signature` field.
 */
export function unsignedPart(record) {
  const { signature, ...rest } = record;
  return rest;
}
