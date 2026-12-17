// Automates specs/external-links/confluence-wiki.feature.md "The page's
// layout is a template, edited in Settings": the template language — values,
// sections, the line-break rule — and the check a template passes before it
// is saved or used.

import { test, expect, describe } from "bun:test";
import {
  DEFAULT_CONFLUENCE_TEMPLATE,
  MAX_TEMPLATE_CHARS,
  TEMPLATE_PLACEHOLDERS,
  isDefaultTemplate,
  renderTemplate,
  templateProblem,
  tidyTemplate,
} from "../src/plugins/builtin/confluence/server/template";

describe("rendering", () => {
  test("a value is filled in as given, and one the view has nothing for is left out", () => {
    expect(renderTemplate("<h1>{{feature}}</h1>{{description}}", { feature: "A &amp; B" })).toBe("<h1>A &amp; B</h1>");
    expect(renderTemplate("{{ feature }}", { feature: "Quote" })).toBe("Quote");
  });

  test("a section repeats for each item of a list, and looks a name up innermost first", () => {
    const view = {
      name: "page",
      feature: "Quote",
      scenarios: [{ name: "One" }, { name: "Two", tests: [{ test: "t1" }, { test: "t2" }] }],
    };
    expect(renderTemplate("{{#scenarios}}<h2>{{feature}}/{{name}}</h2>{{#tests}}[{{test}} of {{name}}]{{/tests}}{{/scenarios}}", view)).toBe(
      "<h2>Quote/One</h2><h2>Quote/Two</h2>[t1 of Two][t2 of Two]",
    );
  });

  test("a section on a value shows once when it is not empty, and an inverted one when it is", () => {
    const template = "{{#number}}{{number}} · {{/number}}{{^number}}draft {{/number}}{{name}}";
    expect(renderTemplate(template, { number: "S1", name: "Basic" })).toBe("S1 · Basic");
    expect(renderTemplate(template, { number: "", name: "Idea" })).toBe("draft Idea");
    expect(renderTemplate("{{#hasTests}}yes{{/hasTests}}{{^hasTests}}no{{/hasTests}}", { hasTests: true })).toBe("yes");
    expect(renderTemplate("{{#hasTests}}yes{{/hasTests}}{{^hasTests}}no{{/hasTests}}", { hasTests: false })).toBe("no");
    expect(renderTemplate("{{^scenarios}}none{{/scenarios}}", { scenarios: [] })).toBe("none");
    expect(renderTemplate("{{^scenarios}}none{{/scenarios}}", { scenarios: [{}] })).toBe("");
  });

  test("line breaks and the indentation around them are layout, left out of the page", () => {
    const template = "\n  <ul>\n    {{#tests}}\n    <li>{{test}}</li>\n    {{/tests}}\n  </ul>\r\n<p>a b</p>\n\n";
    expect(renderTemplate(template, { tests: [{ test: "x" }, { test: "y" }] })).toBe("<ul><li>x</li><li>y</li></ul><p>a b</p>");
  });

  test("a CDATA section is kept as written, and nothing in it is a placeholder", () => {
    const code = "<![CDATA[line one\n  {{name}}\nline three]]>";
    expect(renderTemplate(`<pre>\n${code}\n</pre>`, { name: "filled" })).toBe(`<pre>${code}</pre>`);
    expect(templateProblem(`<pre>${code}</pre>`)).toBeNull();
  });

  test("a value's own line breaks and braces are kept, never read as template", () => {
    expect(renderTemplate("{{body}}\n{{name}}", { body: "a\n  b {{name}}", name: "N" })).toBe("a\n  b {{name}}N");
  });
});

describe("the built-in template", () => {
  test("passes its own check, and every placeholder it uses is listed", () => {
    expect(templateProblem(DEFAULT_CONFLUENCE_TEMPLATE)).toBeNull();
    const listed = new Set(TEMPLATE_PLACEHOLDERS.map((p) => p.name));
    for (const m of DEFAULT_CONFLUENCE_TEMPLATE.matchAll(/\{\{[#^/]?(\w+)\}\}/g)) expect(listed.has(m[1]!)).toBe(true);
  });

  test("nothing, or the built-in text however its lines end, is the built-in template", () => {
    expect(isDefaultTemplate("")).toBe(true);
    expect(isDefaultTemplate("  \n")).toBe(true);
    expect(isDefaultTemplate(null)).toBe(true);
    expect(isDefaultTemplate(`\r\n${DEFAULT_CONFLUENCE_TEMPLATE.replaceAll("\n", "\r\n")}\r\n`)).toBe(true);
    expect(isDefaultTemplate(`${DEFAULT_CONFLUENCE_TEMPLATE}<hr />`)).toBe(false);
    expect(tidyTemplate("  a\r\nb\n")).toBe("a\nb");
    expect(templateProblem("")).toBeNull();
  });
});

describe("the check", () => {
  test("a placeholder the app does not know is refused, with its line", () => {
    expect(templateProblem("<p>ok</p>\n{{author}}")).toBe("Line 2: {{author}} is not a placeholder");
    expect(templateProblem("{{#authors}}x{{/authors}}")).toBe("Line 1: {{#authors}} is not a placeholder");
    expect(templateProblem("<p>{{ name</p>")).toContain("Line 1: {{ starts no placeholder");
  });

  test("a section left open, or closed out of turn, is refused", () => {
    expect(templateProblem("{{description}}\n{{#scenarios}}\n<h2>{{name}}</h2>")).toBe(
      "Line 2: {{#scenarios}} is never closed — add {{/scenarios}}",
    );
    expect(templateProblem("{{/scenarios}}")).toBe("Line 1: {{/scenarios}} closes nothing");
    expect(templateProblem("{{#scenarios}}{{#hasTests}}{{/scenarios}}{{/hasTests}}")).toBe(
      "Line 1: {{/scenarios}} closes {{#hasTests}}, which wants {{/hasTests}}",
    );
    expect(templateProblem("{{^scenarios}}none")).toBe("Line 1: {{^scenarios}} is never closed — add {{/scenarios}}");
  });

  test("a placeholder outside the section that gives it is refused", () => {
    expect(templateProblem("<h2>{{name}}</h2>")).toBe("Line 1: {{name}} belongs inside {{#scenarios}} … {{/scenarios}}");
    expect(templateProblem("{{#scenarios}}{{test}}{{/scenarios}}")).toBe("Line 1: {{test}} belongs inside {{#tests}} … {{/tests}}");
    expect(templateProblem("{{polarity}}")).toBe("Line 1: {{polarity}} belongs inside {{#groups}} … {{/groups}}");
    // The section an inverted tag opens gives nothing: it shows when there is no scenario.
    expect(templateProblem("{{^scenarios}}{{name}}{{/scenarios}}")).toBe(
      "Line 1: {{name}} belongs inside {{#scenarios}} … {{/scenarios}}",
    );
    expect(templateProblem("{{#scenarios}}{{#tests}}{{test}} {{name}} {{feature}}{{/tests}}{{/scenarios}}")).toBeNull();
  });

  test("markup that does not close is refused, with the line of the tag", () => {
    expect(templateProblem("<p>one</p>\n<h2>two")).toBe("Line 2: <h2> is never closed");
    expect(templateProblem("<p>one</h2>")).toBe("Line 1: </h2> closes <p>, which wants </p>");
    expect(templateProblem("one</p>")).toBe("Line 1: </p> closes nothing");
    expect(templateProblem("<p>a</p>\n<p>a<br>b</p>")).toBe("Line 2: <br> is never closed — write <br />");
    expect(templateProblem("<p>a</p><br>")).toBe("Line 1: <br> is never closed — write <br />");
    expect(templateProblem("<p>a<br />b</p><hr/>")).toBeNull();
    expect(templateProblem("<![CDATA[ open")).toBe("Line 1: <![CDATA[ is never closed — add ]]>");
    expect(templateProblem("<!-- a note --><p>x</p>")).toBeNull();
  });

  test("a bare < or & is refused, in text and in an attribute", () => {
    expect(templateProblem("<p>a < b</p>")).toContain("Line 1: a < that starts no tag");
    expect(templateProblem("<p>R&D</p>")).toBe("Line 1: a bare & — write &amp;");
    expect(templateProblem('<p>ok</p>\n<a href="https://x.test/?a=1&b=2">x</a>')).toBe("Line 2: a bare & — write &amp;");
    expect(templateProblem('<p>R&amp;D &nbsp; &#160; &#xA0;</p><a href="?a=1&amp;b=2">x</a>')).toBeNull();
    expect(templateProblem("<p class=plain>x</p>")).toContain("Line 1: a < that starts no tag");
  });

  test("a section must hold whole tags", () => {
    expect(templateProblem("<ul>{{#scenarios}}<li>{{name}}{{/scenarios}}</li></ul>")).toBe(
      "Line 1: <li> is never closed — the inside of {{#scenarios}} must hold whole tags",
    );
    expect(templateProblem("<ul><li>{{#scenarios}}{{name}}</li><li>{{/scenarios}}</li></ul>")).toBe(
      "Line 1: </li> closes a tag opened outside — the inside of {{#scenarios}} must hold whole tags",
    );
    // A section inside an attribute holds no tag at all, which is whole.
    expect(templateProblem('{{#groups}}<span style="{{#polarity}}color: {{polarityColour}};{{/polarity}}">x</span>{{/groups}}')).toBeNull();
  });

  test("a placeholder that holds markup cannot sit inside a tag, one that holds text can", () => {
    expect(templateProblem('{{#scenarios}}<span title="{{body}}">x</span>{{/scenarios}}')).toBe(
      "Line 1: {{body}} holds markup, so it cannot sit inside a tag",
    );
    expect(templateProblem('{{#scenarios}}<span title="{{name}} ({{status}} v{{version}})">{{body}}</span>{{/scenarios}}')).toBeNull();
  });

  test("an attachment of the template's own is refused, an image by url is not", () => {
    expect(templateProblem('<ac:image><ri:attachment ri:filename="logo.png" /></ac:image>')).toContain(
      "Line 1: a template cannot show an attachment",
    );
    expect(templateProblem('<ac:image><ri:url ri:value="https://acme.test/logo.png" /></ac:image>')).toBeNull();
  });

  test("a Confluence macro of the template's own passes", () => {
    const toc =
      '<ac:structured-macro ac:name="toc" ac:schema-version="1"><ac:parameter ac:name="maxLevel">2</ac:parameter></ac:structured-macro>';
    const panel =
      '<ac:structured-macro ac:name="info"><ac:rich-text-body><p>Published from the specs of {{feature}}.</p></ac:rich-text-body></ac:structured-macro>';
    expect(templateProblem(`${toc}\n${panel}\n${DEFAULT_CONFLUENCE_TEMPLATE}`)).toBeNull();
  });

  test("a template longer than fits is refused", () => {
    expect(templateProblem(`<p>${"x".repeat(MAX_TEMPLATE_CHARS)}</p>`)).toBe(
      "The template is too long: 50,007 characters, and at most 50,000 fit",
    );
    expect(templateProblem(`<p>${"x".repeat(MAX_TEMPLATE_CHARS - 7)}</p>`)).toBeNull();
  });
});
