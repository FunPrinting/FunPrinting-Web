/**
 * Shows the newest message by scrolling the message list itself. scrollIntoView() would also
 * scroll the page (every scrollable ancestor), which on phones jumped past the chat to the footer.
 * The first call jumps; later ones scroll smoothly.
 */
export function scrollListToEnd(list: HTMLElement | null, smooth: boolean): void {
  if (!list) return;
  list.scrollTo({ top: list.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
}
