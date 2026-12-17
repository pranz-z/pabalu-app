# Swift reader validation

Measured on 2026-12-17. The apps were cloned outside the repository and never built or run. Every expected value was read from the app's source by hand.

| App | Licence | Commit | Role |
| --- | --- | --- | --- |
| [Basic-Car-Maintenance](https://github.com/mikaelacaron/Basic-Car-Maintenance) | Apache-2.0 | `f42a49b` | Development |
| [clean-architecture-swiftui](https://github.com/nalexn/clean-architecture-swiftui) | MIT | `9eca97b` | Development |
| [Recipe-Buddy-iOS-SwiftUI-App](https://github.com/mehmetfurkansakiz/Recipe-Buddy-iOS-SwiftUI-App) | MIT | `373e124` | Blind holdout |

The fixture answer keys are in `test/swift-app.test.ts` and `test/swift-fixtures.ts`. Swift is read with the tree-sitter Swift grammar (alex-pinkus/tree-sitter-swift 0.7.3, MIT; see ADR-0034 in the project notes); no Xcode or Swift toolchain is needed.

## How counts are defined

- **Screen**: a SwiftUI view that is a navigation destination: a `WindowGroup` root, a `TabView` or `NavigationSplitView` content, a `NavigationLink`, a `.sheet`, `.fullScreenCover`, `.popover`, `.inspector` or `.navigationDestination`, or a view that an enum, a coordinator or a custom tab bar chooses between. Views a screen only contains are part of that screen, not screens.
- **Arrow**: a source place that moves to a screen named in the code: a link, a sheet's trigger, a `NavigationPath` append. `dismiss` is not an arrow. Setting a value that picks which screen shows (`phase = .main`) is not drawn, and is reported (see below).
- **Data site**: a source line that reads or writes a named Firestore collection or Supabase table.
- **Wrong**: drawn, and not true. **Missing**: true and reachable, and not drawn. **Exact**: drawn and true.
- Code that nothing calls is not expected.

## Blind holdout: Recipe-Buddy, first run

The reader was frozen (commit `aa3f45f`) before this app was cloned, and its source was not read before the first scan. These are the numbers from that first scan, before any change.

| | Exact | Wrong | Missing |
| --- | --- | --- | --- |
| Screens (39 expected) | 26 | 0 | 13 |
| Arrows (33 expected) | 23 | 0 | 10 |
| Supabase table sites (53 expected) | 38 | 0 | 15 |

**The first run did not meet the "every missing edge is flagged" criterion.** Almost everything missing was silent:

- 13 screens: the app picks its root view in `AppCoordinator.rootView`, a computed property that switches over an enum and returns `AnyView(...)`; its tab content is a `switch` over a tab enum; its sign-in flow is a run of `if currentAuthScreen == .x` blocks. None of these registered a screen, and nothing said so. The missing screens were Splash, Onboarding, Authentication, AgeGate, MainTab, Login, Register, ForgotPassword, EmailConfirmation, Home, Recipes, ShoppingList and GuestAccess.
- 10 arrows: the 9 taps in Home and Recipes that append to the navigation path were silent, because those two screens were not registered. One more, a sheet in the shopping list, was flagged.
- 15 table sites were silent, for the same reason: the data is read from screens that were not registered, and from a view model that is handed to its screen instead of being created by it.

An earlier note of this run counted 34 expected arrows (11 missing); a recount against the source gives 33 (10 missing). The 53 expected sites exclude 2 of the 55 `from("…")` calls in the source, which sit in methods nothing calls.

Three files use syntax that breaks the grammar (an `as? Type ?? literal` chain in two view models and a `defaults.object(forKey:) as? Bool ?? true` in a third). They were reported as unreadable, with their place, and not guessed.

## After the fix (no longer blind)

Four changes were made after the first run, in commits `c279343` and `d25b935`, and each is covered by a fixture test:

- A computed property that holds a view is followed through any step of a chain (`coordinator.rootView`).
- Views that a `switch` or `if` over one enum-typed value builds right there are screens, when there are two or more. A loading state whose cases call helper methods is not.
- A view model passed in with no value builds with its screen, so its `init` is the screen's load. A shared `@EnvironmentObject` store that reaches data is reported.
- Setting the value that picks a screen (`currentView = .main`, `selectedTab = .home`) is reported with its place, because it changes the screen and is not drawn.

| | Exact | Wrong | Missing, flagged | Missing, silent |
| --- | --- | --- | --- | --- |
| Screens (39) | 39 | 0 | 0 | 0 |
| Arrows (33) | 33 | 0 | 0 | 0 |
| Supabase table sites (53) | 53 | 0 | 0 | 0 |

The 33 arrows are drawn from 34 source lines, because the shopping-list sheet is opened from two places. The two table sites that were never expected, in `HomeViewModel.fetchSection` and `ShoppingListService.addRecipeIngredients`, are in methods nothing calls; the second is also flagged. The coordinator's and the tab bar's moves by setting a value are reported at 14 places in total and not drawn.

## Development apps

These were used while building, so they are not evidence of how the reader does on an unseen app.

| App | Screens | Arrows | Data sites |
| --- | --- | --- | --- |
| Basic-Car-Maintenance | 18 of 18 | 17 of 17, 0 wrong | 14 of 14 Firestore, 0 wrong |
| clean-architecture-swiftui | 3 of 3 | 4 of 4, 0 wrong | none (all through injected interactors) |

In Basic-Car-Maintenance the welcome screen links to a screen that the app never shows; it is drawn as a screen, and the link is reported as "no screen shows this view". The `@AppStorage` and SwiftData uses and the `URLSession` call in the settings are reported as outside the app. `Bundle+extension.swift` breaks the grammar and is reported as unreadable. Firebase Auth and Analytics calls are not reported.

In clean-architecture-swiftui every load and tap goes through `injected.interactors…`, so each carries an unknown. A deep-link handler sets a sheet's state, but no screen reaches that code, so it is reported at its place and not drawn.

Real shapes were found only by running against these apps, and each is now a fixture test: a key-path setter (`state[\.routing.x] = true`), a view and a model with the same name, a custom modifier that presents a sheet from `isPresented:`, a closure handed to your own view and run as "reports back", `NavigationPath` and a value destination chosen by type, a method added in an `extension`, an `@Entry` environment key, and code the grammar cannot read.

## Limits

- **UIKit is not read.** A project that mixes UIKit in is scanned for its SwiftUI; the UIKit part is reported as not read.
- **State layers are not followed.** TCA stores, `@EnvironmentObject` and objects injected from outside the screen are reported as unknown wherever a screen calls into them. Only view models that a screen holds, or is given by name, are followed.
- **A value that picks a screen is not an arrow.** Coordinators that change screen by setting an enum are reported at each place, not drawn.
- **The grammar breaks on some syntax.** Some `as? T ?? literal` chains fail the whole file. The file is reported with its place and what it does is not shown. Pabalu blanks a few known cases (`try await` in an `if let`, `#Predicate<T>`) before parsing.
- Screen names and Firestore or Supabase targets must be literal in the code, or held in a constant. A run-time table name is reported as unknown.
- Supabase `auth`, `storage`, `rpc` and `functions` are reported as unknown, not drawn. Firebase Auth, Analytics, Storage and Realtime Database are not reported.
- `UserDefaults`, `@AppStorage`, `URLSession`, Alamofire, SwiftData and Core Data are reported as outside the app, with the file and line.
- Package manager and build folders (`Pods`, `Carthage`, `.build`, `DerivedData`), tests and `Package.swift` are skipped.
- A monorepo must be opened at the app's own folder. Swift files inside a Flutter or React Native project's `ios` folder are not read as an app.

## Web, React Native and Flutter projects

The full facts of the seven recorded Next.js projects (66, 38, 101, 22, 41, 26 and 102 features), of the three Flutter apps (60, 81 and 11 features) and of the React Native validation apps (35, 147 and 10 features) are identical to the build before the Swift reader (`9d3d05a`).
