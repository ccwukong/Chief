# chief Design System

The UI/UX standard for every human and coding agent working in `packages/web/src/`. Rules marked
**(enforced)** are checked automatically by `npm run check` (`scripts/guardrails.mjs` and ESLint);
breaking them fails CI.

## 1. Shell & Page Layout

- **Left navigation rail (`app.tsx`)**: Fixed `72px` icon-and-caption rail on `md:` and wider, with no
  expand/collapse control. Below `768px` (`md`), it collapses into a slide-over menu opened from the
  top mobile bar.
- **Workflows tab strip (`app.tsx`, 17.8)**: on `#/workflows`, `#/runs`, `#/schedules` and `#/designer` four links
  (**Overview**, **Runs**, **Schedules**, **Advanced**) sit at the left of the header bar, before the page's own controls;
  below `768px`, where there is no header bar, they are a row of their own above the page. The rail has one
  item for the four. A new view of a workflow is a tab here, not a rail item.
- **chief bot (`assistant.tsx`, 26.7)**: No rail item and no panel. One component in three shapes:
  `inline` on the page it answers about (Today, a workflow, a run), `dock` one line on the
  canvas, opening over it and never over or under the settings panel (26.9), `dialog` from ⌘K where the page has no box. It is one quiet line until it is used, and its buttons say
  what they do (*Ask*, *Fix it for me*), never the bot's name.
- **Today (`pages/today.tsx`, 25.1)**: the default page. One box, then what needs the person, what is ready to
  read, what comes next, and the workflows. A group with nothing in it is not drawn.
- **The answer first (25.5, 25.7)**: a page opens on what the person came for (a question, a result, a description in
  words). The machinery is one press away: **How it ran** on a run, **Advanced** for a workflow.
- **Starting a run (`start-run.tsx`, 25.2)**: every Run button goes through `startRun`: at once when nothing is
  asked, else one side panel. Do not add a second start form.
- **Times (`when-picker.tsx`, 25.6)**: days and a time in words; the cron expression is the second way in.
- **Notes (`workflow-notes.tsx`, 26.8)**: what a workflow remembers is a card on its page, edited in place, and a line with
  Undo under the answer that kept it. There is no page that collects notes, and nothing to save after a run.
- **Model picker (`model-picker.tsx`, 26.6)**: the only way to choose a model. It lists every CLI's models by name, with a
  search and the recent ones first, and gives back the model with its CLI; never ask for a CLI and then a model. "No choice"
  is its first entry and says what it means ("Default", "The workflow's"). A stopped run's step keeps `ModelSelect`,
  because its session cannot move to another CLI.
- **Workflow menu (`workflow-menu.tsx`, 23.1, 23.4)**: the same control sits in the top bar on Overview,
  Runs, Schedules and Advanced, beside those tabs. It opens a menu (name, description, a mark when the latest run
  failed). Runs and Schedules start with All workflows. It is not a new page and not a rail item.
  New workflow is the button beside it.
- **Block panel (`designer/panel.tsx`, 23.2)**: a selected block shows the one field that defines it.
  **When it runs** and **How far it may reach** start closed on that same panel.
- **Optional left secondary column** (e.g., `palette` on Workflows › Advanced):
  - Width `w-56` (`224px`) when expanded on `lg:` (`>= 1024px`).
  - Collapsed strip (`w-9`) shown when closed **and** below `1024px` (`lg:hidden`), so tablet widths
    (`768–1023px`) never lose the column.
- **Standard scrolling page container**:
  - Use `className="page-width py-6"` with `data-testid="page-column"`.
  - `.page-width` already provides `mx-auto w-full max-w-[1760px] px-4 sm:px-6` — **do not** add extra
    `p-4` / `p-6` / `px-*` padding on top of `.page-width`.
  - Page title: `<h1 className="text-xl font-semibold">…</h1>` (with `mb-3` or `mb-4` spacing).
- **Responsive rule**: No page may scroll horizontally at `375px` viewport width. Tables scroll inside
  their own `overflow-x-auto` wrapper.

## 2. Right Side-Panels & Modals

- **Every "New …" / create-or-edit flow that lands in a listing is a right side-panel**, never an
  inline form card above the table.
- **Structure of a right slide-over panel**:
  - Backdrop (when modal): `fixed inset-0 z-40 bg-black/20` (clicking closes; Escape closes).
  - Container `<aside>`: `slide-in-right fixed inset-y-0 right-0 z-50 flex flex-col border-l border-slate-200 bg-surface shadow-2xl`
    (use `bg-page` instead of `bg-surface` only for multi-card detail panels like `run-panel`).
  - **Horizontally resizable**: Always wire `useRightPanelResize` + `PanelResizeHandle` from
    `packages/web/src/ui.tsx` (persisted in SQLite drafts under `ui:<name>-panel-width`, arrow keys +
    double-click reset, clamped to viewport).
  - **Header**: `flex shrink-0 items-center gap-2 border-b border-slate-200 px-4 py-2.5` with the
    panel title and a borderless close icon button (`variant="ghost" size="icon-sm"` with the 16 px
    SVG `×` icon — never a bordered `outline` box or raw `✕` text).
  - **Body**: `min-h-0 flex-1 overflow-y-auto px-4 py-3` (never put `overflow-auto` on `<aside>`
    itself, or the left-edge resize handle will clip and scroll).
  - **Footer** (when the panel has an action): `flex shrink-0 items-center gap-2 border-t border-slate-200 px-4 py-2.5`.
- **Modals (`Modal` in `ui.tsx`)**: Reserved for confirmations (delete confirmation) and focused
  import/export utilities, never for primary CRUD forms.

## 3. Button Taxonomy

Always use `<Button>` from `packages/web/src/components/ui/button.tsx` (or `<AsyncButton>` /
`<TrashButton>` from `packages/web/src/ui.tsx`). Never write raw `<button>` elements.

| Purpose | Component & Variant | Rules |
|---|---|---|
| **Primary action** (1 per view or panel) | `<Button variant="default">` or `<AsyncButton variant="default">` | Solid `bg-primary` block. Examples: *New input data set*, *Save data set*, *Start run*, *Create*, *Add schedule*, *Run*. |
| **Secondary action** | `<Button variant="outline">` or `<AsyncButton variant="outline">` | Bordered block. Examples: *Import*, *Export*, *Clone*, *Pause*, *Resume*, *Refine*, *Copy*, *Expand*, *Keep/Cancel* in dialogs. |
| **Icon / chrome button** | `<Button variant="ghost" size="icon-sm">` or `size="icon"` | Borderless icon trigger: close `×`, collapse/expand chevrons, prev/next arrows, history clock, `+` new chat. Always set `aria-label` and `title`. |
| **Inline text action** **(enforced)** | `<Button variant="link" className="h-auto px-0 …">` | Inline actions in prose, section headers, or table rows (*Clear the values*, *Say it in words*, *Start*, *Change its model*, *Keep it*). **Never** fake a link with `variant="ghost"` + `underline`. |
| **Remove / delete trigger** | `<TrashButton>` from `ui.tsx` | Always a quiet slate bin glyph that turns `--destructive` on hover. Never a filled red button. |
| **Destructive confirmation / non-delete hazard** | `<Button variant="destructive">` / `<AsyncButton variant="destructive">` | **Only** inside a confirmation dialog (*Delete run*, *Delete workflow*) or for non-delete high-impact actions (*Cancel run*, *Reject gate*). |
| **Async server action** | `<AsyncButton>` from `ui.tsx` | Required for any button that awaits an HTTP request (shows a spinner and prevents double clicks). |

## 4. Themes, Color Schemes & Tokens

chief uses shadcn's semantic tokens mapped onto chief's themeable neutral ramp (`styles.css` +
`theme.ts`). Light and dark themes flip automatically by inverting `--surface`, `--page`, and the
`slate-*` ramp across all five selectable shadcn base schemes (**Neutral**, **Gray**, **Slate**,
**Stone**, **Zinc**).

- **Use semantic surfaces** **(enforced)**:
  - `bg-surface` (`var(--surface)`) for cards, sidebars, inputs, panels, and popovers.
  - `bg-page` (`var(--page)`) for the canvas/window background behind cards.
  - `bg-primary` / `text-primary-foreground`, `bg-accent` / `text-accent-foreground`, `border-border`.
- **Never use `bg-white` or arbitrary hex colors** (`bg-[#…]`, `text-[#…]`, `border-[#…]`) in
  `packages/web/src/` **(enforced)** — they break dark mode and ignore the chosen base palette.
  (Inside `components/ui/button.tsx` and `badge.tsx`, `text-white` on saturated `destructive`/`success`
  fills is allowed.)
- **Never write `dark:` twin classes** for standard surfaces/text: `styles.css` already inverts the
  neutral ramp and the end stops (`50–300`, `700–950`) of every semantic color family (`red`, `amber`,
  `green`, `emerald`, `teal`, `blue`, `orange`, `sky`, `purple`).
- **Status colors**: Use `STATUS_COLOR` from `api.ts` and `<Status>` from `ui.tsx`; never invent a
  second status palette.

## 5. Typography & Forms

- **Type scale**: Controlled by `--ui-scale` (`default: 0.9`, `large: 1`, `larger: 1.15`,
  `largest: 1.3`) using Geist Sans (`font-sans`) and Geist Mono (`font-mono` / `.mono`). Never set
  font sizes in raw `px`.
- **Autosave & drafts**: Edits to existing entities save themselves (no Save button). Creating a new
  input data set is the one deliberate exception (**Save data set**). Every text field persists a
  draft in SQLite via `useDraft` / `writeDraft` (never `localStorage` or `sessionStorage`).
- **Tooltips (`help.ts`)**: At most 6 lines and 420 characters, one sentence per line **(enforced)**.
