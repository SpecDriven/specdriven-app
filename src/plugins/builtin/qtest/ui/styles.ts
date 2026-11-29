// qTest's own styles: the Wiki & qTest dialog's two halves of the run, the
// page and then the test cases, each with where it stands. The rest of its
// dialogs reuse the app's dialog classes. Added to the page as a <style>
// while the plugin is mounted (./client.tsx), so the plugin needs no CSS
// loader of the app's.

export const QTEST_CSS = `
.publish-steps {
  list-style: none;
  margin: 0;
  padding: 0.5rem 0.75rem;
  display: grid;
  gap: 0.25rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  font-size: 0.8125rem;
}

.publish-step {
  display: flex;
  justify-content: space-between;
  gap: 0.75rem;
}

.publish-step-state {
  color: var(--text-2);
}

.publish-step-done .publish-step-state {
  color: var(--status-published, var(--text-2));
}

.publish-step-failed .publish-step-state {
  color: var(--danger-fg);
}
`;
