// A value written into the source of a fixture a test generates (a plugin's
// host half, mostly). JSON.stringify alone is no source literal: it leaves
// `<`, `>` and `/` as they are — `</script>` would close an inline script —
// and the line separators U+2028 and U+2029, which end a line in older
// JavaScript. Each is written as its \u escape here, which reads back as the
// same value in JavaScript and in JSON.

const UNSAFE = /[<>/\u2028\u2029]/g;

const escaped = (char: string): string => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`;

/** A string or other JSON value as a JavaScript source literal. */
export function sourceLiteral(value: unknown): string {
  return JSON.stringify(value).replace(UNSAFE, escaped);
}
