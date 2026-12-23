// The classification marking banner. This file is the one place where literal colors are allowed:
// the banner's colors are set by policy, not by the theme, and look the same in light and dark mode.

export type MarkingPosition = 'top' | 'top-bottom' | 'off'
export type MarkingForeground = '#000000' | '#ffffff'
export interface Marking { text: string; background: string; foreground: MarkingForeground; position: MarkingPosition }
export type MarkingPreset = 'unclassified' | 'cui' | 'confidential' | 'secret' | 'top-secret' | 'ts-sci'
export interface MarkingInput { preset?: MarkingPreset; text?: string; caveat?: string; background?: string; position?: MarkingPosition }

export const MARKING_PRESETS: Record<MarkingPreset, { label: string; background: string; foreground: MarkingForeground }> = {
  unclassified: { label: 'UNCLASSIFIED', background: '#007a33', foreground: '#ffffff' },
  cui: { label: 'CUI', background: '#502b85', foreground: '#ffffff' },
  confidential: { label: 'CONFIDENTIAL', background: '#0033a0', foreground: '#ffffff' },
  secret: { label: 'SECRET', background: '#c8102e', foreground: '#ffffff' },
  'top-secret': { label: 'TOP SECRET', background: '#ff8c00', foreground: '#000000' },
  'ts-sci': { label: 'TOP SECRET//SCI', background: '#fce83a', foreground: '#000000' },
}

export const MARKING_MAX_LENGTH = 80

function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16)
  const lin = (c: number) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255)
}

/** WCAG contrast ratio between two 6-digit hex colors. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
  return (hi + 0.05) / (lo + 0.05)
}

/** Turns stored banner settings into what is drawn. Throws on text over 80 characters or a color that is not 6-digit hex. */
export function resolveMarking(input: MarkingInput): Marking {
  const preset = input.preset ? MARKING_PRESETS[input.preset] : undefined
  const custom = input.text?.trim()
  const fallback = MARKING_PRESETS.unclassified
  const base = custom || (preset ?? fallback).label
  const caveat = input.caveat?.trim()
  const text = caveat ? `${base}//${caveat}` : base
  if (text.length > MARKING_MAX_LENGTH) throw new Error(`The marking is longer than ${MARKING_MAX_LENGTH} characters.`)

  let background = (preset ?? fallback).background
  let foreground: MarkingForeground = (preset ?? fallback).foreground
  if (input.background !== undefined && (!preset || custom)) {
    if (!/^#[0-9a-fA-F]{6}$/.test(input.background)) throw new Error('The marking color must be a 6-digit hex color such as #007a33.')
    background = input.background.toLowerCase()
    foreground = contrastRatio(background, '#000000') >= contrastRatio(background, '#ffffff') ? '#000000' : '#ffffff'
  }
  return { text, background, foreground, position: input.position ?? 'top' }
}
