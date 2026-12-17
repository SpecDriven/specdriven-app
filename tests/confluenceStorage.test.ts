// Automates specs/external-links/confluence-wiki.feature.md "What the page
// contains": a feature becomes Confluence storage format — its description,
// then each scenario under its name with its steps and its tests, but not its
// status or version — with everything taken from the feature escaped.

import { test, expect, describe } from "bun:test";
import {
  attachmentNames, featureView, renameAttachments,
  renderFeatureStorage,
  renderInlineStorage,
  renderMarkdownStorage,
  scenariosInScope,
} from "../src/plugins/builtin/confluence/server/storage";
import { TEMPLATE_PLACEHOLDERS, type TemplateView } from "../src/plugins/builtin/confluence/server/template";
import { parseFeature } from "../src/server/parser";
import { escapeXml } from "../src/server/publishText";

/** The number a scenario heading leads with: an anchor and a link to it. */
const anchored = (n: number) =>
  `<ac:structured-macro ac:name="anchor" ac:schema-version="1"><ac:parameter ac:name="">S${n}</ac:parameter></ac:structured-macro>` +
  `<ac:link ac:anchor="S${n}"><ac:plain-text-link-body><![CDATA[S${n}]]></ac:plain-text-link-body></ac:link> · `;

const TEST_URL = "https://github.com/acme/app/blob/main/tests/quote.test.ts#L12";

const SAMPLE = `# Quote Policy

Quotes for **potential** customers.

## Basic Quote @v1 [proposed]

- **Given** a potential customer has an account
- **Then** a quote is provided

[test: gives a quote : ${TEST_URL} ]

## Declined Quote @v2 [published]

Given the customer has no account
Then the quote is declined
`;

describe("inline", () => {
  test("escapes text, attributes included", () => {
    expect(escapeXml(`<script>"a" & 'b'</script>`)).toBe("&lt;script&gt;&quot;a&quot; &amp; &#39;b&#39;&lt;/script&gt;");
    expect(renderInlineStorage("a < b & <b>c</b>")).toBe("a &lt; b &amp; &lt;b&gt;c&lt;/b&gt;");
  });

  test("bold, italic, strike and code", () => {
    expect(renderInlineStorage("**b** *i* _u_ ~~s~~ `x<y`")).toBe(
      "<strong>b</strong> <em>i</em> <em>u</em> <del>s</del> <code>x&lt;y</code>",
    );
  });

  test("colored text keeps its color, the way Confluence stores one", () => {
    expect(renderInlineStorage(`<span style="color: #e5484d">**red**</span>`)).toBe(
      '<span style="color: #e5484d;"><strong>red</strong></span>',
    );
    expect(renderInlineStorage(`<span style="color: nope(1)">x</span>`)).toBe("x");
  });

  test("highlighted text keeps its highlight, beside its color", () => {
    expect(renderInlineStorage(`<span style="background-color: #ffd60066">lit</span>`)).toBe(
      '<span style="background-color: #ffd60066;">lit</span>',
    );
    expect(renderInlineStorage(`<span style="color: red; background-color: #ffd60066">x</span>`)).toBe(
      '<span style="color: red; background-color: #ffd60066;">x</span>',
    );
  });

  test("links only to safe destinations; a javascript url stays text", () => {
    expect(renderInlineStorage("[docs](https://acme.com/a?b=1&c=2)")).toBe(
      '<a href="https://acme.com/a?b=1&amp;c=2">docs</a>',
    );
    expect(renderInlineStorage("[bad](javascript:alert(1))")).not.toContain("<a");
  });

  test("a bare url is a link, its trailing punctuation left outside", () => {
    expect(renderInlineStorage("see https://acme.com/x.")).toBe('see <a href="https://acme.com/x">https://acme.com/x</a>.');
    expect(renderInlineStorage("<https://acme.com>")).toBe('<a href="https://acme.com">https://acme.com</a>');
  });

  test("a test reference is a link named after the test", () => {
    expect(renderInlineStorage(`[test: gives a quote : ${TEST_URL} ]`)).toBe(
      `<a href="${TEST_URL}" title="${TEST_URL}">gives a quote</a>`,
    );
  });

  test("an image on the web is embedded by url; one the app stores as the page's attachment", () => {
    const web = '<ac:image ac:alt="chart"><ri:url ri:value="https://acme.com/c.png" /></ac:image>';
    expect(renderInlineStorage("![chart](https://acme.com/c.png)")).toBe(web);
    const stored = '<ac:image ac:alt="flow"><ri:attachment ri:filename="flow-1a2b3c4d.png" /></ac:image>';
    expect(renderInlineStorage("![flow](/api/images/flow-1a2b3c4d.png)")).toBe(stored);
    expect(renderInlineStorage('<img src="/api/images/flow-1a2b3c4d.png" alt="flow" width="200">')).toBe(stored);
    expect(renderInlineStorage('<img src="https://acme.com/d.png" alt="d">')).toContain('<ri:url ri:value="https://acme.com/d.png" />');
    expect(renderInlineStorage("![other](/static/x.png) ![odd](/api/images/../x.png)")).toBe("<em>other</em> <em>odd</em>");
  });
});

describe("blocks", () => {
  test("paragraphs keep their soft breaks", () => {
    expect(renderMarkdownStorage("one\ntwo\n\nthree")).toBe("<p>one<br />two</p><p>three</p>");
  });

  test("headings are shifted under the heading they sit in, at most h6", () => {
    expect(renderMarkdownStorage("# A\n#### B", 2)).toBe("<h3>A</h3><h6>B</h6>");
  });

  test("lists, task items, quotes and rules", () => {
    expect(renderMarkdownStorage("- a\n- [x] done\n- [ ] todo")).toBe("<ul><li>a</li><li>☑ done</li><li>☐ todo</li></ul>");
    expect(renderMarkdownStorage("1. one\n2. two")).toBe("<ol><li>one</li><li>two</li></ol>");
    expect(renderMarkdownStorage("> quoted\n> **too**")).toBe("<blockquote><p>quoted<br /><strong>too</strong></p></blockquote>");
    expect(renderMarkdownStorage("---")).toBe("<hr />");
  });

  test("a list item indented under another is a list inside it", () => {
    expect(renderMarkdownStorage("- a\n  - b\n  - [x] done\n- c")).toBe(
      "<ul><li>a<ul><li>b</li><li>☑ done</li></ul></li><li>c</li></ul>",
    );
    expect(renderMarkdownStorage("1. a\n   1. b\n   2. c\n2. d")).toBe(
      "<ol><li>a<ol><li>b</li><li>c</li></ol></li><li>d</li></ol>",
    );
    expect(renderMarkdownStorage("1. a\n   - b\n     - c")).toBe("<ol><li>a<ul><li>b<ul><li>c</li></ul></li></ul></li></ol>");
  });

  test("tables, with a header row", () => {
    expect(renderMarkdownStorage("| age | rate |\n|---|---|\n| 17 | **high** |")).toBe(
      "<table><tbody><tr><th>age</th><th>rate</th></tr><tr><td>17</td><td><strong>high</strong></td></tr></tbody></table>",
    );
  });

  test("fenced code is a code macro, CDATA kept whole", () => {
    expect(renderMarkdownStorage("```json\n{\"a\": \"]]>\"}\n```")).toBe(
      '<ac:structured-macro ac:name="code" ac:schema-version="1"><ac:parameter ac:name="language">json</ac:parameter>' +
        '<ac:plain-text-body><![CDATA[{"a": "]]]]><![CDATA[>"}]]></ac:plain-text-body></ac:structured-macro>',
    );
    expect(renderMarkdownStorage("```\n<b>x</b>\n```")).toBe(
      '<ac:structured-macro ac:name="code" ac:schema-version="1"><ac:plain-text-body><![CDATA[<b>x</b>]]></ac:plain-text-body></ac:structured-macro>',
    );
  });
});

describe("the feature", () => {
  test("description, then each scenario with its steps and tests, no status or version", () => {
    const xhtml = renderFeatureStorage(parseFeature(SAMPLE), "all");
    expect(xhtml).toBe(
      "<p>Quotes for <strong>potential</strong> customers.</p>" +
        `<h2>${anchored(1)}Basic Quote</h2>` +
        "<ul><li><strong>Given</strong> a potential customer has an account</li><li><strong>Then</strong> a quote is provided</li></ul>" +
        `<p><strong>Tests</strong></p><ul><li><a href="${TEST_URL}" title="${TEST_URL}">gives a quote</a></li></ul>` +
        `<h2>${anchored(2)}Declined Quote</h2>` +
        "<p>Given the customer has no account<br />Then the quote is declined</p>",
    );
  });

  test("the feature's Jira number comes first, linked; other tickets and none leave no line", () => {
    const ticketed = SAMPLE.replace(
      "# Quote Policy\n",
      "# Quote Policy\n\n[Jira:QP-7](https://jira.acme.com/browse/QP-7)\n[Linear:ENG-4](https://linear.app/acme/issue/ENG-4)\n[Jira:QP-9](https://jira.acme.com/browse/QP-9)\n",
    );
    const xhtml = renderFeatureStorage(parseFeature(ticketed), "all");
    expect(xhtml).toStartWith(
      '<p><strong>Jira:</strong> <a href="https://jira.acme.com/browse/QP-7">QP-7</a>, ' +
        '<a href="https://jira.acme.com/browse/QP-9">QP-9</a></p>' +
        "<p>Quotes for <strong>potential</strong> customers.</p>",
    );
    expect(xhtml).not.toContain("ENG-4");
    expect(renderFeatureStorage(parseFeature(SAMPLE), "all")).not.toContain("Jira");
    // Only a web address is a link; the number is escaped either way.
    const feature = parseFeature("# F\n");
    feature.links = [{ program: "jira", ticket: "A<1>", url: "javascript:alert(1)" }];
    expect(renderFeatureStorage(feature, "published")).toStartWith("<p><strong>Jira:</strong> A&lt;1&gt;</p>");
  });

  test("published only leaves the rest out", () => {
    const feature = parseFeature(SAMPLE);
    expect(scenariosInScope(feature, "published").map((s) => s.name)).toEqual(["Declined Quote"]);
    expect(scenariosInScope(feature, "all")).toHaveLength(2);
    const xhtml = renderFeatureStorage(feature, "published");
    expect(xhtml).toContain(`<h2>${anchored(2)}Declined Quote</h2>`);
    expect(xhtml).not.toContain("Basic Quote");
  });

  test("each scenario leads with its number, an anchor linking to itself, as in the app", () => {
    const feature = parseFeature(SAMPLE);
    feature.scenarios.splice(1, 0, { name: "Idea", version: 1, status: "draft", body: "", tests: [] });
    const headings = renderFeatureStorage(feature, "all").match(/<h2>.*?<\/h2>/g);
    expect(headings).toEqual([
      `<h2>${anchored(1)}Basic Quote</h2>`,
      "<h2>Idea</h2>",
      `<h2>${anchored(2)}Declined Quote</h2>`,
    ]);
    // A page of the published alone keeps the numbers, so a deep link reads the same.
    expect(renderFeatureStorage(feature, "published")).toContain(`<h2>${anchored(2)}Declined Quote</h2>`);
  });

  test("a draft shows no status or version, and a scenario name is escaped", () => {
    const feature = parseFeature("# F\n");
    feature.scenarios.push({ name: "A <b> & B", version: 3, status: "draft", body: "", tests: [] });
    const xhtml = renderFeatureStorage(feature, "all");
    expect(xhtml).toContain("<h2>A &lt;b&gt; &amp; B</h2>");
    expect(xhtml).toBe("<h2>A &lt;b&gt; &amp; B</h2>");
  });

  test("says so when no scenario is in scope", () => {
    expect(renderFeatureStorage(parseFeature("# F\n"), "published")).toBe("<p><em>No published scenarios yet.</em></p>");
  });
});

// specs/ui/scenario-polarity.feature.md "The Confluence page groups
// scenarios by polarity".
describe("polarity", () => {
  const POSITIVE = '<h1><span style="color: rgb(0,135,90);">Positive</span></h1>';
  const NEGATIVE = '<h1><span style="color: rgb(222,53,11);">Negative</span></h1>';
  const MIXED = SAMPLE.replace(
    "## Declined Quote @v2 [published]\n",
    "## Declined Quote @v2 [published]\n\n[negative]\n",
  );

  test("with the setting off the page is unchanged, marker or not", () => {
    expect(renderFeatureStorage(parseFeature(MIXED), "all")).toBe(renderFeatureStorage(parseFeature(SAMPLE), "all"));
    expect(renderFeatureStorage(parseFeature(MIXED), "all", { polarity: false })).not.toContain("Negative");
  });

  test("with it on, a green Positive section then a red Negative one, and no marker on the scenarios", () => {
    const xhtml = renderFeatureStorage(parseFeature(MIXED), "all", { polarity: true });
    expect(xhtml).toBe(
      "<p>Quotes for <strong>potential</strong> customers.</p>" +
        POSITIVE +
        `<h2>${anchored(1)}Basic Quote</h2>` +
        "<ul><li><strong>Given</strong> a potential customer has an account</li><li><strong>Then</strong> a quote is provided</li></ul>" +
        `<p><strong>Tests</strong></p><ul><li><a href="${TEST_URL}" title="${TEST_URL}">gives a quote</a></li></ul>` +
        NEGATIVE +
        `<h2>${anchored(2)}Declined Quote</h2>` +
        "<p>Given the customer has no account<br />Then the quote is declined</p>",
    );
  });

  test("a section with no scenario in scope is left out, and the numbers stay the feature's", () => {
    const feature = parseFeature(MIXED);
    const published = renderFeatureStorage(feature, "published", { polarity: true });
    expect(published).not.toContain("Positive");
    expect(published).toContain(`${NEGATIVE}<h2>${anchored(2)}Declined Quote</h2>`);
    const all = renderFeatureStorage(parseFeature(SAMPLE), "all", { polarity: true });
    expect(all).toContain(POSITIVE);
    expect(all).not.toContain("Negative");
    // A draft has no number; an empty scope still says so.
    feature.scenarios.push({ name: "Idea", version: 1, status: "draft", body: "", tests: [], negative: true });
    expect(renderFeatureStorage(feature, "all", { polarity: true })).toContain("<h2>Idea</h2>");
    expect(renderFeatureStorage(parseFeature("# F\n"), "all", { polarity: true })).toBe("<p><em>No scenarios yet.</em></p>");
  });
});

// "The page's layout is a template, edited in Settings": the layout is the
// template's, what fills it is the app's.
describe("a template of the data repo's own", () => {
  const TOC = '<ac:structured-macro ac:name="toc" ac:schema-version="1" />';

  test("the page follows the template, which may show a status and leave the tests out", () => {
    const template = `${TOC}
<h1>{{feature}}</h1>
{{description}}
{{#scenarios}}
  <h3>{{name}} — {{status}}, v{{version}}</h3>
  {{body}}
{{/scenarios}}`;
    expect(renderFeatureStorage(parseFeature(SAMPLE), "all", { template })).toBe(
      `${TOC}<h1>Quote Policy</h1>` +
        "<p>Quotes for <strong>potential</strong> customers.</p>" +
        "<h3>Basic Quote — proposed, v1</h3>" +
        "<ul><li><strong>Given</strong> a potential customer has an account</li><li><strong>Then</strong> a quote is provided</li></ul>" +
        "<h3>Declined Quote — published, v2</h3>" +
        "<p>Given the customer has no account<br />Then the quote is declined</p>",
    );
  });

  test("a page offers its template every placeholder Settings lists, each where it says, and no other", () => {
    const page = featureView(parseFeature(SAMPLE), "all", true);
    const group = (page.groups as TemplateView[])[0]!;
    const scenario = (group.scenarios as TemplateView[])[0]!;
    const linked = (scenario.tests as TemplateView[])[0]!;
    const listed = (where: string) => TEMPLATE_PLACEHOLDERS.filter((p) => p.where === where).map((p) => p.name).sort();
    expect(Object.keys(page).sort()).toEqual(listed("page"));
    // A group's scenarios are its own: the name is the page's, listed there.
    expect(Object.keys(group).sort()).toEqual([...listed("group"), "scenarios"].sort());
    expect(Object.keys(scenario).sort()).toEqual(listed("scenario"));
    expect(Object.keys(linked)).toEqual(listed("test"));
    expect(page.feature).toBe("Quote Policy");
    expect(scenario).toMatchObject({ name: "Basic Quote", status: "proposed", version: "1", hasTests: true });
    expect(linked.test).toBe(`<a href="${TEST_URL}" title="${TEST_URL}">gives a quote</a>`);
  });

  test("the scenarios come grouped by polarity only where the template asks for the groups", () => {
    const negative = SAMPLE.replace("## Declined Quote @v2 [published]\n", "## Declined Quote @v2 [published]\n\n[negative]\n");
    const grouped = "{{#groups}}<p>{{polarity}}/{{polarityColour}}</p>{{#scenarios}}<p>{{name}}</p>{{/scenarios}}{{/groups}}";
    expect(renderFeatureStorage(parseFeature(negative), "all", { polarity: true, template: grouped })).toBe(
      "<p>Positive/rgb(0,135,90)</p><p>Basic Quote</p><p>Negative/rgb(222,53,11)</p><p>Declined Quote</p>",
    );
    expect(renderFeatureStorage(parseFeature(negative), "all", { template: grouped })).toBe(
      "<p>/</p><p>Basic Quote</p><p>Declined Quote</p>",
    );
    const flat = "{{#scenarios}}<p>{{name}}</p>{{/scenarios}}{{^groups}}<p>{{noScenarios}}</p>{{/groups}}";
    expect(renderFeatureStorage(parseFeature(negative), "all", { polarity: true, template: flat })).toBe(
      "<p>Basic Quote</p><p>Declined Quote</p>",
    );
    expect(renderFeatureStorage(parseFeature("# F\n"), "published", { template: flat })).toBe("<p>No published scenarios yet.</p>");
  });

  test("whatever the template, what comes from the feature is escaped, in text and in an attribute", () => {
    const feature = parseFeature('# R&D "quotes" <b>\n');
    feature.scenarios.push({ name: 'A <b> & "B"', version: 3, status: "draft", body: "{{feature}} <i>x</i>", tests: ["not a <url>"] });
    const template = '<h1 title="{{feature}}">{{feature}}</h1>{{#scenarios}}<h2 title="{{name}}">{{name}}</h2>{{body}}{{#tests}}{{test}}{{/tests}}{{/scenarios}}';
    expect(renderFeatureStorage(feature, "all", { template })).toBe(
      '<h1 title="R&amp;D &quot;quotes&quot; &lt;b&gt;">R&amp;D &quot;quotes&quot; &lt;b&gt;</h1>' +
        '<h2 title="A &lt;b&gt; &amp; &quot;B&quot;">A &lt;b&gt; &amp; &quot;B&quot;</h2>' +
        // A placeholder written in a feature is the feature's text, never filled in.
        "<p>{{feature}} &lt;i&gt;x&lt;/i&gt;</p>" +
        "not a &lt;url&gt;",
    );
  });
});

describe("attachments", () => {
  test("names each stored image a page shows once, in order; escaped text is not one", () => {
    const body = renderMarkdownStorage(
      "![a](/api/images/a-11111111.png) ![b](/api/images/b-22222222.svg)\n\n![a](/api/images/a-11111111.png)\n\n" +
        '<ri:attachment ri:filename="nope.png" /> ![web](https://acme.com/w.png)',
      1,
    );
    expect(attachmentNames(body)).toEqual(["a-11111111.png", "b-22222222.svg"]);
  });

  test("renames the attachments it is told to, every use of each, and leaves the rest", () => {
    const body = renderMarkdownStorage("![a](/api/images/a-11111111.png) ![b](/api/images/b-22222222.svg)\n\n![a](/api/images/a-11111111.png)", 1);
    const renamed = renameAttachments(body, new Map([["a-11111111.png", "a-33333333.png"], ["b-22222222.svg", "b-22222222.svg"]]));
    expect(attachmentNames(renamed)).toEqual(["a-33333333.png", "b-22222222.svg"]);
    expect(renamed).not.toContain("a-11111111.png");
    expect(renameAttachments(body, new Map())).toBe(body);
  });
});
