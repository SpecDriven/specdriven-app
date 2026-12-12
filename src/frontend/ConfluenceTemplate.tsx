import { useEffect, useMemo, useState } from "react";
import {
  DEFAULT_CONFLUENCE_TEMPLATE,
  TEMPLATE_PLACEHOLDERS,
  isDefaultTemplate,
  templateProblem,
  tidyTemplate,
  type TemplatePlaceholder,
} from "../server/confluenceTemplate";

// Settings → Confluence, the page template (specs/external-links/
// confluence-wiki.feature.md "The page's layout is a template, edited in
// Settings"): how a published page is laid out, in Confluence's storage
// format with placeholders the app fills in. The data folder keeps its own
// in `.specdriven/`, shared with the team; until it is changed the built-in
// one is used. A template is checked as it is typed, with the same code the
// server checks it with, and one with a problem cannot be saved.

/** The template a data folder publishes with, as the server answers it. */
export interface StoredTemplate {
  /** The file the folder's own template is kept in, relative to the folder. */
  file: string;
  template: string;
  /** Whether that is the built-in one. */
  isDefault: boolean;
  /** What is wrong with the folder's own file, when something is. */
  problem?: string;
}

/** The folder's template, or null when there is none to show: no folder open, or Confluence off. */
export async function fetchConfluenceTemplate(): Promise<StoredTemplate | null> {
  try {
    const res = await fetch("/api/confluence/template");
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<StoredTemplate>;
    return typeof data.template === "string" && typeof data.file === "string"
      ? { file: data.file, template: data.template, isDefault: data.isDefault === true, ...(data.problem ? { problem: data.problem } : {}) }
      : null;
  } catch {
    return null;
  }
}

export async function putConfluenceTemplate(template: string): Promise<{ stored: StoredTemplate } | { error: string }> {
  try {
    const res = await fetch("/api/confluence/template", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ template }),
    });
    const data = (await res.json().catch(() => ({}))) as Partial<StoredTemplate> & { error?: string };
    if (!res.ok || typeof data.template !== "string" || typeof data.file !== "string") {
      return { error: data.error ?? `Saving the template failed (HTTP ${res.status})` };
    }
    return { stored: { file: data.file, template: data.template, isDefault: data.isDefault === true } };
  } catch {
    return { error: "Could not save the template — is the server running?" };
  }
}

/**
 * What the row offers for what is in the field: the problem with it, if
 * any; whether Save has something to save — a template that differs from
 * the stored one and has no problem; and whether Reset has anything to do.
 */
export function templateEditState(draft: string, stored: string): { problem: string | null; canSave: boolean; canReset: boolean } {
  const problem = templateProblem(draft);
  // Nothing stands for the built-in template, on either side.
  const same = (tidyTemplate(draft) || DEFAULT_CONFLUENCE_TEMPLATE) === (tidyTemplate(stored) || DEFAULT_CONFLUENCE_TEMPLATE);
  return { problem, canSave: problem === null && !same, canReset: !isDefaultTemplate(draft) };
}

const SCOPE_NOTE: Record<TemplatePlaceholder["where"], string> = {
  page: "",
  group: " — inside {{#groups}}",
  scenario: " — inside {{#scenarios}}",
  test: " — inside {{#tests}}",
};

/** The placeholders a template may use, each with what it holds and where it can go. */
export function TemplatePlaceholders() {
  return (
    <details className="confluence-template-help">
      <summary>Placeholders</summary>
      <p>
        <code>{"{{name}}"}</code> is filled in with a value. <code>{"{{#name}} … {{/name}}"}</code> repeats for each
        item of a list, or shows once when the value is not empty; <code>{"{{^name}} … {{/name}}"}</code> shows when
        it is empty. Everything from the feature arrives escaped. Line breaks and indentation are for reading only:
        the page gets none of them.
      </p>
      <ul>
        {TEMPLATE_PLACEHOLDERS.map((p) => (
          <li key={p.name}>
            <code>{`{{${p.name}}}`}</code> {p.holds}
            {SCOPE_NOTE[p.where]}
          </li>
        ))}
      </ul>
    </details>
  );
}

/**
 * The editor: the template in a field, Save and Reset under it, and what
 * is wrong with it while something is. `readOnly` shows the template
 * without the means to change it, for a data folder the user cannot write.
 */
export function ConfluenceTemplateEditor({
  stored,
  readOnly = false,
  onSave,
}: {
  stored: StoredTemplate;
  readOnly?: boolean;
  onSave: (template: string) => Promise<string | null>;
}) {
  const [draft, setDraft] = useState(stored.template);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // What was saved — here or by a teammate — replaces the field.
  useEffect(() => setDraft(stored.template), [stored.template]);
  const { problem, canSave, canReset } = useMemo(() => templateEditState(draft, stored.template), [draft, stored.template]);

  const save = async () => {
    setSaving(true);
    setError(await onSave(draft));
    setSaving(false);
  };

  // What is wrong, else that the field holds a change Save has not kept
  // yet, else which template the folder publishes with.
  const status =
    error ??
    problem ??
    (canSave
      ? "Changed — not saved yet."
      : stored.isDefault
        ? "The built-in template."
        : `This data folder's own template, in ${stored.file}.`);
  return (
    <div className="confluence-template">
      <textarea
        aria-label="Confluence page template"
        className="confluence-template-text"
        rows={16}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        wrap="off"
        readOnly={readOnly}
        disabled={saving}
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          setError(null);
        }}
      />
      <div className="confluence-template-tools">
        {!readOnly && (
          <>
            <button type="button" className="secondary" disabled={saving || !canSave} onClick={() => void save()}>
              {saving ? "Saving…" : "Save template"}
            </button>
            <button type="button" className="link" disabled={saving || !canReset} onClick={() => setDraft(DEFAULT_CONFLUENCE_TEMPLATE)}>
              Reset to default
            </button>
          </>
        )}
        <span className={error || problem ? "error" : "hint"} role="status">
          {status}
        </span>
      </div>
      <TemplatePlaceholders />
    </div>
  );
}

/**
 * The Settings row: loads the open data folder's template and saves what
 * the editor hands it. Shows nothing while there is no template to edit —
 * no data folder open.
 */
export function ConfluenceTemplateSetting({ readOnly = false }: { readOnly?: boolean }) {
  const [stored, setStored] = useState<StoredTemplate | null>(null);
  useEffect(() => {
    let live = true;
    void fetchConfluenceTemplate().then((t) => {
      if (live) setStored(t);
    });
    return () => {
      live = false;
    };
  }, []);
  if (!stored) return null;
  return (
    <div className="settings-row">
      <span className="settings-row-label">
        Page template
        <span className="settings-row-hint">
          How a published page is laid out, as a wiki page or as a file: Confluence&apos;s storage format, with
          placeholders the app fills in. Kept in this data folder&apos;s {stored.file}, so everyone publishing from
          it gets the same page.
        </span>
        <ConfluenceTemplateEditor
          stored={stored}
          readOnly={readOnly}
          onSave={async (template) => {
            const result = await putConfluenceTemplate(template);
            if ("error" in result) return result.error;
            setStored(result.stored);
            return null;
          }}
        />
      </span>
    </div>
  );
}
