// Pure Markdown sanitization helpers for Release PR notes previews and seeded notes files.

const TRAILING_UNRELEASED_PATTERN = /(?:\r?\n|^)#{2,3}\s+\[?Unreleased\]?[ \t]*$/;
const FENCE_PATTERN = /^\s*(`{3,}|~{3,})/;
const ATX_HEADING_PATTERN = /^(#{1,6})(\s+.*)$/;
const LIST_ENTRY_PATTERN = /^\s*(?:[-*+]|\d+\.)\s+\S/;
const MIN_PREVIEW_HEADING_LEVEL = 3;
const MAX_HEADING_LEVEL = 6;

export interface SanitizedNotesPreview {
  readonly text: string;
  readonly entryCount: number;
}

function toggleFence(line: string, activeFence: string | null): string | null {
  const match = FENCE_PATTERN.exec(line);
  const marker = match?.[1];
  if (!marker) return activeFence;
  if (activeFence === null) return marker[0] ?? null;
  if (marker.startsWith(activeFence)) return null;
  return activeFence;
}

function findMinHeadingLevel(lines: readonly string[]): number {
  let minLevel = MAX_HEADING_LEVEL + 1;
  let activeFence: string | null = null;
  for (const line of lines) {
    const nextFence = toggleFence(line, activeFence);
    if (nextFence !== activeFence) {
      activeFence = nextFence;
      continue;
    }
    if (activeFence !== null) continue;
    const match = ATX_HEADING_PATTERN.exec(line);
    if (!match?.[1]) continue;
    minLevel = Math.min(minLevel, match[1].length);
  }
  return minLevel;
}

export function stripTrailingUnreleased(notes: string): string {
  let current = notes.trimEnd();
  while (TRAILING_UNRELEASED_PATTERN.test(current)) {
    current = current.replace(TRAILING_UNRELEASED_PATTERN, "").trimEnd();
  }
  return current;
}

export function demoteHeadingsForPreview(notes: string): string {
  const lines = notes.replace(/\r\n/g, "\n").split("\n");
  const minLevel = findMinHeadingLevel(lines);
  if (minLevel >= MIN_PREVIEW_HEADING_LEVEL) {
    return lines.join("\n");
  }
  const shift = MIN_PREVIEW_HEADING_LEVEL - minLevel;
  let activeFence: string | null = null;
  return lines
    .map((line) => {
      const nextFence = toggleFence(line, activeFence);
      if (nextFence !== activeFence) {
        activeFence = nextFence;
        return line;
      }
      if (activeFence !== null) return line;
      const match = ATX_HEADING_PATTERN.exec(line);
      if (!match?.[1] || match[2] === undefined) return line;
      const targetLevel = Math.min(MAX_HEADING_LEVEL, match[1].length + shift);
      return `${"#".repeat(targetLevel)}${match[2]}`;
    })
    .join("\n");
}

export function countChangelogEntries(notes: string): number {
  const lines = notes.replace(/\r\n/g, "\n").split("\n");
  let activeFence: string | null = null;
  let count = 0;
  for (const line of lines) {
    const nextFence = toggleFence(line, activeFence);
    if (nextFence !== activeFence) {
      activeFence = nextFence;
      continue;
    }
    if (activeFence !== null) continue;
    if (LIST_ENTRY_PATTERN.test(line)) count += 1;
  }
  return count;
}

export function sanitizeNotesForPrPreview(notes: string | undefined): SanitizedNotesPreview {
  if (!notes) return { text: "", entryCount: 0 };
  const stripped = stripTrailingUnreleased(notes.trim());
  if (!stripped) return { text: "", entryCount: 0 };
  return {
    text: demoteHeadingsForPreview(stripped),
    entryCount: countChangelogEntries(stripped),
  };
}
