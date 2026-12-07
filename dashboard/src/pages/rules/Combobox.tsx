import { useId, useRef, useState, type KeyboardEvent, type Ref } from "react";

export interface ComboOption {
  value: string;
  /** A group heading, such as the app (spec §6.2). */
  group?: string;
  /** "required", beside a required input field. */
  hint?: string;
}

/**
 * An ARIA 1.2 combobox with list autocomplete (spec §6.2, §12): ↓ opens,
 * ↑ / ↓ move, Enter picks, Escape closes and then restores the typed text.
 * A value that isn't listed is allowed; the check says what's wrong.
 */
export function Combobox({
  label,
  value,
  options,
  onChange,
  invalid = false,
  describedBy,
  inputRef,
  className = "",
}: {
  label: string;
  value: string;
  options: readonly ComboOption[];
  onChange: (value: string) => void;
  invalid?: boolean;
  describedBy?: string | undefined;
  inputRef?: Ref<HTMLInputElement>;
  className?: string;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const typed = useRef(value);
  const needle = value.toLowerCase();
  const shown = options
    .filter((o) => o.value.toLowerCase().includes(needle))
    .slice(0, 100);
  const current = open ? shown[Math.min(active, shown.length - 1)] : undefined;
  const optionId = (i: number) => `${id}-${String(i)}`;

  const pick = (v: string) => {
    onChange(v);
    typed.current = v;
    setOpen(false);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        if (!open) {
          setOpen(true);
          setActive(0);
        } else setActive((a) => Math.min(shown.length - 1, a + 1));
        break;
      case "ArrowUp":
        e.preventDefault();
        if (open) setActive((a) => Math.max(0, a - 1));
        break;
      case "Enter":
        if (open && current) {
          e.preventDefault();
          pick(current.value);
        }
        break;
      case "Escape":
        if (open) {
          e.preventDefault();
          e.stopPropagation();
          setOpen(false);
          onChange(typed.current);
        }
        break;
    }
  };

  return (
    <div className={`relative ${className}`}>
      <input
        ref={inputRef}
        role="combobox"
        aria-label={label}
        aria-expanded={open && shown.length > 0}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={
          current ? optionId(shown.indexOf(current)) : undefined
        }
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        value={value}
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        onChange={(e) => {
          typed.current = e.target.value;
          onChange(e.target.value);
          setOpen(true);
          setActive(0);
        }}
        onKeyDown={onKeyDown}
        onBlur={() => {
          setOpen(false);
        }}
        className={`focus-ring h-32 w-full min-w-0 rounded-8 border bg-bg-canvas px-10 font-mono text-text-primary outline-none ${invalid ? "border-status-danger" : "border-border-field"}`}
      />
      <div
        id={`${id}-list`}
        role="listbox"
        aria-label={label}
        className={`absolute inset-x-0 top-full z-20 mt-4 max-h-pin-versions overflow-y-auto rounded-10 border border-border-control bg-bg-raised p-4 shadow-popover ${open && shown.length > 0 ? "" : "hidden"}`}
      >
        {shown.map((o, i) => {
          const heading =
            o.group !== undefined && o.group !== shown[i - 1]?.group;
          return (
            <div key={`${o.group ?? ""}:${o.value}`}>
              {heading && (
                <p
                  aria-hidden="true"
                  className="m-0 px-8 pt-6 pb-2 font-mono text-11 text-text-subtle"
                >
                  {o.group}
                </p>
              )}
              {/* eslint-disable-next-line jsx-a11y/interactive-supports-focus -- focus stays in the input, which points at the option with aria-activedescendant (ARIA 1.2 combobox) */}
              <div
                id={optionId(i)}
                role="option"
                aria-selected={o === current}
                // Picks before the input's blur closes the list.
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(o.value);
                }}
                className={`flex cursor-pointer items-center justify-between gap-8 rounded-6 px-8 py-6 font-mono text-12-5 ${o === current ? "bg-bg-hover text-text-primary" : "text-text-secondary"}`}
              >
                <span className="truncate">{o.value}</span>
                {o.hint !== undefined && (
                  <span className="shrink-0 font-sans text-11 text-text-subtle">
                    {o.hint}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
