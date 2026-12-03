import { test } from 'node:test'
import assert from 'node:assert/strict'
import { escapeBidiControls } from './display.ts'

const CONTROLS = [
  '\u061C',
  '\u200E',
  '\u200F',
  '\u202A',
  '\u202B',
  '\u202C',
  '\u202D',
  '\u202E',
  '\u2066',
  '\u2067',
  '\u2068',
  '\u2069',
]

test('escapes every bidi control that can reorder displayed text', () => {
  const escaped = CONTROLS.map(
    (control) => `\\u${control.codePointAt(0)?.toString(16).toUpperCase().padStart(4, '0')}`,
  ).join('')

  assert.equal(escapeBidiControls(CONTROLS.join('')), escaped)
})

test('shows a spoofable command in logical order', () => {
  assert.equal(
    escapeBidiControls('cp \u202Esecret.txt public.txt'),
    'cp \\u202Esecret.txt public.txt',
  )
})

test('leaves ordinary text and unrelated format characters alone', () => {
  const text = 'echo café \u200D \uFEFF done'

  assert.equal(escapeBidiControls(text), text)
})

test('is idempotent because an escaped control is plain text', () => {
  const once = escapeBidiControls('a\u2067b\u2069c')

  assert.equal(escapeBidiControls(once), once)
})
