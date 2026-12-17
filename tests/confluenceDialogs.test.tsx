// specs/external-links/confluence-wiki.feature.md as static markup: the
// publish dialog (the parent page, which scenarios go in, Publish) and the
// Settings → Confluence form (the wikis with a token, and how to add one).
// The menu entries and the open state are in confluencePlugin.test.tsx.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ConfluenceConflictNotice, parentUrlProblem, type ConfluencePublishResult, type PublishOutcome } from "../src/frontend/confluencePublish";
import { ConfluencePublishDialog } from "../src/plugins/builtin/confluence/ui/PublishDialog";
import { ConfluencePause } from "../src/plugins/builtin/confluence/ui/ConfluencePause";
import { ConfluenceTokens } from "../src/plugins/builtin/confluence/ui/ConfluenceToken";
import { pauseSecondsFromDraft } from "../src/server/callPause";
import { ConfluenceTemplateEditor, TemplatePlaceholders, templateEditState } from "../src/plugins/builtin/confluence/ui/TemplateSetting";
import { DEFAULT_CONFLUENCE_TEMPLATE, TEMPLATE_PLACEHOLDERS } from "../src/plugins/builtin/confluence/server/template";
import {
  commonParentUrl,
  ConfluenceFolderPublishDialog,
  failsEveryFeature,
  pendingFiles,
  publishEach,
  type FolderFeature,
  type RowState,
} from "../src/plugins/builtin/confluence/ui/FolderPublishDialog";
import { dispositionFileName } from "../src/frontend/saveFile";

const html = (el: React.ReactElement) => renderToStaticMarkup(el);
const noop = () => {};
const WIKI = { base: "https://wiki.acme.com", user: "David V" };
const PARENT = "https://wiki.acme.com/spaces/ABC/pages/99999/Parent+Page";

describe("ConfluencePublishDialog", () => {
  test("a modal dialog with the parent url, the two scopes and Publish", () => {
    const markup = html(
      <ConfluencePublishDialog
        file="specs/quote.feature.md"
        featureName="Quote Policy"
        initialParentUrl={PARENT}
        wikis={[WIKI]}
        onPublished={noop}
        onClose={noop}
      />,
    );
    expect(markup).toContain('role="dialog"');
    expect(markup).toContain('aria-modal="true"');
    expect(markup).toContain("Publish to Confluence");
    expect(markup).toContain("<strong>Quote Policy</strong>");
    expect(markup).toContain('aria-label="Parent page url"');
    expect(markup).toContain(`value="${PARENT}"`);
    expect(markup).toContain('aria-label="All scenarios"');
    expect(markup).toContain('aria-label="Published scenarios only"');
    expect(markup).toMatch(/<button type="submit" class="btn btn-primary">Publish<\/button>/);
  });

  test("a feature published before says publishing again updates its page", () => {
    const markup = html(
      <ConfluencePublishDialog
        file="f"
        featureName="F"
        linkedUrl="https://wiki.acme.com/spaces/ABC/pages/5/F"
        initialParentUrl={PARENT}
        wikis={[WIKI]}
        onPublished={noop}
        onClose={noop}
      />,
    );
    expect(markup).toContain("publishing again updates");
    expect(markup).toContain('href="https://wiki.acme.com/spaces/ABC/pages/5/F"');
  });

  test("says who changed the page in Confluence and offers to publish anyway", () => {
    const markup = html(
      <ConfluenceConflictNotice
        conflict={{
          pageId: "5",
          url: "https://wiki.acme.com/spaces/ABC/pages/5/F",
          version: 7,
          lastVersion: 6,
          by: "Jane Doe",
          when: "2026-10-21T15:04:05.000+0000",
        }}
      />,
    );
    expect(markup).toContain('role="alert"');
    expect(markup).toContain("changed in Confluence");
    expect(markup).toContain("version 7 by Jane Doe on ");
    expect(markup).toContain("wrote version 6");
    expect(markup).toContain("Publishing will replace those changes");
    expect(markup).toContain('href="https://wiki.acme.com/spaces/ABC/pages/5/F"');
    // Without an author or a time, Confluence's answer is still a sentence.
    const bare = html(
      <ConfluenceConflictNotice conflict={{ pageId: "5", url: "https://w/5", version: 7, lastVersion: 6 }} />,
    );
    expect(bare).toContain("version 7 (the last publish wrote version 6)");
  });

  test("Publish waits for a page url on a wiki with a token, and says what is missing", () => {
    expect(parentUrlProblem(PARENT, [WIKI])).toBeNull();
    expect(parentUrlProblem("", [WIKI])).toContain("Paste the url");
    expect(parentUrlProblem("https://wiki.acme.com/x/abc", [WIKI])).toContain("Not a Confluence page url");
    expect(parentUrlProblem("https://other.acme.com/spaces/ABC/pages/1/P", [WIKI])).toBe(
      "No token for https://other.acme.com — add one in Settings → Confluence.",
    );
    const markup = html(
      <ConfluencePublishDialog file="f" featureName="F" initialParentUrl={PARENT} wikis={[]} onPublished={noop} onClose={noop} />,
    );
    expect(markup).toContain("No token for https://wiki.acme.com");
    expect(markup).toMatch(/<button type="submit" class="btn btn-primary" disabled="">Publish<\/button>/);
  });

  test("offers Confluence or a file to publish to, Confluence until a file was chosen", () => {
    const markup = html(
      <ConfluencePublishDialog file="f" featureName="F" initialParentUrl={PARENT} wikis={[WIKI]} onPublished={noop} onClose={noop} />,
    );
    expect(markup).toContain('role="radiogroup" aria-label="Publish to"');
    expect(markup).toContain('aria-label="Confluence" name="confluence-target" checked="" value="confluence"');
    expect(markup).toContain('aria-label="A file" name="confluence-target" value="file"');
    // Its own group: choosing a target leaves the scope's radios alone.
    expect(markup).toContain('aria-label="All scenarios" name="modal-choice" checked="" value="all"');
  });

  test("a file asks for no parent page and no token, and Save file is ready", () => {
    const markup = html(
      <ConfluencePublishDialog
        file="specs/quote.feature.md"
        featureName="Quote Policy"
        linkedUrl="https://wiki.acme.com/spaces/ABC/pages/5/F"
        initialParentUrl=""
        wikis={[]}
        initialTarget="file"
        onPublished={noop}
        onClose={noop}
      />,
    );
    expect(markup).toContain('aria-label="A file" name="confluence-target" checked="" value="file"');
    expect(markup).toContain("<strong>Quote Policy</strong> is saved as an HTML file of its page");
    expect(markup).toContain("Nothing is sent to the wiki, and the feature links no page.");
    expect(markup).not.toContain('aria-label="Parent page url"');
    expect(markup).not.toContain("No token for");
    expect(markup).not.toContain("publishing again updates");
    expect(markup).toContain('aria-label="Published scenarios only"');
    expect(markup).toMatch(/<button type="submit" class="btn btn-primary">Save file<\/button>/);
  });

  test("the saved file takes the name the server gave it", () => {
    expect(dispositionFileName(`attachment; filename="quote-policy.html"; filename*=UTF-8''quote-policy.html`)).toBe("quote-policy.html");
    expect(dispositionFileName(`attachment; filename="_.zip"; filename*=UTF-8''%C3%A9t%C3%A9.zip`)).toBe("été.zip");
    expect(dispositionFileName('attachment; filename="plain.html"')).toBe("plain.html");
    expect(dispositionFileName("attachment")).toBeNull();
    expect(dispositionFileName(null)).toBeNull();
  });
});

describe("ConfluenceFolderPublishDialog", () => {
  const FEATURES: FolderFeature[] = [
    { file: "specs/billing/invoices.feature.md", name: "Invoices", linkedUrl: "https://wiki.acme.com/spaces/ABC/pages/5/Invoices", parentUrl: PARENT },
    { file: "specs/billing/tax/vat.feature.md", name: "VAT" },
  ];
  const folderDialog = (features: FolderFeature[] | null, wikis = [WIKI], target?: "confluence" | "file") =>
    html(
      <ConfluenceFolderPublishDialog
        folderPath="specs/billing"
        folderLabel="Billing"
        features={features}
        wikis={wikis}
        initialTarget={target}
        onPublished={noop}
        onFinished={noop}
        onClose={noop}
      />,
    );

  test("a modal dialog with the parent url, the two scopes and each feature checked", () => {
    const markup = folderDialog(FEATURES);
    expect(markup).toContain('role="dialog"');
    expect(markup).toContain('aria-modal="true"');
    expect(markup).toContain('aria-label="Publish folder to Confluence"');
    expect(markup).toContain("Each feature in <strong>Billing</strong> becomes its own page under the parent page");
    expect(markup).toContain(`value="${PARENT}"`);
    expect(markup).toContain('aria-label="All scenarios"');
    expect(markup).toContain('aria-label="Published scenarios only"');
    expect(markup).toMatch(/type="checkbox" aria-label="Invoices" checked=""/);
    expect(markup).toMatch(/type="checkbox" aria-label="VAT" checked=""/);
    // A feature published before says it updates its page; the rest are new.
    expect(markup).toContain('Updates <a href="https://wiki.acme.com/spaces/ABC/pages/5/Invoices"');
    expect(markup).toContain("New page");
    expect(markup).toMatch(/<button type="submit" class="btn btn-primary">Publish 2 features<\/button>/);
  });

  test("waits for the folder's features, and says when there are none", () => {
    expect(folderDialog(null)).toContain("Loading the folder&#x27;s features");
    expect(folderDialog(null)).toMatch(/disabled="">Publish<\/button>/);
    expect(folderDialog([])).toContain("This folder has no features to publish.");
  });

  test("Publish waits for a page url on a wiki with a token", () => {
    const markup = folderDialog(FEATURES, []);
    expect(markup).toContain("No token for https://wiki.acme.com");
    expect(markup).toMatch(/<button type="submit" class="btn btn-primary" disabled="">Publish 2 features<\/button>/);
  });

  test("files ask for no parent page or token, each feature is checked, and Save says how many files", () => {
    const markup = folderDialog(FEATURES, [], "file");
    expect(markup).toContain('aria-label="A file" name="confluence-target" checked="" value="file"');
    expect(markup).toContain("Each feature in <strong>Billing</strong> is saved as an HTML file of its page, all in one zip");
    expect(markup).not.toContain('aria-label="Parent page url"');
    expect(markup).not.toContain("No token for");
    expect(markup).toMatch(/type="checkbox" aria-label="Invoices" checked=""/);
    expect(markup).toMatch(/type="checkbox" aria-label="VAT" checked=""/);
    // A file is neither a new page nor an update of one.
    expect(markup).not.toContain("New page");
    expect(markup).not.toContain("Updates <a");
    expect(markup).toMatch(/<button type="submit" class="btn btn-primary">Save 2 files<\/button>/);
    expect(folderDialog([], [], "file")).toMatch(/disabled="">Save files<\/button>/);
  });

  test("offers the parent most of the folder's features were last published under", () => {
    const other = "https://wiki.acme.com/spaces/ABC/pages/2/Archive";
    const f = (file: string, parentUrl?: string): FolderFeature => ({ file, name: file, ...(parentUrl ? { parentUrl } : {}) });
    expect(commonParentUrl([])).toBe("");
    expect(commonParentUrl([f("a"), f("b")])).toBe("");
    expect(commonParentUrl([f("a", other), f("b", PARENT), f("c", PARENT)])).toBe(PARENT);
    // A tie goes to the first in the folder's order.
    expect(commonParentUrl([f("a", other), f("b", PARENT)])).toBe(other);
  });

  const done = (file: string): PublishOutcome => ({
    kind: "done",
    result: { id: file, url: `https://wiki.acme.com/pages/${file}`, created: true, title: file } as ConfluencePublishResult,
  });

  test("publishes each feature in turn, forcing only the conflicts the user chose to replace", async () => {
    const calls: [string, boolean][] = [];
    const states: [string, RowState["kind"]][] = [];
    await publishEach(
      ["a", "b", "c"],
      async (file, force) => {
        calls.push([file, force]);
        return file === "b" ? { kind: "failed", error: "Confluence answered HTTP 500", status: 502, details: { method: "PUT", url: "u", status: 500, time: "t" } } : done(file);
      },
      (file, state) => states.push([file, state.kind]),
      new Set(["c"]),
    );
    // A failure of one feature's own does not stop the rest.
    expect(calls).toEqual([["a", false], ["b", false], ["c", true]]);
    expect(states).toEqual([
      ["a", "publishing"],
      ["a", "done"],
      ["b", "publishing"],
      ["b", "failed"],
      ["c", "publishing"],
      ["c", "done"],
    ]);
  });

  test("stops at a failure every feature would meet, a refused token or a wiki with no answer", async () => {
    const refused: PublishOutcome = { kind: "failed", error: "Confluence rejected the token", status: 401 };
    const unreachable: PublishOutcome = {
      kind: "failed",
      error: "Could not reach Confluence",
      status: 502,
      details: { method: "GET", url: "u", cause: "ECONNREFUSED", time: "t" },
    };
    for (const failure of [refused, unreachable]) {
      expect(failsEveryFeature(failure)).toBe(true);
      const calls: string[] = [];
      await publishEach(["a", "b", "c"], async (file) => (calls.push(file), file === "b" ? failure : done(file)), noop);
      expect(calls).toEqual(["a", "b"]);
    }
    expect(failsEveryFeature({ kind: "failed", error: "no such page", status: 404 })).toBe(false);
    expect(failsEveryFeature({ kind: "conflict", conflict: { pageId: "5", url: "u", version: 7, lastVersion: 6 } })).toBe(false);
  });

  test("Publish sends the checked features not yet published in this run", () => {
    const files = FEATURES.map((f) => f.file);
    expect(pendingFiles(FEATURES, new Set(files), new Map())).toEqual(files);
    expect(pendingFiles(FEATURES, new Set([files[1]!]), new Map())).toEqual([files[1]!]);
    expect(pendingFiles(FEATURES, new Set(files), new Map([[files[0]!, done(files[0]!) as RowState]]))).toEqual([files[1]!]);
  });
});

describe("ConfluenceTokens", () => {
  test("lists each wiki with who its token signs in as, never the token, each with Remove", () => {
    const markup = html(<ConfluenceTokens wikis={[WIKI]} onChange={noop} />);
    expect(markup).toContain("<strong>https://wiki.acme.com</strong>");
    expect(markup).toContain("as David V");
    expect(markup).toContain('aria-label="Remove the token for https://wiki.acme.com"');
    expect(markup).toContain("Add another wiki");
  });

  test("offers the url and token fields, the token as a password", () => {
    const markup = html(<ConfluenceTokens wikis={[]} onChange={noop} />);
    expect(markup).toContain("Add a wiki");
    expect(markup).toContain('aria-label="Confluence url"');
    expect(markup).toMatch(/aria-label="Confluence personal access token" type="password"/);
    expect(markup).toContain("kept on this device only");
  });
});

describe("ConfluencePause", () => {
  test("a number field holding the pause in seconds, from 0 to 60", () => {
    const markup = html(<ConfluencePause seconds={1.5} onSave={noop} />);
    expect(markup).toContain("Pause between calls (seconds)");
    expect(markup).toMatch(/<input type="number" aria-label="Pause between calls to Confluence, in seconds" min="0" max="60" step="0.1" value="1.5"\/>/);
    expect(markup).toContain("0 is no pause; the default is 1.5.");
  });

  test("what is typed is saved as seconds within the range, and an empty or unusable field keeps the pause", () => {
    expect(pauseSecondsFromDraft("2", 1.5)).toBe(2);
    expect(pauseSecondsFromDraft("0.75", 1.5)).toBe(0.75);
    expect(pauseSecondsFromDraft("0", 1.5)).toBe(0);
    expect(pauseSecondsFromDraft("0.12345", 1.5)).toBe(0.123);
    expect(pauseSecondsFromDraft("600", 1.5)).toBe(60);
    expect(pauseSecondsFromDraft("", 1.5)).toBe(1.5);
    expect(pauseSecondsFromDraft("  ", 2)).toBe(2);
    expect(pauseSecondsFromDraft("-3", 1.5)).toBe(1.5);
    expect(pauseSecondsFromDraft("soon", 1.5)).toBe(1.5);
  });
});

// "The page's layout is a template, edited in Settings": the Settings row's
// editor, and what it offers for what is in the field.
describe("ConfluenceTemplateEditor", () => {
  const FILE = ".specdriven/confluence-page-template.xhtml";
  const builtIn = { file: FILE, template: DEFAULT_CONFLUENCE_TEMPLATE, isDefault: true };
  const OWN = "<h1>{{feature}}</h1>\n{{#scenarios}}\n<h2>{{name}}</h2>\n{{body}}\n{{/scenarios}}";
  const saved = async () => null;

  test("the built-in template in a field, with nothing to save or reset yet", () => {
    const markup = html(<ConfluenceTemplateEditor stored={builtIn} onSave={saved} />);
    expect(markup).toContain('<textarea aria-label="Confluence page template"');
    expect(markup).toContain("&lt;h2&gt;{{#number}}{{number}} · {{/number}}{{name}}&lt;/h2&gt;");
    expect(markup).toMatch(/<button type="button" class="secondary" disabled="">Save template<\/button>/);
    expect(markup).toMatch(/<button type="button" class="link" disabled="">Reset to default<\/button>/);
    expect(markup).toContain('<span class="hint" role="status">The built-in template.</span>');
  });

  test("a data folder's own template says where it is kept, and can be reset", () => {
    const markup = html(<ConfluenceTemplateEditor stored={{ file: FILE, template: OWN, isDefault: false }} onSave={saved} />);
    expect(markup).toContain(`This data folder&#x27;s own template, in ${FILE}.`);
    expect(markup).toMatch(/<button type="button" class="link">Reset to default<\/button>/);
    expect(markup).toMatch(/<button type="button" class="secondary" disabled="">Save template<\/button>/);
  });

  test("a template with a problem shows it in place of the note, and cannot be saved", () => {
    const broken = { file: FILE, template: "<h1>{{feature}}", isDefault: false, problem: "Line 1: <h1> is never closed" };
    const markup = html(<ConfluenceTemplateEditor stored={broken} onSave={saved} />);
    expect(markup).toContain('<span class="error" role="status">Line 1: &lt;h1&gt; is never closed</span>');
    expect(markup).toMatch(/class="secondary" disabled="">Save template/);
  });

  test("a folder the user cannot write shows the template without Save or Reset", () => {
    const markup = html(<ConfluenceTemplateEditor stored={builtIn} readOnly onSave={saved} />);
    expect(markup).toMatch(/<textarea[^>]* readOnly=""/);
    expect(markup).not.toContain("Save template");
    expect(markup).not.toContain("Reset to default");
  });

  test("every placeholder is listed with what it holds and where it goes", () => {
    const markup = html(<TemplatePlaceholders />);
    for (const p of TEMPLATE_PLACEHOLDERS) expect(markup).toContain(`<code>{{${p.name}}}</code>`);
    expect(markup).toContain("<code>{{name}}</code> the scenario&#x27;s name — inside {{#scenarios}}");
    expect(markup).toContain("<code>{{test}}</code> a link to the test, named after it — inside {{#tests}}");
    expect(markup).toContain("<code>{{feature}}</code> the feature&#x27;s name</li>");
  });

  test("Save has something to save only for a changed template with no problem, and Reset only away from the built-in", () => {
    expect(templateEditState(DEFAULT_CONFLUENCE_TEMPLATE, DEFAULT_CONFLUENCE_TEMPLATE)).toEqual({ problem: null, canSave: false, canReset: false });
    expect(templateEditState(OWN, DEFAULT_CONFLUENCE_TEMPLATE)).toEqual({ problem: null, canSave: true, canReset: true });
    // Line ends and the space around the whole are no change.
    expect(templateEditState(`\r\n${OWN.replaceAll("\n", "\r\n")}\n`, OWN).canSave).toBe(false);
    // Back to the built-in — or to nothing, which stands for it — is a change to save.
    expect(templateEditState(DEFAULT_CONFLUENCE_TEMPLATE, OWN)).toEqual({ problem: null, canSave: true, canReset: false });
    expect(templateEditState("", OWN)).toEqual({ problem: null, canSave: true, canReset: false });
    expect(templateEditState("", DEFAULT_CONFLUENCE_TEMPLATE).canSave).toBe(false);
    expect(templateEditState("<h1>{{feature}}", OWN)).toEqual({ problem: "Line 1: <h1> is never closed", canSave: false, canReset: true });
  });
});
