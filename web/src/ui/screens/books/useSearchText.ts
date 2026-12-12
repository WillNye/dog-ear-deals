import { useEffect, useRef, useState } from "react";

/**
 * Search-as-you-type against a URL param: the field updates at once, the URL (and so the list) after a short pause.
 * Back/forward or a cleared filter that changes the URL value updates the field.
 */
export function useSearchText(urlValue: string, commit: (value: string) => void, delay = 250) {
  const [text, setText] = useState(urlValue);
  const [seen, setSeen] = useState(urlValue);
  if (seen !== urlValue) {
    setSeen(urlValue);
    // Our own commit comes back as the trimmed text: keep what is typed (a trailing space mid-word, say).
    if (urlValue !== text.trim()) setText(urlValue);
  }
  const commitRef = useRef(commit);
  useEffect(() => {
    commitRef.current = commit;
  });
  useEffect(() => {
    if (text.trim() === urlValue) return;
    const t = setTimeout(() => commitRef.current(text.trim()), text === "" ? 0 : delay);
    return () => clearTimeout(t);
  }, [text, urlValue, delay]);
  return [text, setText] as const;
}
