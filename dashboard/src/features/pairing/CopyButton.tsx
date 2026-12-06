import { Icon } from "../../ui/Icon.js";

interface CopyButtonProps {
  /** "Copy code" or "Copy command". */
  label: string;
  /** Shows ✓ for a moment after a copy. */
  copied: boolean;
  onCopy: () => void;
}

/** A 24px icon button that copies (spec §2). Not on the canvas. */
export function CopyButton({ label, copied, onCopy }: CopyButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onCopy}
      className="focus-ring inline-flex size-copy shrink-0 items-center justify-center rounded-6 text-text-muted transition-colors duration-200 hover:text-text-primary"
    >
      {copied ? (
        <span className="text-accent-fg">
          <Icon name="check" size={14} stroke={2} />
        </span>
      ) : (
        <Icon name="copy" size={14} />
      )}
    </button>
  );
}
