import { useId, useState, type ReactNode } from "react";

interface MoreListProps<T> {
  items: readonly T[];
  /** How many show while collapsed. */
  shown: number;
  render: (item: T) => ReactNode;
  /** The full list as text, for the button's title. */
  label: (item: T) => string;
  /** Classes for the wrapping row of items. */
  className?: string;
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  /** Text between items, such as ", ", in text.subtle outside each item. */
  separator?: string;
}

/**
 * The first few items and a "+N more" button that shows the rest (spec §5).
 * The button keeps focus, and its title lists every item.
 */
export function MoreList<T>({
  items,
  shown,
  render,
  label,
  className = "",
  expanded: controlled,
  onExpandedChange,
  separator,
}: MoreListProps<T>) {
  const [own, setOwn] = useState(false);
  const expanded = controlled ?? own;
  const id = useId();
  const hidden = items.length - shown;
  const visible = expanded || hidden <= 0 ? items : items.slice(0, shown);
  const toggle = () => {
    setOwn(!expanded);
    onExpandedChange?.(!expanded);
  };
  return (
    <span id={id} className={`flex flex-wrap items-center gap-6 ${className}`}>
      {separator === undefined
        ? visible.map(render)
        : visible.map((item, i) => (
            <span key={label(item)} className="inline-flex">
              {render(item)}
              {i < visible.length - 1 && (
                <span className="text-text-subtle">{separator}</span>
              )}
            </span>
          ))}
      {hidden > 0 && (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={id}
          title={items.map(label).join(", ")}
          onClick={toggle}
          className="focus-ring rounded-5 border border-dashed border-border-hover px-7 py-2 font-mono text-11 whitespace-nowrap text-text-muted hover:text-text-primary"
        >
          {expanded ? "Show less" : `+${String(hidden)} more`}
        </button>
      )}
    </span>
  );
}
