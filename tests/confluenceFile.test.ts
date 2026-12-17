// Automates specs/external-links/confluence-wiki.feature.md "Publish a
// feature to a file": the body the wiki would get, rewritten as plain HTML
// — Confluence's own macros as a `<pre>`, an `<img>` and a number — inside a
// file that says how to copy it into Confluence.

import { test, expect, describe } from "bun:test";
import { dataUrl, featureHtmlFile, publishFileName, storageToHtml } from "../src/plugins/builtin/confluence/server/pageFile";
import { renderFeatureStorage, renderMarkdownStorage } from "../src/plugins/builtin/confluence/server/storage";
import { parseFeature } from "../src/server/parser";

const SAMPLE = `# Quote Policy

Quotes for **potential** customers.

## Basic Quote @v1 [proposed]

- **Given** a potential customer has an account
- **Then** a quote is provided

| Age | Rate |
| --- | --- |
| 30 | 1.2 |

## Declined Quote @v2 [published]

Given the customer has no account
`;

describe("a page body as plain HTML", () => {
  test("a code macro is a pre, its language kept and its text escaped", () => {
    const html = storageToHtml(renderMarkdownStorage("```ts\nif (a < b && c) {}\n```"));
    expect(html).toBe('<pre><code class="language-ts">if (a &lt; b &amp;&amp; c) {}</code></pre>');
    expect(storageToHtml(renderMarkdownStorage("```\nplain\n```"))).toBe("<pre><code>plain</code></pre>");
    // A `]]>` the renderer split over two CDATA sections is whole again.
    expect(storageToHtml(renderMarkdownStorage("```\na ]]> b\n```"))).toBe("<pre><code>a ]]&gt; b</code></pre>");
  });

  test("what a code block says is text, even when it reads as a macro", () => {
    const macro = '<ac:image><ri:url ri:value="https://x.example/a.png" /></ac:image>';
    const html = storageToHtml(renderMarkdownStorage(`\`\`\`xml\n${macro}\n\`\`\``));
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;ac:image&gt;&lt;ri:url");
  });

  test("an image on the web keeps its url; one the app stores is embedded, or its alt text when not stored", () => {
    const body = renderMarkdownStorage(
      "![a <b>](https://x.example/a.png)\n\n![the flow](/api/images/flow-0a1b2c3d.png)\n\n![gone](/api/images/gone-ffffffff.png)\n\n![](/api/images/bare-ffffffff.png)",
    );
    const html = storageToHtml(body, (name) => (name === "flow-0a1b2c3d.png" ? "data:image/png;base64,AQID" : null));
    expect(html).toContain('<img src="https://x.example/a.png" alt="a &lt;b&gt;" />');
    expect(html).toContain('<img src="data:image/png;base64,AQID" alt="the flow" />');
    expect(html).toContain("<em>gone</em>");
    expect(html).toContain("<em>image</em>");
    expect(html).not.toContain("ri:");
    expect(dataUrl("image/png", new Uint8Array([1, 2, 3]))).toBe("data:image/png;base64,AQID");
  });

  test("a feature's page keeps its numbers, tables and lists, with no Confluence macro left", () => {
    const html = storageToHtml(renderFeatureStorage(parseFeature(SAMPLE), "all"));
    expect(html).toContain('<h2><span id="S1">S1</span> · Basic Quote</h2>');
    expect(html).toContain('<h2><span id="S2">S2</span> · Declined Quote</h2>');
    expect(html).toContain("<p>Quotes for <strong>potential</strong> customers.</p>");
    expect(html).toContain("<li><strong>Given</strong> a potential customer has an account</li>");
    expect(html).toContain("<table><tbody><tr><th>Age</th><th>Rate</th></tr><tr><td>30</td><td>1.2</td></tr></tbody></table>");
    expect(html).not.toMatch(/<\/?(ac|ri):/);
    expect(html).not.toContain("CDATA");
  });

  // "The page's layout is a template, edited in Settings": a template may
  // write macros of its own, which mean nothing to a browser.
  test("a macro the page's template wrote is taken out, what a panel holds kept", () => {
    const toc = '<ac:structured-macro ac:name="toc" ac:schema-version="1"><ac:parameter ac:name="maxLevel">2</ac:parameter><ac:parameter ac:name="outline" /></ac:structured-macro>';
    const panel =
      '<ac:structured-macro ac:name="info"><ac:parameter ac:name="title">A > B</ac:parameter><ac:rich-text-body><p>From the <strong>specs</strong>.</p></ac:rich-text-body></ac:structured-macro>';
    const note = '<ac:structured-macro ac:name="noformat"><ac:plain-text-body><![CDATA[a <b> & c]]></ac:plain-text-body></ac:structured-macro>';
    const page = '<ac:link><ri:page ri:content-title="Glossary > Terms" /><ac:plain-text-link-body><![CDATA[the glossary]]></ac:plain-text-link-body></ac:link>';
    const template = `${toc}\n${panel}\n${note}\n<p>See ${page}.</p>\n{{#scenarios}}\n<h2>{{number}} {{name}}</h2>\n{{body}}\n{{/scenarios}}`;
    const feature = parseFeature(`${SAMPLE}\n\`\`\`xml\n<ac:parameter ac:name="x">kept</ac:parameter>\n\`\`\`\n`);
    const html = storageToHtml(renderFeatureStorage(feature, "all", { template }));
    expect(html.startsWith("<p>From the <strong>specs</strong>.</p>a &lt;b&gt; &amp; c<p>See the glossary.</p>")).toBe(true);
    expect(html).toContain('<h2><span id="S1">S1</span> Basic Quote</h2>');
    expect(html).not.toMatch(/<\/?(ac|ri):/);
    expect(html).not.toContain("CDATA");
    // A code block that reads as a macro is the feature's text, and stays.
    expect(html).toContain('&lt;ac:parameter ac:name=&quot;x&quot;&gt;kept&lt;/ac:parameter&gt;');
  });
});

describe("the file", () => {
  test("holds the title, how to bring the page into Confluence, and the body alone to copy", () => {
    const file = featureHtmlFile("Quotes & <Rates>", "<p>the body</p>");
    expect(file.startsWith("<!doctype html>")).toBe(true);
    expect(file).toContain('<meta charset="utf-8">');
    expect(file).toContain("<title>Quotes &amp; &lt;Rates&gt;</title>");
    expect(file).toContain("create a page there titled <strong>Quotes &amp; &lt;Rates&gt;</strong>");
    expect(file).toContain('<button type="button" id="sd-copy">Copy page</button>');
    // The copy takes the body only: the title has its own field in Confluence.
    expect(file).toContain('<div id="page">\n<p>the body</p>\n</div>');
    expect(file.indexOf('class="sd-title"')).toBeLessThan(file.indexOf('<div id="page">'));
    // Nothing of the feature reaches the script.
    expect(file.slice(file.indexOf("<script>"))).not.toContain("Quotes");
  });

  test("is named after the feature's own file", () => {
    expect(publishFileName("specs/billing/quote-policy.feature.md")).toBe("quote-policy.html");
    expect(publishFileName("quote-policy.feature.md")).toBe("quote-policy.html");
    expect(publishFileName("")).toBe("feature.html");
  });
});
