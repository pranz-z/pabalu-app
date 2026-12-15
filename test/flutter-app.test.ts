import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'
import { autoRouteApp, goRouterApp, navigatorApp, quirkApp } from './flutter-fixtures.js'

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

const none = { reads: [], writes: [], opens: [], unknowns: [], outside: [] }
const phone = (name: string) => `Keeps data on this phone (${name}), which Pabalu doesn't follow`
const server = (name: string) => `Uses ${name} to call another server, which Pabalu doesn't follow`

test('Navigator: named routes, a pushed page, Firestore, a phone store, http and a state layer', async () => {
  const facts = await scan(navigatorApp)
  expect(facts.stack?.map(item => item.id)).toContain('flutter')
  expect(summary(facts)).toEqual({
    screens: {
      '/': { features: ['HomeScreen loads', 'Press About', 'Press Add', 'Press Open', '_jump', '_remember', '_save', '_sync'].sort(), opens: [] },
      '/detail': { features: ['DetailScreen loads', '_remove'].sort(), opens: [] },
      '/settings': { features: ['_toggle'], opens: [] },
      AboutScreen: { features: [], opens: [] },
    },
    features: {
      'HomeScreen loads': { ...none, reads: ['comments', 'posts'] },
      'Press About': { ...none, opens: ['AboutScreen'] },
      'Press Add': { ...none, unknowns: ['flutter.state'] },
      'Press Open': { ...none, opens: ['/detail'] },
      '_jump': { ...none, unknowns: ['nav.dynamic'] },
      '_remember': { ...none, outside: [phone('SharedPreferences')] },
      '_save': { ...none, writes: ['likes'], opens: ['/detail'] },
      '_sync': { ...none, outside: [server('http')] },
      'DetailScreen loads': { ...none, reads: ['posts'] },
      '_remove': { ...none, writes: ['posts'] },
      '_toggle': { ...none, outside: [phone('SharedPreferences')] },
    },
  })
})

test('go_router: nested paths, names, a tap that picks its path at run time, and Supabase', async () => {
  const facts = await scan(goRouterApp)
  expect(facts.stack?.map(item => item.id)).toContain('flutter')
  expect(summary(facts)).toEqual({
    screens: {
      '/': { features: ['FeedScreen loads', 'Press Open post', 'Press Open nine', 'Press Log in', '_like', '_bump', '_go'].sort(), opens: [] },
      '/post/:id': { features: ['_delete'], opens: [] },
      '/login': { features: ['_signIn'], opens: [] },
    },
    features: {
      'FeedScreen loads': { ...none, reads: ['posts'] },
      'Press Open post': { ...none, opens: ['/post/:id'] },
      'Press Open nine': { ...none, opens: ['/post/:id'] },
      'Press Log in': { ...none, opens: ['/login'] },
      '_like': { ...none, writes: ['likes'] },
      '_bump': { ...none, unknowns: ['supabase.query'] },
      '_go': { ...none, unknowns: ['nav.dynamic'] },
      '_delete': { ...none, writes: ['posts'], opens: ['/'] },
      '_signIn': { ...none, unknowns: ['supabase.query'] },
    },
  })
})

test('auto_route: route classes, Dio, a phone store and a route held in a variable', async () => {
  const facts = await scan(autoRouteApp)
  expect(facts.stack?.map(item => item.id)).toContain('flutter')
  expect(summary(facts)).toEqual({
    screens: {
      '/': { features: ['Press Profile', 'Press Again', '_load', 'Press Pick'].sort(), opens: [] },
      '/profile': { features: ['_logout'], opens: [] },
    },
    features: {
      'Press Profile': { ...none, opens: ['/profile'] },
      'Press Again': { ...none, opens: ['/profile'] },
      '_load': { ...none, outside: [server('Dio')] },
      'Press Pick': { ...none, unknowns: ['nav.dynamic'] },
      '_logout': { ...none, opens: ['/'], outside: [phone('SharedPreferences')] },
    },
  })
})

test('quirks: generic builders, long closures, same-named classes, getters, run-time paths and bad syntax', async () => {
  const facts = await scan(quirkApp)
  const s = summary(facts)
  // A generic builder (FutureBuilder<int>(future: ...)) loads its data, the getter-held Firestore client resolves.
  expect(s.features['AScreen loads']).toEqual({ ...none, reads: ['items'] })
  // The A body is not mixed up with the B body of the same name, and a closure ending in another method is not that method.
  expect(s.features['Press Rename']).toEqual({ ...none, writes: ['items'] })
  // A query held in a variable that two branches fill is not guessed.
  expect(s.features['Press Search']).toEqual({ ...none, unknowns: ['firestore.target'] })
  // A page held in a field is part of the screen, and a tap set with a cascade (..onTap = ...) is a tap.
  expect(s.features['Press Pane']).toEqual({ ...none, writes: ['items'] })
  expect(Object.values(s.features).filter(feature => feature.opens.includes('/a'))).toHaveLength(1)
  // Code the Dart reader cannot read is said so (a note with its place), never drawn as if it were read.
  expect(facts.diagnostics.map(item => item.file + ':' + item.line)).toContain('lib/broken.dart:4')
  expect(facts.features.map(feature => feature.name)).not.toContain('Press Go')
  expect(facts.pages.map(page => page.route).sort()).toEqual(['/, /a', '/b'])
})

test('auto_route: an initial child takes its parent address, and a move no screen reaches is flagged', async () => {
  const facts = await scan({
    'pubspec.yaml': 'name: guarded\ndependencies:\n  flutter:\n    sdk: flutter\n  auto_route: ^7.0.0\n',
    'lib/router.dart': `import 'package:auto_route/auto_route.dart';
import 'pages.dart';

@AutoRouterConfig()
class AppRouter extends RootStackRouter {
  List<AutoRoute> get routes => [
    AutoRoute(page: LoginRoute.page, initial: true),
    AutoRoute(page: ShellRoute.page, path: '/shell', children: [AutoRoute(page: HomeRoute.page, initial: true)]),
  ];
}

class Guard extends AutoRouteGuard {
  void onNavigation(NavigationResolver resolver, StackRouter router) {
    resolver.redirectUntil(const LoginRoute(), replace: true);
  }
}
`,
    'lib/pages.dart': `import 'package:flutter/material.dart';
import 'package:auto_route/auto_route.dart';

@RoutePage()
class LoginPage extends StatelessWidget { Widget build(BuildContext c) => Text('a'); }
@RoutePage()
class ShellPage extends StatelessWidget { Widget build(BuildContext c) => Text('b'); }
@RoutePage()
class HomePage extends StatelessWidget { Widget build(BuildContext c) => Text('c'); }
`,
  })
  expect(facts.pages.map(page => page.route)).toContain('/shell')
  expect(facts.pages.map(page => page.route)).toContain('/')
  expect(facts.pages.map(page => page.route)).not.toContain('HomePage')
  expect(facts.diagnostics.map(item => item.file + ':' + item.line)).toContain('lib/router.dart:14')
})
