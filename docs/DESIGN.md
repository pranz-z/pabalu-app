# Design brief

## Who and where
A developer at a laptop, often beside their editor, trying to understand code they didn't write. Two densities of one product: Beginner reads, Senior scans and edits. This is a tool to operate and read, not a landing page: precision, restraint, familiar controls.

## Character
A well-annotated technical manual: calm, exact, legible. The diagram and the explanation are the product. The chrome recedes.

## Layout
- Desktop: narrow navigation (System, Database, searchable Features, Unknowns), large canvas, explanation and source pane on the right.
- Under 900px: navigation becomes a drawer and the pane moves below the canvas. Works at 375px without page-level horizontal scroll.
- Learn gives the explanation room. Design gives the canvas room and shows the change list. Same data, one switch.

## Visual language
- Match system follows the OS between Monochrome light and Monochrome dark. Charcoal, paper and grey carry through the toolbar, diagrams, selection and warnings. Explicit palette choices, including Graphite, keep their own colors.
- Glass is an optional cool-tinted theme that follows the OS. Frost the toolbar and floating panels, and keep diagram cards, labels and the canvas opaque. Use solid surfaces when the OS requests reduced transparency or forced colors, or the browser lacks backdrop blur.
- Blueprint follows the Pabalu site moodboard. Drafting paper by day and blueprint blue by night sit under a square diagram grid. Cobalt marks actions. Read, write, plan, unknown, annotation and conflict each have a named ink. The theme uses Archivo for interface text and JetBrains Mono for code, with local fallbacks. The grid switch and user-selected UI font apply in both schemes. The shared palette lives in `src/shared/blueprint.ts`.
- Diagram boxes use the standard flowchart symbols (terminator, decision diamond, database cylinder, preparation, data, display, subroutine, document, delay, process). The symbol adds meaning; the words, line styles and warnings stay.
- Express colors, font, text size, spacing and radius through tokens on `:root`. Use shape, line and words for meaning. Code is solid, plans are dashed, possible links are labelled, decisions have badges and unknowns carry an icon and a text label.
- System sans for UI, system monospace for code. 14px minimum for body, 12px for metadata. 4px spacing grid, 6px radii, borders before shadows.
- Icons from lucide-react only, with accessible names.

## Never
Reserve material lighting for the Glass theme. Avoid glow, hero sections, emoji, cards inside cards, uppercase eyebrow labels, coloured side stripes, decorative motion, marketing copy and invented metrics.

## Required states
Loading, empty, no features, no schema, unsupported project, parse error with file and line, unknown, offline, login unavailable, conflict, outdated. Each says what happened and what to do next.

## Quality bar
WCAG AA contrast, visible focus, full keyboard path through onboarding, navigation, node selection and every edit (forms as an alternative to drag), reduced motion respected, no console errors. Diagram labels never clip or overlap, and a flow is readable on first open without zooming.
