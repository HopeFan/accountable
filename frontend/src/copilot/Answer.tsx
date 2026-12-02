/** An answer as plain text with its line breaks kept (Z5). It is React text, so nothing in it is read as Markdown or HTML. */
export function Answer({ text }: { text: string }) {
  return <p className="break-words whitespace-pre-wrap">{text}</p>;
}
