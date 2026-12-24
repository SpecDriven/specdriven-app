// The Issues tab's own styles: the state badge, the labels, the forms and the
// comment cards. The table, the body layout and the open/closed switch are the
// app's classes. Added to the page as a <style> while the plugin is mounted
// (../client.tsx).

export const ISSUES_CSS = `
.issue-state {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  padding: 0.05rem 0.5rem 0.05rem 0.35rem;
  border-radius: 999px;
  font-size: 0.6875rem;
  font-weight: 600;
  white-space: nowrap;
}

.issue-state.open {
  color: var(--status-published);
  background: color-mix(in srgb, var(--status-published) 14%, transparent);
}

.issue-state.closed {
  color: var(--accent-strong);
  background: var(--accent-soft);
}

.issue-state.not-planned {
  color: var(--text-2);
  background: var(--hover);
}

.issue-labels {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 0.25rem;
  margin-left: 0.5rem;
  vertical-align: middle;
}

.issue-label {
  display: inline-block;
  padding: 0 0.45rem;
  border: 1px solid;
  border-radius: 999px;
  font-size: 0.6875rem;
  font-weight: 500;
  line-height: 1.5;
  white-space: nowrap;
}

.page-group.issue-group {
  padding: 0.35rem 0.6rem 0.4rem;
}

.issue-number {
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

.issue-crumb-number {
  margin-right: 0.35em;
  font-weight: 400;
}

.issues-table td:first-child {
  font-variant-numeric: tabular-nums;
}

/* An issue started here but never created (./issueDraft.ts):
   one line above the list with a way back to it. */
.issue-draft-notice {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
  margin-bottom: 0.75rem;
  padding: 0.5rem 0.75rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--surface-1);
  color: var(--text-2);
}

.issue-draft-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.issue-draft-text strong {
  color: var(--text-1);
  margin-right: 0.25rem;
}

.issue-draft-title {
  color: var(--text-1);
}

.issue-draft-saved {
  align-self: center;
}

/* The description and comment editors sit in a scrolling page, so they
   have no height to fill — give them room for a paragraph or two. */
.issue-view .md-editor {
  min-height: 14rem;
}

.issue-title-input {
  width: 100%;
  box-sizing: border-box;
  font: inherit;
  font-size: 1.125rem;
  font-weight: 600;
  padding: 0.5rem 0.75rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--surface-2);
  color: var(--text-1);
}

.issue-title-input:focus {
  outline: none;
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--ring);
}

.issue-view {
  gap: 1.25rem;
}

.issue-body,
.issue-comments {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.issue-edit {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  font-size: 0.75rem;
  padding: 0.15rem 0.5rem;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
}

.issue-edit:hover {
  color: var(--text-1);
  background: var(--hover);
}

.issue-form-actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
}

.issue-form-actions button {
  font: inherit;
  font-size: 0.8125rem;
  padding: 0.3rem 0.75rem;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-strong);
  background: var(--surface-2);
  color: var(--text-1);
  cursor: pointer;
}

.issue-form-actions button.primary-action {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--on-accent);
}

.issue-form-actions button.primary-action:hover:not(:disabled) {
  background: var(--accent-hover);
}

.issue-form-actions button:disabled {
  opacity: 0.5;
  cursor: default;
}

.issue-markdown {
  padding: 0.75rem 1rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--surface-1);
}

.issue-comment {
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  overflow: hidden;
}

.issue-comment-head {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.4rem 1rem;
  background: var(--hover);
  border-bottom: 1px solid var(--border);
  font-size: 0.8125rem;
}

.issue-comment-head a {
  color: var(--text-2);
  text-decoration: none;
}

.issue-comment-author {
  font-weight: 600;
}

.issue-comment .issue-markdown {
  border: 0;
  border-radius: 0;
  background: transparent;
}

.issue-comment-form {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  margin-top: 0.5rem;
}

.issues-error {
  align-items: center;
  text-align: center;
}

.issues-error > svg {
  color: var(--text-3);
}
`;
