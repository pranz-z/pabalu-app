export type PresetName = 'beginner' | 'senior'
export interface Preferences {
  preset: PresetName
  opensOn: 'learn' | 'design'
  explanations: 'full' | 'short' | 'off'
  detail: 'main' | 'every'
  glossary: boolean
  guessFirst: boolean
}

export interface Settings {
  onboarded: boolean
  guessOffered: boolean
  preferences: Preferences
  /** The first-run walkthrough: opened but not closed, finished on the bundled sample only, or done with. Absent before it opens. */
  tour?: 'pending' | 'sample' | 'done'
}

export function preset(name: PresetName): Preferences {
  return name === 'senior'
    ? { preset: name, opensOn: 'design', explanations: 'short', detail: 'every', glossary: false, guessFirst: false }
    : { preset: name, opensOn: 'learn', explanations: 'full', detail: 'main', glossary: true, guessFirst: false }
}

export const defaults: Settings = { onboarded: false, guessOffered: false, preferences: preset('beginner') }

export function parseSettings(value: unknown): Settings | undefined {
  if (!value || typeof value !== 'object') return
  const { onboarded, guessOffered, preferences, tour } = value as Partial<Settings>
  if (typeof onboarded !== 'boolean' || typeof guessOffered !== 'boolean' || !preferences) return
  if (tour !== undefined && tour !== 'pending' && tour !== 'sample' && tour !== 'done') return
  const { preset, opensOn, explanations, detail, glossary, guessFirst } = preferences
  if ((preset !== 'beginner' && preset !== 'senior') || (opensOn !== 'learn' && opensOn !== 'design') ||
      !['full', 'short', 'off'].includes(explanations) || (detail !== 'main' && detail !== 'every') ||
      typeof glossary !== 'boolean' || typeof guessFirst !== 'boolean') return
  return { onboarded, guessOffered, ...(tour && { tour }), preferences: { preset, opensOn, explanations, detail, glossary, guessFirst } }
}
