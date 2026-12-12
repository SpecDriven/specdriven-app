// A Jira issue as the import's agent reads it
// (specs/jira-integration/jira-plugin.feature.md "The plugin reads issues
// for the app's import"): its facts, then every text it holds — the
// description, the other text fields by name, the sub-tasks and the
// comments — each rendered field converted from Jira's HTML to markdown.

import { htmlToMarkdown } from "../../../sdk/host";
import type { JiraIssue } from "./jira";

export function issueText(issue: JiraIssue): string {
  const parts: string[] = [];
  const facts = [
    issue.type && `Type: ${issue.type}`,
    issue.status && `Status: ${issue.status}`,
    issue.labels.length > 0 && `Labels: ${issue.labels.join(", ")}`,
  ].filter(Boolean);
  parts.push(`Summary: ${issue.summary}`);
  if (facts.length) parts.push(facts.join(" · "));
  const md = (html: string) => htmlToMarkdown(html).trim();
  if (issue.descriptionHtml.trim()) parts.push(`Description:\n${md(issue.descriptionHtml)}`);
  for (const f of issue.fields) parts.push(`${f.name}:\n${md(f.html)}`);
  if (issue.subtasks.length) {
    parts.push(`Sub-tasks:\n${issue.subtasks.map((s) => `- ${s.key} ${s.summary}`.trimEnd()).join("\n")}`);
  }
  if (issue.comments.length) {
    parts.push(
      `Comments:\n${issue.comments
        .map((c) => `${c.author ? `${c.author}: ` : ""}${md(c.html)}`)
        .join("\n\n")}`,
    );
  }
  return parts.join("\n\n");
}
