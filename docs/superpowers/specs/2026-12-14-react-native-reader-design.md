# React Native reader (roadmap 4.1): design

Status: approved and built. Results are in [react-native-validation.md](../../react-native-validation.md).

## Intent

"Just like for the web": show a React Native app's screens, how you move between them, and what each screen reads, saves or calls. Expo and bare React Native, TypeScript and JavaScript.

**Not goals:** native (Swift, Kotlin) code, custom native modules, styling or layout of screens, running the app, new data readers beyond what is listed here.

**Failure would be:** a navigation arrow or data edge that the code does not support. What can't be read is an unknown with a file and line.

## Today

A scan of a small React Native screen (Expo Router, Firestore) on main at `d9ee614` detects Firestore and lists its two collections, but finds 0 screens and 0 features. Entry discovery only knows Next.js files, `use server` exports, and Electron/MCP handlers.

## Approaches: what a feature is

| | What it is | Trade-off |
|---|---|---|
| **A (recommended)** | A screen's load, plus one feature per user action (press, submit, refresh) that reads, writes, calls or navigates | Same shape as the web. Needs inner functions traced as entries |
| B | One feature per screen with everything merged | Less work. Loses "which button saves this" |
| C | Only exported hooks and service functions | Easiest to trace. A beginner does not think in these |

## Screens and navigation

- **Screen** = a Page in the facts. Its route is the Expo Router path (`/product/[id]`) or the React Navigation screen name (`Tabs/Home` when nested).
- **Screen load** = the component render plus its mount and focus effects (`useEffect`, `useFocusEffect`).
- **Order of support:** 1. Expo Router file routes and `_layout` (stack, tabs, drawer). 2. React Navigation `<X.Navigator>` / `<X.Screen>` in JSX. 3. Its object form (`createStaticNavigation`). 4. Deep links, shown as the link address on a screen (Expo Router paths, a literal `linking` config). No arrows from outside the app.
- **Arrows:** `router.push/replace/navigate`, `<Link href>`, `<Redirect>`, `navigation.navigate/push/replace`, with a literal target or a template that matches one route.
- **Unknowns, never guessed:** a target held in a variable, a name declared in two navigators, screens built from an array, navigation through a helper that can't be resolved, back navigation (`goBack`) is shown as text only.

## Data and effects

| Source | Treatment |
|---|---|
| Supabase JS | Existing reader. Tables need SQL files, as on the web |
| Firebase JS Firestore | Existing reader, applied to code that runs on the phone |
| React Native Firebase Firestore | New: `firestore().collection()...` and its modular form |
| `fetch`, `axios` | "Calls outside", with the address when literal. Not followed |
| AsyncStorage, SecureStore | "Kept on this phone", with the key when literal. Not a database table |
| Firebase Auth and Storage, camera, notifications, native modules | "Package Pabalu can't see inside" |

## Interface

- Same map, Learn and Review. Wording says screen and tap for React Native projects.
- Beginner: "When you tap Save, the app adds to **likes** and opens **Done**." Senior: the path, handler name and file line.
- The map draws screen-to-screen arrows.
- Review: the web "no login check" findings are not raised for code on a phone. One note instead: the app writes to the database from the phone, so the database's access rules decide who can.

## MCP

`get_map` and `get_page_flow` return screens and navigation arrows. No new tool.

## Facts

New fields only: navigation links on a page, a screen-load entry kind, stack ids `expo` and `react-native`. Web projects get none of them, so their facts stay identical. A repo with both a web and a native app (monorepo) is read per app folder only if the folder is opened; this is stated, not handled.

## Done means

1. A fixture app with an answer key (screens, arrows, reads, writes, unknowns).
2. Two real apps checked by hand.
3. One blind holdout: **0 wrong edges** (data and navigation). Missing and exact counts reported, and every missing one flagged.
4. Full facts identical on the 7 recorded web projects. Sample guard passes.
5. A browser test, `npm run check`, CI, `docs/react-native-validation.md`, a PR that is not merged.

## Apps to validate against

Chosen from their repository name, licence and dependency names only. Not downloaded yet. To be cloned outside the repo, in `D:\webprac\rn-apps\`, never run or installed.

| Use | Repository | Licence (per GitHub) | Why | Repo size |
|---|---|---|---|---|
| Develop | https://github.com/kbpark824/quizr | Apache-2.0 | Expo Router, Supabase with SQL migrations, TypeScript | about 16 MB |
| Develop | https://github.com/Ctere1/react-native-chat | MIT | React Navigation, Firebase JS, JavaScript | about 50 MB |
| Blind holdout | https://github.com/hasaneyldrm/logpress-public | MIT | Bare React Native, React Navigation, Supabase | about 44 MB |

Licence files are checked after cloning.

## Main risk

The tracer has not yet been tried on handlers defined inside a component, or on `useEffect`. The first build step proves this on the fixture; if it does not work, the design comes back to the owner.

## Left to the builder

Module layout, the fixture's contents, exact labels.
