// Settings → qTest's token (specs/external-links/qtest-test-cases.feature.md
// "One qTest token is kept on this device"): the section the plugin adds
// right after the core's qTest switch — the token that lets a feature's
// scenarios be created as test cases from its ⋯ menu. Not in the demo or
// the hosted app, which keep no device tokens.

import { useEffect } from "react";
import { QtestTokens, fetchQtestTokens } from "./QtestToken";
import { qtestStore, useQtestStore } from "./store";

export function QtestSettings() {
  const { sites } = useQtestStore();
  useEffect(() => {
    let live = true;
    void fetchQtestTokens().then((next) => {
      if (live) qtestStore.setSites(next);
    });
    return () => {
      live = false;
    };
  }, []);
  return (
    <div className="settings-row">
      <span className="settings-row-label">
        Create test cases from a feature
        <span className="settings-row-hint">
          With a token for the site, a feature's ⋯ menu offers "Publish qTest Test Cases…": one module named after the
          feature under a parent module you pick, one test case per scenario. "Publish to Wiki &amp; qTest…" publishes
          the Confluence page first and then the test cases, which link it.
        </span>
        <QtestTokens sites={sites} onChange={(next) => qtestStore.setSites(next)} />
      </span>
    </div>
  );
}
