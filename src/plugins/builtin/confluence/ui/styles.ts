// Confluence's own styles: the page template in Settings, and the folder
// dialog's list of features. The rest of its dialogs reuse the app's dialog
// classes. Added to the page as a <style> while the plugin is mounted
// (../client.tsx), so the plugin needs no CSS loader of the app's.

export const CONFLUENCE_CSS = `
/* Settings → Confluence, the page template ("The page's layout is a
   template, edited in Settings"): the template in a field the row's full
   width, its buttons and what is wrong with it under it, then the
   placeholders it may use. */
.confluence-template {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  margin-top: 0.4rem;
  font-weight: 400;
}

.app-page .confluence-template-text {
  width: 100%;
  min-height: 12rem;
  padding: 0.5rem 0.7rem;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-sm);
  background: var(--surface-2);
  color: var(--text-1);
  font-family: var(--font-mono);
  font-size: 0.8125rem;
  line-height: 1.55;
  resize: vertical;
  /* A template is read a tag to a line: a long one scrolls, it never wraps. */
  white-space: pre;
  overflow: auto;
}

.app-page .confluence-template-text:focus {
  outline: none;
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--ring);
}

.confluence-template-tools {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.75rem;
  font-size: 0.8125rem;
}

.confluence-template-tools .error,
.confluence-template-tools .hint {
  margin: 0;
  flex: 1;
  min-width: 12rem;
}

.confluence-template-help {
  font-size: 0.8125rem;
  color: var(--text-2);
}

.confluence-template-help summary {
  cursor: pointer;
  color: var(--text-1);
}

.confluence-template-help p {
  margin: 0.5rem 0;
  line-height: 1.5;
}

.confluence-template-help ul {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  line-height: 1.45;
}

.confluence-template-help code {
  font-family: var(--font-mono);
  font-size: 0.78rem;
  color: var(--text-1);
}

/* Publishing a folder to Confluence: its features, each with a checkbox and
   how its publish went. */
.confluence-features {
  border: none;
  margin: 0;
  padding: 0;
  min-width: 0;
}

.confluence-features legend {
  padding: 0;
  margin-bottom: 0.3rem;
  font-size: 0.8125rem;
}

.confluence-features ul {
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: 16rem;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}

.confluence-features li {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.25rem 0.75rem;
  font-size: 0.8125rem;
}

.dialog .confluence-features li > label {
  display: flex;
  flex-direction: row;
  align-items: center;
  color: var(--text-1);
  font-size: 0.8125rem;
  font-weight: 400;
  gap: 0.4rem;
  min-width: 0;
  overflow-wrap: anywhere;
}

.confluence-features li > .hint,
.confluence-features li > .error {
  margin: 0;
}

.confluence-row-conflict {
  color: var(--status-proposed);
}
`;
