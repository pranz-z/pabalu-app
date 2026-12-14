const lib = `import { initializeApp } from 'firebase/app'
import { getFirestore } from 'firebase/firestore'
initializeApp({})
export const db = getFirestore()
`

export const expoApp: Record<string, string> = {
  'package.json': JSON.stringify({ dependencies: { expo: '53', 'expo-router': '5', 'react-native': '0.79', firebase: '11', '@react-native-async-storage/async-storage': '2' } }),
  'lib/db.ts': lib,
  'app/_layout.tsx': `import { useEffect } from 'react'
import { Stack } from 'expo-router'
import { addDoc, collection } from 'firebase/firestore'
import { db } from '../lib/db'
export default function Layout() {
  useEffect(() => { addDoc(collection(db, 'visits'), {}) }, [])
  return <Stack />
}
`,
  'app/index.tsx': `import { useEffect, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { router, Link, useRouter } from 'expo-router'
import { collection, getDocs, addDoc } from 'firebase/firestore'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { db } from '../lib/db'
import { ProfileButton } from '../components/ProfileButton'
export default function Home() {
  const [posts, setPosts] = useState<unknown[]>([])
  const nav = useRouter()
  useEffect(() => { getDocs(collection(db, 'posts')).then(result => setPosts(result.docs)) }, [])
  async function save() {
    await addDoc(collection(db, 'likes'), { at: 1 })
    router.push('/done')
  }
  const jump = (where: string) => nav.push(where as never)
  const remember = () => AsyncStorage.setItem('seen', '1')
  return <View>
    <Pressable onPress={save}><Text>Save</Text></Pressable>
    <Pressable onPress={() => jump(posts[0] as string)}><Text>Jump</Text></Pressable>
    <Pressable onPress={remember}><Text>Remember</Text></Pressable>
    <Pressable onPress={() => setPosts([])}><Text>Clear</Text></Pressable>
    <ProfileButton />
    <Link href="/about">About</Link>
  </View>
}
`,
  'components/ProfileButton.tsx': `import { Pressable, Text } from 'react-native'
import { router } from 'expo-router'
export function ProfileButton() {
  return <Pressable onPress={() => router.push({ pathname: '/product/[id]', params: { id: '1' } })}><Text>Open profile</Text></Pressable>
}
`,
  'app/about.tsx': `import { Text } from 'react-native'
export default function About() { return <Text>About</Text> }
`,
  'app/done.tsx': `import { Redirect } from 'expo-router'
export default function Done() { return <Redirect href="/" /> }
`,
  'app/product/[id].tsx': `import { Text } from 'react-native'
export default function Product() { return <Text>Product</Text> }
`,
}

export const stackApp: Record<string, string> = {
  'package.json': JSON.stringify({ dependencies: { 'react-native': '0.79', '@react-navigation/native': '7', '@react-navigation/stack': '7', '@react-navigation/bottom-tabs': '7', firebase: '11' } }),
  'src/db.js': lib,
  'src/App.js': `import { NavigationContainer } from '@react-navigation/native'
import { createStackNavigator } from '@react-navigation/stack'
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs'
import Feed from './screens/Feed'
import Chat from './screens/Chat'
import Settings from './screens/Settings'
const Stack = createStackNavigator()
const Tab = createBottomTabNavigator()
const Tabs = () => (
  <Tab.Navigator>
    <Tab.Screen name="Feed">{() => <Feed />}</Tab.Screen>
    <Tab.Screen name="Settings" component={Settings} />
  </Tab.Navigator>
)
export default function App() {
  return <NavigationContainer><Stack.Navigator>
    <Stack.Screen name="Home" component={Tabs} />
    <Stack.Screen name="Chat" component={Chat} />
  </Stack.Navigator></NavigationContainer>
}
`,
  'src/screens/Feed.js': `import { useEffect } from 'react'
import { collection, onSnapshot } from 'firebase/firestore'
import { db } from '../db'
import Row from '../components/Row'
export default function Feed({ navigation }) {
  useEffect(() => onSnapshot(collection(db, 'rooms'), () => {}), [])
  useEffect(() => { navigation.setOptions({ headerRight: () => <Row onPress={open} /> }) }, [navigation])
  const open = () => navigation.navigate('Settings')
  const openChat = id => navigation.navigate('Chat', { id })
  return <Row onPress={() => openChat(1)} />
}
`,
  'src/components/Row.js': `import { TouchableOpacity } from 'react-native'
export default function Row({ onPress }) { return <TouchableOpacity onPress={onPress} /> }
`,
  'src/screens/Chat.js': `import { Button } from 'react-native'
import { addDoc, collection } from 'firebase/firestore'
import { db } from '../db'
export default function Chat() {
  const send = async () => { await addDoc(collection(db, 'messages'), {}) }
  return <Button title="Send" onPress={send} />
}
`,
  'src/screens/Settings.js': `import { Pressable, Text } from 'react-native'
import { useNavigation } from '@react-navigation/native'
import { getAuth, signOut } from 'firebase/auth'
export default function Settings({ route }) {
  const navigation = useNavigation()
  return <>
    <Pressable onPress={() => signOut(getAuth())}><Text>Sign out</Text></Pressable>
    <Pressable onPress={() => navigation.navigate(route.params.help)}><Text>Help</Text></Pressable>
  </>
}
`,
}
