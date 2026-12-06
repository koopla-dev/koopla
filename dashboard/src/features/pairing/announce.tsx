import { useCallback, useState } from "react";

/** Says something in the one polite live region (BORG-438 spec §5). */
export type Announce = (text: string) => void;

interface Message {
  text: string;
  n: number;
}

/** The live region's message and the function that replaces it. */
export function useAnnouncer(): [Message, Announce] {
  const [message, setMessage] = useState<Message>({ text: "", n: 0 });
  const announce = useCallback<Announce>((text) => {
    setMessage((m) => ({ text, n: m.n + 1 }));
  }, []);
  return [message, announce];
}

/** A polite, visually hidden live region. */
export function LiveRegion({ message }: { message: Message }) {
  return (
    <div role="status" className="sr-only">
      {/* A new node each time, so the same words are announced again. */}
      <span key={message.n}>{message.text}</span>
    </div>
  );
}
