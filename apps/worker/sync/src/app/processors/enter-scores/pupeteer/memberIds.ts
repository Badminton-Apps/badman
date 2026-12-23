/** Whole-token match, so memberId 5012 does not match a label or suggestion for 50123. */
export function showsMemberId(text: string, memberId: string): boolean {
  return text.split(/[^\p{L}\p{N}]+/u).includes(memberId);
}
