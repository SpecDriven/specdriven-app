# Features and specs

How to write, organise and publish specifications in the SpecDriven app. This
guide covers the **Specs** tab: folders, features, scenarios, the draft →
proposed → published → implemented lifecycle, saving and syncing, links to tests and
tickets, and sharing. The companion guide, [AI sessions](ai-sessions.md),
covers handing specs to a coding agent.

The file format itself is specified in the
[`.feature.md` grammar](../../user-agent-skills/convert-specs-to-specdriven/references/grammar.md);
this guide describes what you see and do in the app. Where they overlap, the
grammar wins.

## Contents

1. [What is a spec](#1-what-a-spec-is)
2. [The Specs tab](#2-the-specs-tab)
3. [A feature page](#3-a-feature-page)
4. [Scenario cards](#4-scenario-cards)
5. [The scenario editor](#5-the-scenario-editor)
6. [Lifecycle: draft, proposed, published, implemented](#6-lifecycle-draft-proposed-published-implemented)
7. [Saving and syncing](#7-saving-and-syncing)
8. [Links and sharing](#8-links-and-sharing)
9. [Settings that affect the Specs tab](#9-settings-that-affect-the-specs-tab)
10. [Keyboard shortcuts](#10-keyboard-shortcuts)
11. [Glossary](#11-glossary)

## 1. What is a spec

Everything the app shows lives in one **data folder**: an ordinary git
repository of markdown files. The app commits and pushes what you write and
periodically pulls what others wrote, so the folder can be shared through
GitHub like any other repository, read on GitHub as plain markdown, and
edited by hand or by an AI agent without going through the app at all.

The data folder's `README.md` is the app's home page. It is editable in
place; the first time you open a folder with no README the page invites you
to write one.

The folder also gets an `AGENTS.md` the first time the app syncs it: a guide
for AI agents (and people) to the `.feature.md` format, with a section at
the end for the project's own conventions. Edit it freely; the app writes it
only into a folder that has none, and never over an existing one.

Inside the folder:

- A **feature** is one file, `<slug>.feature.md`, in any folder. It has a
  name (the `# <name>` heading, independent of the file name), an optional
  description in free markdown, an optional ticket link, an optional
  assignee, optional feature flags and custom attributes, and a list of
  scenarios.
- A **scenario** is one `## <name> @v<N> [status]` heading plus the markdown
  body under it. Scenarios are **atomic, immutable once published, and
  versioned**: a published scenario never changes, and a change in behaviour
  ships as a new version of the same name.

The app uses the word **spec** loosely: on a scenario card and in the editor
it means one scenario ("Delete Published Spec"); on the sidebar and in the AI
session dialog it can mean a whole feature file ("Select a spec here"). This
guide says *feature* and *scenario* throughout.

A minimal feature file, as the app writes it:

```markdown
# Collect premium

Automatic payment collection for policies on autopay.

## Failed autopay starts the grace period @v1 [published]

Given a policy on autopay whose card is declined
When the collection job runs
Then the policy enters a 30-day grace period
[test: failedAutopayStartsGracePeriod : https://github.com/acme/billing/blob/main/src/test/CollectionTest.java#L42 ]
```

## 2. The Specs tab

The sidebar lists the data folder as a tree. When other modules are switched
on in Settings the sidebar gains tabs (**Specs**, **Roadmap**, **Tasks**,
**Issues**, **Tests**); with only the Specs module on there is no tab bar.

Above the tree:

- The **data folder name** links to the home page. Next to it, **Recent data
  folders** switches between folders you have opened; its **Manage folders…**
  entry lists them all, removes one from the list, and opens another folder or
  a GitHub url (**Open another folder…**).
- **Sync** pulls the data folder, absorbs any edits made outside the app,
  commits what you have saved and pushes. It reads `Syncing…` while it runs.
  See [Saving and syncing](#7-saving-and-syncing).
- **Search or run a command…** (`⌘K`, or `/`) opens the command palette. It
  searches feature names, descriptions, scenario names and bodies (prefix and
  fuzzy matches, names ranked above bodies) and lists every command the app
  offers. Choosing a search result opens the feature or scenario.
- The **Features** heading above the tree carries the tree's actions as
  icons, after the **Filter** chip. Hover over one to see its name.
  - **New folder** (a folder with a +) creates a folder inside the selected
    folder. A name with `/` in it nests: `billing/renewals`.
  - **New feature** (a page with a +, shortcut `c`) creates a feature file.
    Type `folder/name` to create it inside a folder. The new feature opens
    with its description editor ready.
  - **Start session** (a play button with a spark) and the **Selected:** line
    under the heading belong to [AI sessions](ai-sessions.md). While specs
    are checked, the button is highlighted and shows how many.

  With a folder selected, the New folder and New feature tooltips name the
  folder the new item goes into.

The tree:

- **Folders** open and close with the disclosure triangle. Clicking a folder
  selects it, which is where **New folder** and **New feature** create things;
  `Esc` deselects. A folder's ✕ deletes it, and only an empty folder can be
  deleted.
- **Features** show a publish ring: a filled arc for the share of scenarios
  that are published, the implemented ones among them, with
  `<n> of <m> published` as its tooltip. Drag a
  feature onto a folder to move it; the file is moved with `git mv` and
  committed.
- A feature's **⋯ menu** offers **File › Rename** (the file name, not the
  heading) and **Delete**. Both ask for confirmation; a delete is committed
  and pushed.
- The **Filter** chip narrows the tree by **Status** (Any status, Draft,
  Proposed, Published, Implemented) and, when assignments are on, by **Assignee**. Active
  filters show as chips on a row under the heading, and you can clear them one
  by one. On a feature page the same filter hides scenario cards that do not
  match, and the page says so.

An empty data folder shows `No feature files yet`.

## 3. A feature page

Click a feature in the tree to open it. Across the top:

- **Breadcrumbs** run from the data folder through the folders to the feature
  name. Click the name to edit the `# <name>` heading in place (**Save** or
  **Cancel**). Renaming the heading does not rename the file.
- The **save indicator** reads `Saving…`, `Unsaved`, `Saved`, then
  `Saved · 12s ago` and `Saved · 3m ago` as time passes.
- The pencil toggles between **Add description** / **Edit description** and
  **Done editing the description**.
- **More actions** (⋯): **Rename feature** (the heading), **Rename file**,
  **Move to folder…** (type a path such as `billing/renewals`; `/` nests),
  **Start AI Session**, **Copy link** (`⌘⇧C`, which copies the page's url
  and flips to `Copied` for a moment), and **Delete feature**.
- **Publish all** publishes every unpublished scenario of the feature in one
  step and reads `Publishing…` while it runs. A dot on the button means the
  feature has unpublished changes.

Under the header, chips summarise the feature:

- `<n> / <m> published`. An implemented scenario counts as published.
- The **authorship** chip — `Created by ada · updated by grace` — names who
  created the feature and who last changed it or any of its scenarios. The
  name is the GitHub account the app is signed in as (an agent working with
  its own token shows as that account), else the git user name. Features
  made before the app kept this show no chip until somebody edits them.
- The **assignee** chip (`Unassigned` or a member's name) appears when
  **Assign features to project members** is on. Members are the names listed
  in the data folder's `project-settings.yaml`; the assignment is written
  into the file as an `**Assigned:** <name>` line.
- The **ticket** chip (`Link ticket`, or `Jira:ABC-123` once linked) opens a
  small form with the tracking tool, id and url, plus **Remove link**. The
  link is written into the file as a markdown link when **Publish external
  links** is on.
- The **qTest** chip (`Link qTest`, or `qTest:TC-42` once linked) appears
  when the **qTest** plugin is on (Settings → Plugins). It opens a small form with the test
  case's url and id, plus **Remove link**. The id fills in from the url when
  the url contains it (`TC-42`); a qTest url usually names the test case by
  an internal number, so type the id otherwise. Like the ticket, the link is
  written into the file as `[qTest:TC-42](url)` when **Publish external
  links** is on.
- The **Aha!** and **Figma** chips (`Link Aha!`, or `2 Aha! links` once
  linked) appear when **Aha! links** or **Figma links** is on. Each opens a
  list of the feature's links with ✕ to remove one, and a url and optional
  title to add another. Without a title a link reads as the Aha! reference
  (`APP-123`) or the Figma file name taken from its url. These links are kept
  with the feature in the app and never written into the `.feature.md`.
- When **Feature flags** is on, the feature's **flags** show as chips:
  green when on, red when off. **Edit flags** (or **Add flag**) opens a list
  with a switch and ✕ per flag, and a name plus an on/off switch to add
  another already set. Each change is saved on the spot and written into the
  file as one `[ff:<name>:on|off]` line under the `#` heading.
- The feature's **custom attributes** show as chips whenever it has any,
  such as `Business rule young-driver-surcharge on`, labelled by
  **Settings → Custom attributes** (section 9). An `on` value is green and
  `off` red; an amber chip does not fit its definition, and its tooltip
  says why. Once the data folder defines attributes for features, **Edit
  attributes** (or **Add attribute**) opens a list with a control and ✕ per
  attribute, and an add row: pick the kind of attribute, fill in its names
  (the ones already used in the data folder are suggested), set its value
  and press **Add**. Each change is saved on the spot and written as
  `[<key>:<name>:<value>]` lines under the `#` heading.

The **description** is free markdown. Click it to edit; it is saved
automatically, and **Done** shows it rendered again.

## 4. Scenario cards

Scenarios are listed below the description, ordered by name and then version.
Each card shows:

- A **status glyph**: a dashed circle for a draft, a half-filled circle for a
  proposed scenario, a filled circle with a check for a published one, a
  filled shield with a check for an implemented one.
  Published cards are also shaded differently.
- The **title**, which is a real link to the scenario's versioned permalink,
  followed by `v<N>` and, when linked, the ticket.
- The first few lines of the body, rendered. The number of lines is the
  **Scenario preview lines** setting.
- An **Automated tests** table of links, when the scenario has any and
  **Show links to automated tests** is on.
- **Aha!** and **Figma** lists of the scenario's links, when it has any and
  the matching setting is on.
- The scenario's **feature flags** beside its title, green when on and red
  when off, when **Feature flags** is on.
- The scenario's **custom attributes** in a row of chips under its title,
  as on the feature header.
- A **Files** list of the files stored with the scenario, each a download
  with its size.
- A line saying who **created** the scenario and who **last updated** it.
  A new version of a published scenario is a new scenario, created by
  whoever proposed it.
- **Edit** (`e`) and **More actions** (⋯). The menu offers **Edit**, then
  **Publish** for an unpublished scenario or **New version** for a published
  one, **Mark as implemented** (**Back to published** for an implemented
  one), then **Copy link**. Right-clicking a card opens the same menu.

A single click highlights a card; a double click, `Enter`, `e` or `o` opens
it in the editor; `j`/`↓` and `k`/`↑` move the highlight. **+ Add Scenario**
at the bottom of the list creates a new draft and opens it.

With nothing to show the page says `No scenarios yet.`, or explains that the
sidebar filter is hiding the rest.

## 5. The scenario editor

Opening a scenario replaces the feature page with the editor pane. The
sidebar stays, the url changes to the scenario's own, and the window title
follows (`SpecDriven — <feature> · <scenario> v<N>`).

At the top:

- Breadcrumbs back to the feature. The feature crumb or `Esc` saves and
  returns, and the card you came from stays highlighted.
- The **title**, editable unless the scenario is published.
- **Version v<N>**, assigned by the app and never editable. A new scenario
  takes one past the highest version of the same name.
- A **status badge**: `draft`, `proposed`, `published` or `implemented`. It is
  a menu of what the status can change to.
- On the right, the **‹** and **›** buttons, then the save indicator and the
  actions: **Delete**, set apart from **Propose** (drafts only) and
  **Publish**. **‹** and **›** open the previous and next scenario, through
  every scenario in the order the sidebar lists them, crossing from one
  feature into the next. The keys are `<` and `>` (or `k` and `j`) while the
  caret isn't in a text field. Like every way out of the pane, they save
  the open scenario first. Hover a button to see which scenario it opens.
  A new scenario joins the sequence once it has been saved.

Below, in one scrolling column:

- **Body**: a markdown editor with **Write** and **Preview** tabs. `⌘B`,
  `⌘I` and `⌘K` insert bold, italic and a link. Paste an image or pick one
  with the image button; it is stored under the data folder's `.images/` and
  referenced from the body. Images are limited to 10 MB. A pasted screenshot
  shows at its full pixel size: in **Preview**, drag the handle at an image's
  bottom-right corner to size it (the arrow keys nudge it once the handle has
  focus), and double-click the handle for the natural size. The width is
  kept in the body as `<img src="…" alt="…" width="…">`, which any markdown
  viewer honours.
  A web link typed as is — `https://abc.com` — is a link: click it in
  **Preview**, or `⌘`-click it while writing (a plain click there places
  the caret, so the url stays editable). With the caret in a link, the
  toolbar's **Open** button opens it too. This works in every markdown
  editor in the app.
  The two **A** buttons left of **H** make the text bigger or smaller, in
  every tab. Every markdown editor in the app follows the size, and it is
  remembered on this device.
- **Entity fields**: when the project names a code repo (`code-repo` in
  `project-settings.yaml`), type `@` and press `Tab` to pick a field of
  one of its data entities — `@firstName`, or `@User.firstName` when two
  entities share the name. Keep typing to narrow the list, `↑`/`↓` to move,
  `Enter` or `Tab` to insert, `Esc` to close; any other `Tab` moves focus on
  as usual. Fields are read from plain Java classes and records (test
  folders are skipped) and from SAP CDS entities, projections included.
- **Scenario table**: a grid over the last markdown table in the body. Add
  and remove columns and rows here rather than editing the table by hand;
  writing `{name}` in the body creates a column of that name. **+ Add
  table** appears when the body has none.
- **Ticket link**: the tracking tool (GitHub, Jira, Linear or Other), id and
  url.
  Links to other tools are listed below it, each with ✕ to remove it.
- **qTest test case** (when the qTest plugin is on): the url and id
  (`TC-42`) of the qTest test case covering the scenario. Saved with the
  scenario like the ticket link, and shown on its card as `qTest:TC-42`.
- **Feature flags** (when switched on in Settings): the flags that gate the
  scenario, each with an on/off switch and ✕. To add one, type a name
  (letters, digits, `.`, `_` and `-`), set its switch, and press **Add**.
  They are saved with the scenario as a `[ff:<name>:on|off]` line under its
  heading.
- **Attributes** (once the data folder defines attributes for scenarios, or
  while the scenario has some): the same list and add row as the feature's
  popover. A value is a switch for `on|off`, a list for fixed words, or a
  field to type in; **Other…** types a value the list does not have. The add
  row refuses a part left empty, a business sub-rule whose rule no spec uses
  yet, an attribute already there, or a value that should be a number. They
  are saved with the scenario under its heading.
- **Automated tests**: one row per test that automates the scenario. Each
  row has ✎ to edit in place and ✕ to remove. To add one, paste a GitHub url
  that names a line (`…/QuoteTest.java#L32`) and press **Add**; the app reads
  the test function declared at that line from GitHub and stores its name,
  so the link reads `quotesAHomeownersPolicy` rather than a bare url. Java,
  Kotlin, TypeScript, JavaScript, Python and Go are recognised. A url left
  in the add field is folded into the next save.
- **Aha!** and **Figma** (when switched on in Settings): the product
  records and designs behind the scenario. Paste a url, optionally give it a
  title, and press **Add**; ✕ removes one. A url outside aha.io or figma.com
  is accepted with a warning. Like pull requests, they are saved on the spot,
  can be added once the scenario has been saved, and stay with the scenario
  when it moves to another feature.
- **Files**: the files the scenario needs when it runs — xml, csv, json or
  binary test data to upload into the system under test. **Upload files**
  opens the system's file picker; pick one file or several. Each file is
  listed with its size and downloads under its name when clicked. ✎ renames
  it, ↻ replaces its contents with another file, ✕ removes it from the
  scenario. Uploading a file named like one already listed asks before it
  replaces the contents. Files are stored under the data folder's `.files/`,
  committed and pushed like the rest of the data; each is limited to 25 MB.
  Files can be added once the scenario has been saved, and stay with the
  scenario when it moves to another feature. A new version starts without
  files.

A **published** or **implemented** scenario opens read-only: the title is fixed, the body is
shown as source, the scenario table is hidden, and there is no save button,
because nothing about a published scenario can change. Its ticket link, qTest test case,
feature flags, custom attributes, automated tests, pull requests, Aha! and Figma links and files remain editable and are saved automatically, so developers
can attach tests to a scenario long after it was published.

**Delete** asks for confirmation. Deleting a draft or a proposed scenario
removes it and commits. Deleting a published or implemented scenario is only offered when
**Allow deleting published specs** is on in Settings, and warns with
`Danger Zone!` before it goes ahead.

## 6. Lifecycle: draft, proposed, published, implemented

A scenario's status moves forward. Moving it back is a deliberate act of its
own, described below. An AI agent can only propose: publishing a scenario and
marking it implemented are for a person to do.

| Status | In the file | Meaning |
| --- | --- | --- |
| **draft** | not written | Work in progress. Drafts live only in the app's own store; the `.feature.md` file does not carry them, so a draft is invisible to anyone reading the folder on GitHub. |
| **proposed** | `[proposed]` | Saved into the file and open for review. Still editable, including its title and body. |
| **published** | `[published]` | Final. The title and body can never change. To change behaviour, create a new version of the same name. |
| **implemented** | `[implemented]` | Published, and a person has tested that the software does what the scenario says. As final as a published scenario. |

- **Propose** moves a draft into the file as `[proposed]`.
- **Publish** marks a scenario `[published]`, commits and pushes. `⌘Enter`
  publishes from the editor, or runs **Publish all** on a feature page.
- **Mark as implemented**, in a scenario's status menu and in its card's
  menu, marks it `[implemented]`, commits and pushes. Do it after testing the
  actual behaviour; the app asks you to confirm that you have. A draft or a
  proposed scenario can go straight there without being published first, and
  its title and body become final as they would on a publish.
  **Back to published** takes the mark off again.
- **Back to proposed**, in the same status menu, makes a published or
  implemented scenario editable again. It is there while **Allow deleting
  published specs** is on in Settings.
- **New version** on a published card creates `<same name> @v<N+1>` as a
  fresh draft, prefilled with the published body. Both versions stay in the
  file; a link without a version number opens the highest one.

Publishing is the one step that touches the shared repository directly, so
it is where two people's work can collide. If someone else published the
same file first and git cannot merge the two, the **merge conflict** dialog
shows **Yours** and **Theirs** side by side with a **Manual edit** pane.
Choose **Accept yours**, **Accept theirs**, or edit the merged text and
**Publish manual edit**. Ordinary concurrent edits, two people typing in the
same scenario at once, merge on their own and never raise the dialog.

## 7. Saving and syncing

**Autosave** is always on. Whatever is open in an editor is written to the
data folder every few seconds (the **Autosave interval** setting; minimum 3,
default 6). Autosave writes locally only. It never publishes, and it never
changes a scenario's status. The save indicator in the header shows where
things stand; `Unsaved` means the latest keystrokes have not been written
yet.

**Sync** is one round trip with the remote: pull, absorb any changes made to
the files outside the app, commit what has been saved, push. **Autosync**
runs it on an interval (the **Autosync frequency** setting); with Autosync
off the folder is only pulled and pushed when you publish, or when you press
**Sync** yourself.

Editing the files outside the app is supported. Change a `.feature.md` in
your editor, accept a pull request against the data repository, or let an
agent write scenarios straight into the folder; the next sync notices the
difference and takes the change in. Two rules to keep in mind when writing
files by hand:

- Give every scenario an explicit `[proposed]` chip. A heading with no chip
  is read as a draft, and drafts are not kept in the file.
- Never edit the body of a `[published]` or `[implemented]` scenario. If a published body is
  changed on disk, the app repairs it from its own record on the next sync.
  Add `## <same name> @v<N+1> [proposed]` instead.

A sync leaves an open editor alone; you can keep typing through it.

### Specs as a submodule of your code repo

To have the specs come along whenever someone clones the code, add the data
repository to the code repository as a git submodule. Open **Settings → Git
& GitHub → Code repo submodule**, press **Add to a code repo…**, and pick the
code repository's folder (it starts out filled in with `code-repo` from
`project-settings.yaml`, when one is set). The app:

- runs `git submodule add` in the code repo, pointing at the data
  repository's `origin` and following the branch you are on, into a folder
  named after the repository (`specs-insurance`, say);
- commits `.gitmodules` and that folder in the code repo, and nothing else
  that happens to be staged there;
- does **not** push. Push the code repo yourself when you are ready to share
  it.

The button needs git installed on the machine; the built-in git engine cannot
add submodules. It is not offered in the demo or the hosted app.

You keep editing specs in the app's own data folder, as before. The code repo
pins one commit of the specs and moves only when someone commits a newer one.
The everyday commands in the code repo:

```sh
git clone --recurse-submodules <code repo url>   # a fresh clone, with the specs
git submodule update --init                      # an existing clone, after the specs were added
git submodule update --remote specs-insurance    # move the pin to the newest specs on the branch
git commit -am "Bump specs"                      # ...and record it
git config submodule.recurse true                # optional: pull and checkout update the specs too
```

#### Only one folder of the specs

A submodule is always a whole repository at one commit; git cannot make one out
of a single folder. Keep the whole data repository as the submodule (the app
treats it as one unit, `project-settings.yaml`, `README.md`, `roadmap/`,
`tasks/` and `.specdriven/` included). Then show only the folder you want, in
either of two ways.

**A symlink to the folder.** This is committed, so everyone who clones the code
repo gets it:

```sh
ln -s specs-insurance/specs/quotes specs   # specs/ in the code repo is the quotes folder
git add specs && git commit -m "Link the quotes specs"
```

The submodule stays checked out in full next to the link. On Windows, git only
creates the link where symlinks are allowed (Developer Mode, or
`git config core.symlinks true`); elsewhere it checks out as a small text file
holding the path.

**A sparse checkout inside the submodule.** Only the chosen folders, and the
files at the top of the repository, appear on disk. The rest of the repository
is still fetched and pinned:

```sh
git -C specs-insurance sparse-checkout set specs/quotes   # only specs/quotes on disk
git -C specs-insurance sparse-checkout disable            # everything back
```

This is a setting of your clone alone. It is not recorded in `.gitmodules`, so
each teammate runs it after cloning.

Splitting the folder into a repository of its own (`git subtree split`) and
adding that as the submodule does not work with the app: SpecDriven edits and
pushes the original data repository, and the split copy goes stale unless
someone splits it again after every change.

## 8. Links and sharing

Every page has a stable url:

| Page | Url |
| --- | --- |
| Home (the README) | `/` |
| A feature | `/features/<feature>` |
| The latest version of a scenario | `/features/<feature>/scenarios/<scenario>` |
| Exactly version N | `/features/<feature>/scenarios/<scenario>/v<N>` |

`<feature>` is the file path without `.feature.md`, folders included;
`<scenario>` is the scenario name in lower case with hyphens. **Copy link**
on a feature page, a card or the editor puts the url on the clipboard. In the
desktop app the link is a `specdriven://` url that names the spec folder
first, then the same path — `specdriven://specs-insurance/features/quotes`,
`specdriven://specs-insurance/tasks/<task>` — so a url pasted into a ticket
opens the app on that folder, switching to it when another one is open. The
folder is matched by name against the folders in your folder list; a link
without one opens in the folder that is open.

A url whose feature or scenario has been deleted opens the nearest page with
a note saying what was not found.

## 9. Settings that affect the Specs tab

Open Settings with `⌘,` or `g s`.

| Setting | Effect |
| --- | --- |
| **Appearance** | System, Light or Dark. `⌘⇧L` cycles it. |
| **Autosync** and **Autosync frequency (seconds)** | Whether and how often the data folder is pulled and pushed on its own. |
| **Autosave interval (seconds)** | How often open editors are written to disk. Minimum 3. |
| **Scenario preview lines** | How many body lines a scenario card shows. |
| **Show links to automated tests** | Shows or hides the Automated tests table on cards. Hiding never deletes the links. |
| **Project management** and **Project management tool** | Whether features and scenarios offer a ticket link, and which tracker it names. |
| **Publish external links** | Writes ticket links, and links a plugin such as qTest adds, into the `.feature.md` file as markdown links. |
| **Feature flags** | Off by default. On, features and scenarios show their `[ff:<name>:on\|off]` flags as chips (red when off) and the editors add, toggle and remove them. Off hides them; the flag lines stay in the files. |
| **Custom attributes** | A setting of the open data folder, shared with the team: its `custom-attributes.txt`, described below. |
| **Aha! links** and **Figma links** | Each off by default. On, features and scenarios offer links to Aha! records or Figma designs. Off hides them; links already added are kept. |
| **Write authors into feature files** | A setting of the open data folder, not of the device: `authors-in-markdown: true` in its `project-settings.yaml`. On, every feature and scenario in the `.feature.md` files carries `**Created by:**` and `**Updated by:**` lines; off (the default), the app still records and shows them, but the markdown leaves them out. Switching it rewrites every feature file at once; the next sync pushes them. |
| **Assign features to project members** | Adds the assignee chip and the Assignee filter. Members come from `project-settings.yaml`. |
| **Allow deleting published specs** | Offers Delete on published scenarios, behind the Danger Zone confirmation. |
| **Git engine** | Which git the app drives: the GitHub CLI, the system `git`, or the built-in engine. |
| **GitHub account** | Sign in so that pushes and test-name lookups are authenticated. |

### Custom attributes

**Settings → Custom attributes** edits the data folder's
`custom-attributes.txt`. It is saved as you type, like the README, and the
next sync pushes it, so the whole team works from the same definitions.
**Start from the example** fills in business rules and sub-rules:

```text
[br:<rule>:on|off|<value>]
  label: Business rule
  scope: feature, scenario
  description: A business rule the spec depends on

[br-sub:<rule from br>:<sub-rule>:on|off|<value>]
  label: Business sub-rule
```

Each definition is a pattern, written the way the attribute is written in a
feature file and starting in the first column, followed by indented
properties. In a pattern:

- the part after `[` is the **key**, in lower case;
- each `:`-separated part after it is a **name**, and the last one is the
  **value**;
- `on|off|<value>` lists alternatives: a fixed word, or a part you fill in;
- `<name>` takes any text, `<name:number>` a number, and `<rule from br>`
  the name of a rule some `[br:…]` attribute in the data folder already
  uses.

The properties are `label` (what chips and menus call it; the key by
default), `scope` (`feature`, `scenario`, or both, the default) and
`description` (help text in the chip's tooltip). Lines starting with `#`
are comments. The keys `ff`, `test`, `http`, `https`, `draft`,
`proposed`, `published`, `implemented` and `saved` are reserved.

Under the editor the app counts the problems and lists each one by line, and
sums up what the file defines. A definition with a problem is left out and a
bad property is ignored, but the file is saved either way. The definitions
never change how a feature file is read: an attribute no definition covers
stays in the file and shows as an amber chip.

## 10. Keyboard shortcuts

Press `?` anywhere for the cheat sheet; it is generated from the same list
the app uses, so it is always current. The shortcuts that matter on the Specs
tab:

| Keys | Action |
| --- | --- |
| `⌘K`, `/` | Search specs and commands |
| `?` | Keyboard shortcuts |
| `g h` | Go to Home (README) |
| `⌘,`, `g s` | Settings |
| `⌘⇧L` | Cycle the theme |
| `[` | Collapse or expand the sidebar |
| `]` | Open or close the coding agent pane |
| `Esc` | Close, go back, or clear the selection |
| `c` | New feature, or New scenario on a feature page |
| `j`, `↓` / `k`, `↑` | Next / previous scenario |
| `>`, `j` / `<`, `k` | Next / previous scenario (in the scenario editor) |
| `Enter`, `e`, `o` | Open the selected scenario |
| `⌘Enter` | Publish all, Propose, or Publish, depending on where you are |
| `⌘⇧C` | Copy link to this page |
| `⌘B`, `⌘I`, `⌘K` | Bold, italic, insert a link (in a text editor) |
| `⌘F` | Find in the text (in a text editor); `Enter` / `⇧Enter` or `⌘G` / `⇧⌘G` step through the matches, `Esc` closes |
| `⌘`-click | Open the web link under the pointer (in a text editor) |
| `←`, `→` | Resize the sidebar (with the divider focused) |

On Windows and Linux `⌘` is `Ctrl`.

## 11. Glossary

- **Data folder** (data repo): the git repository holding the specs. Its
  `README.md` is the home page.
- **Feature**: one `<slug>.feature.md` file with a name, a description and
  scenarios.
- **Scenario** (spec): one `## <name> @v<N>` heading and its body. Atomic,
  versioned, immutable once published.
- **Version**: the `@v<N>` on a scenario. Assigned by the app; a new scenario
  with an existing name takes the next number.
- **Chip**: the `[proposed]`, `[published]` or `[implemented]` marker on a heading. Also the
  small pills in the UI (assignee, ticket, filter).
- **Draft / proposed / published / implemented**: the four statuses. See
  [section 6](#6-lifecycle-draft-proposed-published-implemented).
- **Propose**: move a draft into the file as `[proposed]`.
- **Publish**: mark a scenario `[published]`, commit and push. **Publish all**
  does it for a whole feature.
- **Mark as implemented**: say that you tested a published scenario and the
  software does what it says.
- **New version**: a fresh draft of a published scenario, under the same
  name and the next version number.
- **Autosave**: the periodic local write of whatever is open. Always on.
- **Sync**: pull, absorb outside edits, commit, push. **Autosync** does it on
  an interval.
- **Test link** (automated test): a GitHub url with a `#L<n>` anchor, stored
  with the test's name, that says which test automates a scenario.
- **Ticket link** (external link): the tracker issue behind a feature or a
  scenario, such as `Jira:ABC-123`.
- **qTest link**: the qTest test case covering a feature or a scenario,
  such as `qTest:TC-42`. The qTest plugin adds these; with the plugin off
  they show among the tickets.
- **Aha! / Figma link**: a url to the product record or design behind a
  feature or a scenario, kept with the feature in the app only.
- **Feature flag**: a named on/off switch in the product that gates a feature
  or a scenario, written `[ff:<name>:on|off]` under its heading.
- **Custom attribute**: a team-defined tag on a feature or a scenario, such
  as a business rule `[br:young-driver-surcharge:on]`, written under its
  heading and defined in the data folder's `custom-attributes.txt`.
- **Member / assignee**: a name from `project-settings.yaml` that a feature
  can be assigned to.
- **Publish ring**: the arc on a sidebar feature showing how many of its
  scenarios are published.
