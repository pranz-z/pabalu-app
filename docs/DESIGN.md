# Design brief

## Who and where
A developer at a laptop, often beside their editor, trying to understand code they didn't write. Two densities of one product: Beginner reads, Senior scans and edits. This is a tool to operate and read, not a landing page: precision, restraint, familiar controls.

## Character
A well-annotated technical manual: calm, exact, legible. The diagram and the explanation are the product. The chrome recedes.

## Layout
- Desktop: narrow navigation (App map, Database, searchable Features, Unknowns), large canvas, explanation and source pane on the right.
- Under 900px: navigation becomes a drawer and the pane moves below the canvas. Works at 375px without page-level horizontal scroll.
- Learn gives the explanation room. Design gives the canvas room and shows the change list. Same data, one switch.

## Visual language
- Every color, the font, text size, spacing and radius are tokens on `:root`, so people can retheme everything. The default follows the system: neutral graphite surfaces, one teal accent. Never write a raw color in a component.
- Meaning is carried by shape, line and words, never colour alone: code is solid, plans are dashed, possible links are dotted and labelled, decisions are badges, unknowns have an amber mark and the word "unknown".
- System sans for UI, system monospace for code. 14px minimum for body, 12px for metadata. 4px spacing grid, 6px radii, borders before shadows.
- Icons from lucide-react only, with accessible names.

## Never
Gradients, glass, glow, hero sections, emoji, cards inside cards, uppercase eyebrow labels, coloured side stripes, decorative motion, marketing copy, invented metrics.

## Required states
Loading, empty, no features, no schema, unsupported project, parse error with file and line, unknown, offline, login unavailable, conflict, outdated. Each says what happened and what to do next.

## Quality bar
WCAG AA contrast, visible focus, full keyboard path through onboarding, navigation, node selection and every edit (forms as an alternative to drag), reduced motion respected, no console errors. Diagram labels never clip or overlap, and a flow is readable on first open without zooming.
