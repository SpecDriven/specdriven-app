import { useEffect } from "react";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { Tooltip } from "../Tooltip";
import { wrapIndex } from "./findText";
import type { Find } from "./useFind";

/**
 * The find bar (specs/editor/common-editor.feature.md "Find in the text"): a
 * field under an editor's toolbar, the count of what it found, and a step
 * either way. Enter goes to the next match and Shift+Enter to the one
 * before, round the ends; Esc closes it. The editor it belongs to marks the
 * matches (findSource.ts, findDom.ts) and says how many there are.
 */
export function FindBar({
  find,
  count,
  onClose,
}: {
  find: Find;
  /** The matches in the pane now showing. */
  count: number;
  /** Close the bar and hand the focus back to the text. */
  onClose: () => void;
}) {
  const { state, input, asked } = find;
  const open = state !== null;
  // The bar appears with the focus in its field — and takes it back when
  // asked for again — on the whole of the query, so typing replaces it.
  useEffect(() => {
    if (!open) return;
    input.current?.focus();
    input.current?.select();
  }, [open, asked, input]);
  if (!state) return null;
  const size = 14;
  const none = count === 0;
  return (
    <div className="find-bar" role="search">
      <label className="find-field">
        <Search size={13} aria-hidden="true" />
        <input
          ref={input}
          type="text"
          aria-label="Find in the text"
          placeholder="Find"
          value={state.query}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => find.setQuery(e.target.value)}
          onKeyDown={(e) => {
            // A key that confirms a composed character is not a command.
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") {
              e.preventDefault();
              e.stopPropagation();
              find.step(e.shiftKey ? -1 : 1);
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              onClose();
            }
          }}
        />
      </label>
      <span className={`find-count${state.query && none ? " none" : ""}`} aria-live="polite">
        {state.query ? (none ? "No results" : `${wrapIndex(state.index, count) + 1} of ${count}`) : ""}
      </span>
      <Tooltip label="Previous match" keys="⇧⏎">
        <button type="button" aria-label="Previous match" disabled={none} onClick={() => find.step(-1)}>
          <ChevronUp size={size} />
        </button>
      </Tooltip>
      <Tooltip label="Next match" keys="⏎">
        <button type="button" aria-label="Next match" disabled={none} onClick={() => find.step(1)}>
          <ChevronDown size={size} />
        </button>
      </Tooltip>
      <Tooltip label="Close" keys="Esc">
        <button type="button" aria-label="Close find" onClick={onClose}>
          <X size={size} />
        </button>
      </Tooltip>
    </div>
  );
}
