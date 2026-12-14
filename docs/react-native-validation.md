# React Native reader validation

Measured on 2026-12-14. The apps were cloned outside the repository and never installed or run. Every expected value was read from the app's source by hand.

| App | Licence | Commit | Role |
| --- | --- | --- | --- |
| [quizr](https://github.com/kbpark824/quizr) | Apache-2.0 | `94615d1` | Development |
| [react-native-chat](https://github.com/Ctere1/react-native-chat) | MIT | `e8b24b0` | Development |
| [logpress-public](https://github.com/hasaneyldrm/logpress-public) | MIT | `783879b` | Blind holdout |

The fixture answer keys are in `test/react-native-app.test.ts`.

## How counts are defined

- **Screen**: a registered route name, or an Expo Router file. Navigators and containers are not screens.
- **Arrow**: a source line that moves to a screen named in the code.
- **Data site**: a source line that reads or writes a named table or collection.
- **Wrong**: drawn, and not true. **Missing**: true and reachable, and not drawn. **Exact**: drawn and true.
- Code that nothing calls (or whose call is commented out) is not expected.

## Blind holdout: logpress-public, first run

The reader was frozen before this app was cloned. These are the numbers from the first scan, before any change.

| | Exact | Wrong | Missing |
| --- | --- | --- | --- |
| Screens | 48 | 0 | 0 |
| Arrows | 52 | 0 | 8 |
| Table reads and writes | 16 | 0 | 0 |

**The first run did not meet the "every missing edge is flagged" criterion.** 6 of the 8 missing arrows were silent:

- 4 moved through a cast, `(navigation as any).navigate(…)`.
- 1 moved through a parent navigator held in `rootNavigation`.
- 1 used `navigation.dispatch(CommonActions.navigate(…))`.

The other 2 are `navigate('Home', { screen })` into tabs that are not a navigator, and are reported as unknown.

17 more table calls in the source are dead code and are correctly not drawn. One Supabase RPC and three storage calls are not tables; each is reported as unknown.

## After the fix (no longer blind)

The three silent shapes were fixed, together with a destructured `const { navigate } = useNavigation()` and `props.navigation`. A `navigate` call on anything else is now reported as unknown. A fixture test covers all of these.

| | Exact | Wrong | Missing, flagged | Missing, silent |
| --- | --- | --- | --- | --- |
| Arrows | 58 | 0 | 2 | 0 |

## Development apps

These were used while building, so they are not evidence of how the reader does on an unseen app.

| App | Screens | Arrows | Data sites |
| --- | --- | --- | --- |
| react-native-chat | 12 of 12 | 15 of 15, 0 wrong | 22 of 23, 0 wrong |
| quizr | 3 of 3 | 2 of 2, 0 wrong | 1 of 1, 0 wrong |

In react-native-chat, the missing data site is a batched write of old messages during a one-off data migration. A site can also be drawn on one feature and missing from another that reaches it. That happens on 5 features: the two media pickers, the delete button on the chat list, and the load of the chat list and of the user list. All 5 report unknowns.

In quizr, two Supabase Edge Function calls are reported as unknown and not drawn.

## Limits

- A handler passed to a component from a package is followed only when it is written where the screen uses it.
- Supabase Edge Functions, RPC and storage are reported, not drawn.
- Screen names, targets and deep-link paths must be literal in the code.
- Unused functions are not features. Pabalu does not report them as dead code.
- Many features carry unknowns for logging, translation and UI packages. The noise is real and can hide the unknown that matters.
- A monorepo must be opened at the app's own folder.

## Web projects

The full facts of seven recorded Next.js projects (101, 41, 26, 102, 66, 38 and 22 features) are identical to version 0.26.0.
