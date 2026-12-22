import type { LobbySectionDefinitionInput } from '@openora/core/contracts';

export function groupSections<T extends LobbySectionDefinitionInput & { type: string }>(
  sections: T[],
) {
  return sections.reduce(
    (groups, section) => groups.set(section.type, [...(groups.get(section.type) ?? []), section]),
    new Map<string, T[]>(),
  );
}
