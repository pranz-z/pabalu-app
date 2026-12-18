import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'
import { coordinatorApp, navigationApp, quirkApp, supabaseApp } from './swift-fixtures.js'

const scan = (files: Record<string, string>) => scanProject(fixture(files), undefined, false, { workers: 1 })
type Facts = Awaited<ReturnType<typeof scan>>

/** The answer key form: what each screen holds, which arrows leave it, and what each feature does. */
function summary(facts: Facts) {
  const name = new Map(facts.features.map(feature => [feature.id, feature.name]))
  return {
    screens: Object.fromEntries(facts.pages.map(page => [page.route, {
      features: page.featureIds.map(id => name.get(id)).sort(),
      opens: [...new Set((page.opens ?? []).map(item => item.to))].sort(),
    }])),
    features: Object.fromEntries(facts.features.map(feature => [feature.name, {
      reads: [...feature.reads].sort(),
      writes: [...new Set(feature.writes.map(write => write.model))].sort(),
      opens: [...new Set((feature.opens ?? []).map(item => item.to))].sort(),
      unknowns: [...new Set(feature.unknowns.map(item => item.cause))].sort(),
      outside: (feature.outside ?? []).map(item => item.reason).sort(),
    }])),
  }
}

const swiftLines = (...lines: string[]) => lines.join('\n') + '\n'
const none = { reads: [], writes: [], opens: [], unknowns: [], outside: [] }
const phone = (name: string) => `Keeps data on this phone (${name}), which Pabalu doesn't follow`
const server = (name: string) => `Uses ${name} to call another server, which Pabalu doesn't follow`

test('SwiftUI: tabs, a link by value, a sheet, Firestore, UserDefaults, URLSession, SwiftData and a state layer', async () => {
  const facts = await scan(navigationApp)
  expect(facts.stack?.map(item => item.id)).toContain('swift')
  expect(summary(facts)).toEqual({
    screens: {
      '/': { features: [], opens: [] },
      FeedView: { features: ['FeedView loads', 'Open Read', 'Press New'].sort(), opens: [] },
      PostView: { features: ['PostView loads', 'Press Delete', 'Press Share'].sort(), opens: [] },
      ComposeView: { features: ['Press Send'], opens: [] },
      SettingsView: { features: ['SettingsView loads', 'Open About'].sort(), opens: [] },
      AboutView: { features: [], opens: [] },
    },
    features: {
      'FeedView loads': { ...none, reads: ['posts'] },
      'Open Read': { ...none, opens: ['PostView'] },
      'Press New': { ...none, opens: ['ComposeView'] },
      'PostView loads': { ...none, outside: [phone('UserDefaults'), phone('UserDefaults')] },
      'Press Delete': { ...none, writes: ['posts'] },
      'Press Share': { ...none, unknowns: ['swift.state'] },
      'Press Send': { ...none, writes: ['posts'], outside: [server('URLSession')] },
      'SettingsView loads': { ...none, outside: [phone('SwiftData')] },
      'Open About': { ...none, opens: ['AboutView'] },
    },
  })
  // A UIKit screen is not read, and that is said, never drawn as if it were read.
  expect(facts.diagnostics.map(item => item.file + ':' + item.line)).toContain('Legacy.swift:2')
})

test('Supabase: a client held in a global, a protocol with one conformer, auth and a table named at run time', async () => {
  const facts = await scan(supabaseApp)
  expect(facts.stack?.map(item => item.id)).toContain('swift')
  expect(summary(facts).features).toEqual({
    'ShopView loads': { ...none, reads: ['products'] },
    'Press Add': { ...none, writes: ['cart_items'] },
    'Press Sign out': { ...none, unknowns: ['supabase.query'] },
    'Press Cheaper': { ...none, unknowns: ['supabase.query'] },
  })
})

test('quirks: enum paths, a view and a model of one name, key path setters, your own presenters, taps on any view and bad syntax', async () => {
  const facts = await scan(quirkApp)
  const s = summary(facts)
  // `Path.events(vehicleID:).path` is read through the enum, a constant and an interpolation.
  expect(s.features['onTapGesture on line 9']).toEqual({ ...none, writes: ['vehicles/events'] })
  expect(s.features['When count changes']).toEqual({ ...none, writes: ['vehicles/events'] })
  // `if let x = try? await ...` is not a parse error, so the read is drawn.
  expect(s.features['Home loads']).toEqual({ ...none, reads: ['vehicles'] })
  // A key path setter opens the sheet its binding presents, even through a presenter of the app's own.
  expect(s.features['Press Open']).toEqual({ ...none, opens: ['Detail'], unknowns: ['swift.state'] })
  // A closure handed to one of the app's own views is how it reports back, and the model of the same name is not mistaken for it.
  expect(s.features['onSaved on line 11']).toEqual({ ...none, writes: ['saved'] })
  // A sheet nothing ever sets is said, so is a move no screen reaches (a deep link handler), and so is code the reader cannot read.
  expect(facts.diagnostics.map(item => item.file + ':' + item.line).sort()).toEqual(['Broken.swift:3', 'DeepLinks.swift:5', 'Home.swift:16'])
  expect(facts.pages.map(page => page.route).sort()).toEqual(['/', 'Detail', 'Other'])
})

test('a Swift project does not change how a web project is read', async () => {
  const facts = await scan({ 'package.json': JSON.stringify({ name: 'web', dependencies: { react: '^18.0.0' } }), 'src/App.tsx': 'export const App = () => null\n' })
  expect(facts.stack?.map(item => item.id) ?? []).not.toContain('swift')
})

test('a value appended to a NavigationPath opens the one screen the app has for values, with three-argument onChange', async () => {
  const s = summary(await scan({
    'A.swift': swiftLines(
      'import SwiftUI',
      '@main struct App1: App { var body: some Scene { WindowGroup { Home() } } }',
      'struct Country: Hashable { var code: String }',
      'struct Routing { var countryCode: String? }',
      'struct Home: View {',
      '  @State private var countries: [Country] = []',
      '  @State internal var navigationPath = NavigationPath()',
      '  @State private var routing = Routing()',
      '  var body: some View {',
      '    NavigationStack(path: $navigationPath) {',
      '      List(countries, id: \\.code) { country in NavigationLink(value: country) { Text("c") } }',
      '      .navigationDestination(for: Country.self) { country in Details(country: country) }',
      '      .onChange(of: routing.countryCode, initial: true, { _, code in',
      '        guard let country = countries.first(where: { $0.code == code }) else { return }',
      '        navigationPath.append(country)',
      '      })',
      '    }',
      '  }',
      '}',
      'struct Details: View { let country: Country; var body: some View { Text("d") } }'),
  }))
  expect(s.features['Open c']).toEqual({ ...none, opens: ['Details'] })
  expect(s.features['When routing.countryCode changes']).toEqual({ ...none, opens: ['Details'] })
})

test('a coordinator picks the root, an enum picks the tab and the sign-in step, and a view model is built with its screen', async () => {
  const facts = await scan(coordinatorApp)
  const s = summary(facts)
  // Every screen the root, the sign-in flow and the tab bar choose between is a screen. A loading state is not a choice of screens.
  expect(Object.keys(s.screens).sort()).toEqual(['CartView', 'CodeStep', 'EmailStep', 'HomeView', 'MainView', 'SignInView', 'SplashView'])
  // Several roots are not any one of them, so none is called "/".
  expect(facts.pages.map(page => page.route)).not.toContain('/')
  // A view model passed in builds with its screen, so its init is the screen's load. A shared store that reaches data is said.
  expect(s.features['HomeView loads']).toEqual({ ...none, reads: ['featured'], unknowns: ['swift.state'] })
  // Setting the value that picks the screen changes the screen. That is not drawn as a move, and is said.
  expect(facts.diagnostics.map(item => item.file + ':' + item.line)).toContain('Coordinator.swift:13')
})
