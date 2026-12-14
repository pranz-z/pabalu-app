import { expect, test } from 'vitest'
import { scanProject } from '../src/engine/index.js'
import { fixture } from './fixture.js'
import { expoApp, stackApp } from './react-native-fixtures.js'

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

test('Expo Router: screens, arrows and what each tap reads, saves or calls', async () => {
  const facts = await scan(expoApp)
  expect(facts.stack?.map(item => item.id)).toEqual(expect.arrayContaining(['react-native', 'expo', 'firestore']))
  expect(summary(facts)).toEqual({
    screens: {
      '/': { features: ['Home loads', 'layout loads', 'save', 'Press Open profile', 'jump', 'remember'].sort(), opens: ['/about'] },
      '/about': { features: ['layout loads'], opens: [] },
      '/done': { features: ['layout loads'], opens: ['/'] },
      '/product/[id]': { features: ['layout loads'], opens: [] },
    },
    features: {
      'Home loads': { ...none, reads: ['posts'] },
      'layout loads': { ...none, writes: ['visits'] },
      'save': { ...none, writes: ['likes'], opens: ['/done'] },
      'Press Open profile': { ...none, opens: ['/product/[id]'] },
      'jump': { ...none, unknowns: ['nav.dynamic'] },
      'remember': { ...none, outside: ["Keeps data on this phone (AsyncStorage), which Pabalu doesn't follow"] },
    },
  })
})

test('React Navigation: navigators in JSX, header of a tab, a shared component and nested tabs', async () => {
  const facts = await scan(stackApp)
  expect(summary(facts)).toEqual({
    screens: {
      Feed: { features: ['Feed loads', 'open', 'openChat'].sort(), opens: [] },
      Chat: { features: ['send'], opens: [] },
      Settings: { features: ['Press Sign out', 'Press Help'].sort(), opens: [] },
    },
    features: {
      'Feed loads': { ...none, reads: ['rooms'] },
      'open': { ...none, opens: ['Settings'] },
      'openChat': { ...none, opens: ['Chat'] },
      'send': { ...none, writes: ['messages'] },
      'Press Sign out': { ...none, unknowns: ['sweep.package:firebase/auth'] },
      'Press Help': { ...none, unknowns: ['nav.dynamic'] },
    },
  })
})

test('a web project gets no screen fields', async () => {
  const facts = await scan({
    'package.json': JSON.stringify({ dependencies: { next: '15' } }),
    'app/page.tsx': 'export default function Page() { return <a onClick={() => 1}>x</a> }\n',
  })
  expect(facts.pages.every(page => !('opens' in page))).toBe(true)
  expect(facts.stack?.map(item => item.id)).toEqual(['nextjs'])
})

test('React Native Firebase Firestore, namespaced and modular', async () => {
  const facts = await scan({
    'package.json': JSON.stringify({ dependencies: { 'react-native': '0.79', '@react-navigation/native': '7', '@react-navigation/stack': '7', '@react-native-firebase/firestore': '22' } }),
    'App.tsx': `import { createStackNavigator } from '@react-navigation/stack'
import { Button } from 'react-native'
import firestore from '@react-native-firebase/firestore'
import { getFirestore, collection, getDocs } from '@react-native-firebase/firestore'
const Stack = createStackNavigator()
function Home() {
  const add = () => firestore().collection('notes').add({ a: 1 })
  const load = () => getDocs(collection(getFirestore(), 'tags'))
  return <><Button title="Add" onPress={add} /><Button title="Load" onPress={load} /></>
}
export default function App() { return <Stack.Navigator><Stack.Screen name="Home" component={Home} /></Stack.Navigator> }
`,
  })
  expect(facts.stack?.map(item => item.id)).toContain('firestore')
  expect(summary(facts).features).toEqual({ add: { ...none, writes: ['notes'] }, load: { ...none, reads: ['tags'] } })
})

test('React Navigation object form and literal deep links', async () => {
  const facts = await scan({
    'package.json': JSON.stringify({ dependencies: { 'react-native': '0.79', '@react-navigation/native': '7', '@react-navigation/native-stack': '7' } }),
    'App.tsx': `import { createNativeStackNavigator } from '@react-navigation/native-stack'
import { createStaticNavigation } from '@react-navigation/native'
import { Button } from 'react-native'
function Home({ navigation }) { return <Button title="Go" onPress={() => navigation.navigate('Profile')} /> }
function Profile() { return null }
const Stack = createNativeStackNavigator({ screens: { Home, Profile: { screen: Profile, linking: { path: 'user/:id' } } } })
const Navigation = createStaticNavigation(Stack)
export default function App() { return <Navigation /> }
`,
    'links.ts': "export const linking = { prefixes: ['app://'], config: { screens: { Home: 'home' } } }\n",
  })
  expect(facts.pages.map(page => page.route)).toEqual(['Home, Profile'])
  expect(facts.pages[0].deepLinks).toEqual(['/home', '/user/:id'])
})

test('arrows through a cast, a parent navigator, CommonActions and a destructured navigate; any other navigate is flagged', async () => {
  const facts = await scan({
    'package.json': JSON.stringify({ dependencies: { 'react-native': '0.79', '@react-navigation/native': '7', '@react-navigation/stack': '7' } }),
    'App.tsx': `import { createStackNavigator } from '@react-navigation/stack'
import { CommonActions, useNavigation } from '@react-navigation/native'
import { Button } from 'react-native'
import { jump } from 'some-package'
const Stack = createStackNavigator()
function Home(props) {
  const navigation = useNavigation()
  const { navigate } = useNavigation()
  const cast = () => (navigation as any).navigate('A')
  const parent = () => { const rootNavigation = (navigation as any).getParent?.() || navigation; rootNavigation.navigate('B') }
  const action = () => navigation.dispatch(CommonActions.navigate({ name: 'C' }))
  const short = () => navigate('D')
  const given = () => props.navigation.navigate('E')
  const other = () => jump.navigate('A')
  return <><Button title="1" onPress={cast} /><Button title="2" onPress={parent} /><Button title="3" onPress={action} />
    <Button title="4" onPress={short} /><Button title="5" onPress={given} /><Button title="6" onPress={other} /></>
}
const Empty = () => null
export default function App() { return <Stack.Navigator><Stack.Screen name="Home" component={Home} />
  <Stack.Screen name="A" component={Empty} /><Stack.Screen name="B" component={Empty} /><Stack.Screen name="C" component={Empty} />
  <Stack.Screen name="D" component={Empty} /><Stack.Screen name="E" component={Empty} /></Stack.Navigator> }
`,
  })
  const features = summary(facts).features
  expect(Object.fromEntries(Object.entries(features).map(([name, item]) => [name, item.opens]))).toMatchObject({ cast: ['A'], parent: ['B'], action: ['C'], short: ['D'], given: ['E'], other: [] })
  expect(features.other.unknowns).toContain('nav.dynamic')
})
