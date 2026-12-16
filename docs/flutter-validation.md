# Flutter reader validation

Measured on 2026-12-15. The apps were cloned outside the repository and never installed or run. Every expected value was read from the app's source by hand.

| App | Licence | Commit | Role |
| --- | --- | --- | --- |
| [EShopee-Flutter-eCommerce-App](https://github.com/rahul-badgujar/EShopee-Flutter-eCommerce-App) | MIT | `22ee60a` | Development |
| [flutter_planner](https://github.com/IvanHerreraCasas/flutter_planner) | MIT | `42ed8a4` | Development |
| [flutter_app_boilerplate](https://github.com/karabogadev/flutter_app_boilerplate) | MIT | `47bfb7b` | Blind holdout |

The fixture answer keys are in `test/flutter-app.test.ts`. Dart is read with the tree-sitter Dart grammar (see ADR-0033 in the project notes); no Dart SDK is needed.

## How counts are defined

- **Screen**: a widget class that is a navigation destination: a `MaterialApp` route or `home`, a `MaterialPageRoute` builder, a `GoRoute`, or an auto_route page. Wrappers that only choose between screens are screens too, because they are registered.
- **Arrow**: a source line that moves to a screen named in the code. `pop` is not an arrow.
- **Data site**: a source line that reads or writes a named Firestore collection or Supabase table.
- **Wrong**: drawn, and not true. **Missing**: true and reachable, and not drawn. **Exact**: drawn and true.
- Code that nothing calls is not expected.

## Blind holdout: flutter_app_boilerplate, first run

The reader was frozen (commit `400c47d`) before this app was cloned, and its source was not read before the first scan. These are the numbers from that first scan, before any change.

| | Exact | Wrong | Missing |
| --- | --- | --- | --- |
| Screens | 7 | 0 | 0 |
| Arrows | 3 | 0 | 2 |
| Table reads and writes | 0 | 0 | 0 |

**The first run did not meet the "every missing edge is flagged" criterion.** Both missing arrows were silent:

- `lib/app.dart`: an app-level `BlocListener` calls `router.replaceAll([...])` when the sign-in state changes. No screen reaches it.
- `lib/config/routes/auth_guard.dart`: a route guard calls `resolver.redirectUntil(const LoginRoute())`. No screen reaches it either.

Three more things in the first run:

- Three files use Dart 3 pattern matching (`switch` with object patterns, `case Ok(value: final user)`) or a construct that breaks the whole file. The grammar can't read them. They were reported as unreadable, with their place, and not guessed.
- The app has no Firestore or Supabase. Its data goes through Bloc, `get_it`, Dio, Hive and secure storage, so 0 table sites were expected and 0 were drawn. The screens that call into those layers carry an unknown.
- Two screens were both labelled `/`: the initial screen, and the initial child of the main shell. The second one is the shell's own address and was wrongly labelled. No arrow pointed at it, so no edge was wrong.

## After the fix (no longer blind)

A move that no screen's load or tap reaches is now reported with its place, whatever the call. The initial child of a shell now takes the shell's address. A fixture test covers both.

| | Exact | Wrong | Missing, flagged | Missing, silent |
| --- | --- | --- | --- | --- |
| Arrows | 3 | 0 | 2 | 0 |

## Development apps

These were used while building, so they are not evidence of how the reader does on an unseen app.

| App | Screens | Arrows | Data sites |
| --- | --- | --- | --- |
| EShopee | 18 of 18 | 25 of 25, 0 wrong | 53 of 53, 0 wrong |
| flutter_planner | 8 of 8 | 8 of 11, 0 wrong | none in `lib/` |

In EShopee, 9 more sites are reported as unknown and not drawn: 2 Firestore queries held in a variable that is filled in two branches, 4 calls through Firebase Storage or through a document snapshot's reference, and 3 calls into a Provider. Two more methods that delete a user's data are never called and so are not expected.

In flutter_planner, the 3 arrows that are not drawn move to an address built at run time, and are reported as unknown. Its data lives in packages outside `lib/`, so none is drawn; 83 sites that go through Bloc are reported as unknown. Dialogs opened with `showDialog` are not arrows.

Six real shapes were found only by running against these apps, and each is now a fixture test: `FutureBuilder<T>(...)` with a type argument, a long closure that ends by calling another method, two classes with the same name in different folders, a Firestore client held in a getter, a screen held in a list field, and a tap set with a cascade (`..onTap = ...`).

## Limits

- **State layers are not followed.** Bloc, Cubit, Provider, Riverpod, `ChangeNotifier`, `get_it` and GetX are reported as unknown wherever a screen calls into them. Apps built around them show their screens and arrows but few data sites.
- **Dart 3 pattern matching is not read.** `switch` expressions with object patterns, and `case Ok(value: final x)`, stop the grammar for that file. The file is reported, and what it does is not shown.
- Callbacks handed down between your own widgets under any other name, and `widget.onX` callbacks, are followed only when the name looks like a tap (`on…`, `press`, `tap`, `submit` and similar).
- Screen names, routes and Firestore or Supabase targets must be literal in the code, or held in a constant or getter.
- Supabase `rpc`, auth, storage and functions are reported, not drawn. So are Firebase Storage, Realtime Database and Functions.
- Dio, `http` and SharedPreferences are reported as outside the app, with the file and line.
- Hive, sqflite, Isar, GetX navigation and `part` files are not read.
- Generated files (`*.g.dart`, `*.freezed.dart`, `*.gr.dart`) are skipped.
- A monorepo must be opened at the app's own folder.

## Web and React Native projects

The full facts of seven recorded Next.js projects (101, 41, 26, 102, 66, 38 and 22 features) and of the React Native validation apps are identical to version 0.27.0.
