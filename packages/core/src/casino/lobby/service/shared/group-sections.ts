import type { LobbySectionDefinitionInput } from '@openora/core/contracts';

export function groupSections<T extends LobbySectionDefinitionInput & { type: string }>(
  sections: T[],
) {
  const groups = new Map<string, T[]>();

  for (const section of sections) {
    const group = groups.get(section.type);
    if (group) {
      group.push(section);
    } else {
      groups.set(section.type, [section]);
    }
  }

  return groups;
}
