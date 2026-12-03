/**
 * Unicode bidirectional controls are invisible in a terminal and in a `<pre>`.
 * A command can therefore display in a different order than the shell executes.
 * Escape them only when text is shown to a person: the executed command keeps
 * its original code points.
 */
const BIDI_CONTROLS = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g

export function escapeBidiControls(text: string): string {
  return text.replace(BIDI_CONTROLS, (character) => {
    const code = character.codePointAt(0) ?? 0
    return `\\u${code.toString(16).toUpperCase().padStart(4, '0')}`
  })
}
